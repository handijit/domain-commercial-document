import type { SqlValue } from "@handijitcom/data/sqlite";
import type { Kurus, Qty4 } from "@handijitcom/decimal";
import {
  calculateCommercialDocument,
  effectiveOption,
  lineVatBase,
  otherTaxesOf,
  resolveState,
} from "@handijitcom/domain-commercial-document";
import type {
  CommercialDocument,
  DocumentDirection,
  DocumentLine,
  DocumentQuery,
  DocumentRole,
  DocumentSortKey,
  DocumentStatus,
  DocumentSummary,
  HoldReason,
  LineProgress,
  QuoteOption,
  QuoteOptionInput,
  StoredStatus,
  SalesInvoiceReturnState,
} from "@handijitcom/domain-commercial-document";
import type { TaxBreakdownRow } from "@handijitcom/domain-tax";
import { compareTr } from "@handijitcom/tr";

import type { Context } from "./context";
import {
  carriedAt,
  convertedAt,
  eventFactsOf,
  eventsAt,
  linesAt,
  LIVE_FINAL,
  openAmountsAt,
  taxesAt,
} from "./facts";
import type { Carried, EventRow } from "./facts";
import type { DocumentRow, LineRow, TaxRow } from "./rows";
import { documentSearchFilter } from "./search";
import { outcomeSql, STATE_COLUMNS, stateSql, typeIn } from "./state-sql";
import {
  ref,
  toBaseTotals,
  toDiscount,
  toFixIssues,
  toInternetSale,
  toLine,
  toOptions,
  toParty,
  toRate,
  toShipment,
  toTax,
  toTotals,
  toVatCorrections,
  toVatRounding,
  withAgreedDiscount,
} from "./rows";

/** What the receiver did not take of a dispatch line (Σ `despatch_undelivered`). */
const undeliveredOf = (ctx: Context, lineId: string): number =>
  (
    ctx.get<{ total: number }>(
      "SELECT COALESCE(SUM(quantity), 0) AS total FROM commercialdocument_event WHERE line_id = ? AND kind = 'despatch_undelivered'",
      lineId
    ) as { total: number }
  ).total;

/** The progress of a line: what the final lines from it delivered, invoiced and returned. */
const progressOf = (ctx: Context, line: LineRow): LineProgress => {
  const row = ctx.get<{
    delivered_quantity: number;
    invoiced_quantity: number;
    returned_quantity: number;
  }>(
    "SELECT * FROM commercialdocument_line_progress WHERE line_id = ?",
    line.id
  );
  const undelivered = undeliveredOf(ctx, line.id);
  return {
    lineId: line.id,
    quantity: line.quantity as Qty4,
    delivered: (row?.delivered_quantity ?? 0) as Qty4,
    invoiced: (row?.invoiced_quantity ?? 0) as Qty4,
    returned: (row?.returned_quantity ?? 0) as Qty4,
    ...(undelivered > 0 ? { undelivered: undelivered as Qty4 } : {}),
  };
};

/** Whether a final document is closed by hand now: its last close or reopen is a close. */
const closedByHand = (ctx: Context, documentId: string): boolean =>
  ctx.get<{ kind: string }>(
    `SELECT kind FROM commercialdocument_event WHERE document_id = ? AND kind IN ('closed', 'reopened')
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    documentId
  )?.kind === "closed";

/** Whether a final document is cancelled. */
const isCancelled = (ctx: Context, documentId: string): boolean =>
  ctx.get<{ one: number }>(
    "SELECT 1 AS one FROM commercialdocument_event WHERE document_id = ? AND kind = 'cancelled'",
    documentId
  ) !== undefined;

/** Whether a final document's receiver rejected it (a quote's rejection is a decision). */
const isRejected = (ctx: Context, documentId: string): boolean => {
  const row = ctx.get<{ type: string }>(
    `SELECT d.type FROM commercialdocument_event e JOIN commercialdocument_document d ON d.id = e.document_id
      WHERE e.document_id = ? AND e.kind = 'rejected'`,
    documentId
  );
  return row !== undefined && ctx.types.get(row.type)?.role !== "quote";
};

/** Whether a final document no longer stands: cancelled, or rejected by its receiver. */
const isVoid = (ctx: Context, documentId: string): boolean =>
  isCancelled(ctx, documentId) || isRejected(ctx, documentId);

/**
 * A final document's stored breakdown with what its special bases leave outside VAT
 * (`outsideVatBase`), from its lines: the rows are stored without it. The lines of a special
 * base have a row of their own, the last of its rate and code.
 */
const withOutsideBase = (
  row: DocumentRow,
  taxes: readonly TaxBreakdownRow[],
  lines: readonly DocumentLine[],
  options: readonly QuoteOptionInput[]
): TaxBreakdownRow[] => {
  const priced = effectiveOption(options, row.selected_option);
  const outside = new Map<number, number>();
  for (const line of lines) {
    if (
      line.specialVatBase === null ||
      line.inclusion === "excluded" ||
      (line.option !== null && line.option !== priced)
    )
      continue;
    const at = taxes.findLastIndex(
      (tax) =>
        tax.type === "kdv" &&
        tax.rate === line.vatRate &&
        tax.exemptionCode === line.exemptionCode
    );
    outside.set(
      at,
      (outside.get(at) ?? 0) +
        line.baseAmount -
        lineVatBase(line, row.prices_include_vat === 1)
    );
  }
  return taxes.map((tax, index) => {
    const amount = outside.get(index);
    return amount === undefined
      ? tax
      : { ...tax, outsideVatBase: amount as Kurus };
  });
};

/** What a document is worked out from, besides its own row. */
type DocumentParts = {
  readonly events: readonly EventRow[];
  readonly lineRows: readonly LineRow[];
  readonly taxRows: readonly TaxRow[];
  readonly carried: Carried | undefined;
  readonly converted: boolean;
  readonly openAmount: number | null;
};

const roleOf = (ctx: Context, type: string): DocumentRole =>
  ctx.types.get(type)?.role ?? "receipt";

/** Whether how far a document was carried on counts: a final order's or dispatch's. */
const isCarried = (role: DocumentRole, status: string): boolean =>
  status === "final" && (role === "order" || role === "dispatch");

/** How much of an invoice was given back; null for any other document. */
const returnStateOf = (
  role: DocumentRole,
  { status }: Pick<DocumentRow, "status">,
  carried: Carried | undefined
): SalesInvoiceReturnState | null => {
  if (role !== "invoice" || status !== "final") return null;
  // A final invoice has lines, so they were read.
  const { progress, returned } = carried as Carried;
  return returned ? "full" : progress.returned > 0 ? "partial" : "none";
};

/** Whether a tax beside VAT is in a document: a row of a list is read without its breakdown else. */
const hasOtherTaxes = (row: DocumentRow): boolean =>
  row.otv_total + row.other_tax_total + row.stopaj_total !== 0;

/** Runs a reader over the documents it is for only; answers by the place among all of them. */
const readFor = <Item, Read>(
  items: readonly Item[],
  idOf: (item: Item, at: number) => string | null,
  read: (ids: readonly string[]) => readonly Read[]
): (Read | undefined)[] => {
  const ids: string[] = [];
  const places: number[] = [];
  items.forEach((item, at) => {
    const id = idOf(item, at);
    if (id === null) return;
    ids.push(id);
    places.push(at);
  });
  const answers: (Read | undefined)[] = Array<undefined>(items.length).fill(
    undefined
  );
  if (ids.length > 0)
    read(ids).forEach((answer, at) => {
      answers[places[at] as number] = answer;
    });
  return answers;
};

/** The documents as the API gives them, their states worked out from their ledgers and chains. */
const readDocuments = (
  ctx: Context,
  stored: readonly DocumentRow[],
  { withLines }: { withLines: boolean }
): CommercialDocument[] => {
  const agreed = stored.map(withAgreedDiscount);
  const rows = agreed.map(({ row }) => row);
  const events = eventsAt(
    ctx,
    rows.map(({ id }) => id)
  );
  // The lines and the breakdown of a list's row are read only where its columns need them.
  const lines = readFor(
    rows,
    (row) =>
      withLines ||
      row.options_json !== null ||
      (row.status !== "final" && hasOtherTaxes(row))
        ? row.id
        : null,
    (ids) => linesAt(ctx, ids)
  );
  const taxes = readFor(
    rows,
    (row) =>
      row.status === "final" && (withLines || hasOtherTaxes(row))
        ? row.id
        : null,
    (ids) => taxesAt(ctx, ids)
  );
  const { carried, converted, open } = chainFactsOf(
    ctx,
    rows,
    rows.map((row, at) =>
      eventFactsOf(roleOf(ctx, row.type), events[at] as EventRow[])
    )
  );
  return rows.map((row, at) =>
    documentFrom(
      ctx,
      row,
      {
        events: events[at] as EventRow[],
        lineRows: (lines[at] ?? []).map((line) =>
          (agreed[at] as (typeof agreed)[number]).line(line)
        ),
        taxRows: agreed[at]?.taxes ?? taxes[at] ?? [],
        carried: carried[at],
        converted: converted[at] === true,
        openAmount: open[at] ?? null,
      },
      { withLines }
    )
  );
};

/** What the chains and the ledger say of documents, each asked only where it counts. */
const chainFactsOf = (
  ctx: Context,
  rows: readonly Pick<DocumentRow, "id" | "type" | "status" | "movement_id">[],
  facts: readonly { readonly cancelled: unknown; readonly rejection: unknown }[]
) => ({
  carried: readFor(
    rows,
    (row) => {
      const role = roleOf(ctx, row.type);
      return isCarried(role, row.status) ||
        (role === "invoice" && row.status === "final")
        ? row.id
        : null;
    },
    (ids) => {
      const carried = carriedAt(ctx, ids);
      return ids.map((_, at) => carried[at]);
    }
  ),
  converted: readFor(
    rows,
    (row) =>
      row.status === "final" && roleOf(ctx, row.type) === "quote"
        ? row.id
        : null,
    (ids) => {
      const converted = convertedAt(ctx, ids);
      return ids.map((_, at) => converted.has(at));
    }
  ),
  open: readFor(
    rows,
    (row, at) => {
      const { cancelled, rejection } = facts[at] as (typeof facts)[number];
      return row.status === "final" && cancelled === null && rejection === null
        ? row.movement_id
        : null;
    },
    (ids) => openAmountsAt(ctx, ids)
  ),
});

/** A document from its row and its parts. */
const documentFrom = (
  ctx: Context,
  row: DocumentRow,
  { events, lineRows, taxRows, carried, converted, openAmount }: DocumentParts,
  { withLines }: { withLines: boolean }
): CommercialDocument => {
  const role = roleOf(ctx, row.type);
  const {
    cancelled,
    manual,
    decision: lastDecision,
    decided,
    rejection,
    superseded,
  } = eventFactsOf(role, events);
  const last = (kind: string) =>
    events.filter((event) => event.kind === kind).at(-1) ?? null;
  const fixIssues = toFixIssues(row);
  const final = row.status === "final";
  const state = resolveState({
    storedStatus: row.status as StoredStatus,
    role,
    cancelled: cancelled !== null,
    manual,
    decision: decided,
    rejected: rejection !== null,
    needsFix: fixIssues !== null,
    superseded,
    converted,
    delivered: carried?.delivered === true,
    invoiced: carried?.invoiced === true,
    openAmount,
  });
  const lines: DocumentLine[] = lineRows.map(toLine);
  let totals = toTotals(row);
  let baseTotals = toBaseTotals(row);
  const hasTaxes = withLines || hasOtherTaxes(row);
  let taxes = taxRows.map(toTax);
  const optionInputs = toOptions(row);
  if (final) taxes = withOutsideBase(row, taxes, lines, optionInputs);
  // A quote's chosen option: the accepted one, else the selected; null when none is chosen, as
  // `setOutcome` and `convert` see it (they refuse OPTION_REQUIRED then).
  const accepted =
    lastDecision?.kind === "accepted" ? lastDecision.option_key : null;
  const chosen = accepted ?? row.selected_option;
  const selectedOption = optionInputs.some((option) => option.key === chosen)
    ? chosen
    : null;
  // The option the totals are of: the chosen one, else the first. A final quote stored those of
  // the option selected when it was made final; an option accepted since is worked out.
  const pricedOption = effectiveOption(optionInputs, chosen);
  const repriced =
    !final ||
    pricedOption !== effectiveOption(optionInputs, row.selected_option);
  let options: QuoteOption[] = [];
  if ((!final && hasTaxes) || optionInputs.length > 0) {
    // A draft's breakdown and lira totals are worked out, never stored; so are a final quote's
    // when its accepted option is not the one stored.
    const calculation = calculateCommercialDocument({
      date: row.date,
      currency: row.currency,
      rate: toRate(row),
      pricesIncludeVat: row.prices_include_vat === 1,
      vatRounding: toVatRounding(row),
      documentDiscount: toDiscount(row),
      vatCorrections: toVatCorrections(row),
      lines,
      options: optionInputs,
      selectedOption: pricedOption,
    });
    if (repriced) {
      taxes = [...calculation.result.taxes];
      totals = calculation.totals;
      baseTotals = calculation.baseTotals;
    }
    const discussed = new Set(
      events
        .filter((event) => event.kind === "option_discussed")
        .map((event) => event.option_key)
    );
    options = optionInputs.map((option, index) => ({
      key: option.key,
      name: option.name,
      discussed: option.discussed === true || discussed.has(option.key),
      selected: option.key === selectedOption,
      totals: (calculation.options[index] as { totals: typeof totals }).totals,
    }));
  }
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    type: row.type,
    role,
    direction: row.direction as DocumentDirection,
    status: state.status,
    storedStatus: row.status as StoredStatus,
    seriesId: row.series_id,
    number: row.number,
    revisionNo: row.revision_no,
    revisionOf: row.revision_of,
    date: row.date,
    time: row.time,
    dueDate: row.due_date,
    accountId: row.account_id,
    party: toParty(row),
    currency: row.currency,
    rate: toRate(row),
    rateDate: row.rate_date,
    pricesIncludeVat: row.prices_include_vat === 1,
    vatRounding: toVatRounding(row),
    documentDiscountInput: toDiscount(row),
    isDiscountChanged: row.agreed_discount_json !== null,
    dropsCarriedDiscount: row.drops_carried_discount === 1,
    vatCorrections: toVatCorrections(row),
    invoiceKind: row.invoice_kind,
    scenario: row.scenario,
    validUntil: row.valid_until,
    deliveryDate: row.agreed_delivery_date ?? row.delivery_date,
    deliveryTerms: row.delivery_terms,
    paymentMethod: row.payment_method,
    channel: row.channel,
    channelOrderNo: row.channel_order_no,
    shipment: toShipment(row),
    scopeId: row.scope_id,
    origin: ref(row.origin_type, row.origin_id),
    externalRef: row.external_ref,
    formNumber: row.form_number,
    note: row.note,
    totals,
    otherTaxes: otherTaxesOf(taxes, ctx.texts),
    baseTotals,
    lines: withLines ? lines : [],
    taxes: withLines ? taxes : [],
    movementId: row.movement_id,
    openAmount: openAmount as Kurus | null,
    progress: isCarried(role, row.status)
      ? (carried as Carried).progress
      : null,
    returnState: returnStateOf(role, row, carried),
    finalizedAt: row.finalized_at,
    outcome: state.outcome,
    closedBy: state.closedBy,
    cancelledAt: cancelled?.created_at ?? null,
    cancelReason: cancelled?.reason ?? null,
    createdBy: row.created_by,
    internetSale: toInternetSale(row),
    templateId: row.template_id,
    holdReason: row.hold_reason as HoldReason | null,
    fixIssues,
    options,
    selectedOption,
    pricedOption,
    decision: decided,
    decisionReason: lastDecision?.reason ?? null,
    sentAt: last("sent")?.created_at ?? null,
    exportExcluded: events.some((event) => event.kind === "export_excluded"),
    rejectedAt: rejection?.created_at ?? null,
    rejectReason: rejection?.reason ?? null,
    eDocumentNumber: row.edocument_number,
    eDocumentUuid: row.edocument_uuid,
  };
};

/** One document as the API gives it. */
const readDocument = (
  ctx: Context,
  row: DocumentRow,
  how: { withLines: boolean }
): CommercialDocument =>
  readDocuments(ctx, [row], how)[0] as CommercialDocument;

/** A live document by id, whole. */
const getDocument = (ctx: Context, id: string): CommercialDocument | null => {
  const row = ctx.get<DocumentRow>(
    "SELECT * FROM commercialdocument_document WHERE id = ? AND deleted_at IS NULL",
    id
  );
  return row === undefined ? null : readDocument(ctx, row, { withLines: true });
};

/** A document without its lines and breakdown: a row of the list. */
const summaryOf = (document: CommercialDocument): DocumentSummary => {
  const { lines, taxes, ...summary } = document;
  void lines;
  void taxes;
  return summary;
};

/** The state a row stores for each state a user sees. */
const STORED_OF: Readonly<Record<DocumentStatus, StoredStatus>> = {
  draft: "draft",
  needs_fix: "draft",
  pending_approval: "pending_approval",
  approved: "approved",
  final: "final",
  closed: "final",
  cancelled: "final",
  rejected: "final",
};

/** The orders SQL gives. The party's is Turkish and the state follows from the ledgers. */
const SORT_COLUMNS: Readonly<
  Record<Exclude<DocumentSortKey, "party" | "status">, string>
> = {
  number: "number",
  type: "type",
  date: "date",
  dueDate: "due_date",
  currency: "currency",
  subtotal: "subtotal",
  vatTotal: "vat_total",
  withholdingTotal: "withholding_total",
  payable: "payable_amount",
  eDocumentNumber: "edocument_number",
  finalizedAt: "finalized_at",
  createdAt: "created_at",
  updatedAt: "updated_at",
};

/**
 * The column a document of the list is ordered by. An amount is ordered as it stands now: a final
 * order's discount may have changed it since, and its JSON is read only where there is one.
 */
const sortSql = (by: keyof typeof SORT_COLUMNS): string => {
  const column = SORT_COLUMNS[by];
  return AGREED_AMOUNTS.has(by)
    ? `CASE WHEN d.agreed_discount_json IS NULL THEN d.${column}
        ELSE COALESCE(d.agreed_discount_json -> 'document' ->> '${column}', d.${column}) END`
    : `d.${column}`;
};

/** The orders whose column may be empty; an empty value goes last. */
const EMPTY_LAST: ReadonlySet<DocumentSortKey> = new Set<DocumentSortKey>([
  "number",
  "dueDate",
  "eDocumentNumber",
  "finalizedAt",
]);

/** The orders by an amount a changed discount changes. */
const AGREED_AMOUNTS: ReadonlySet<DocumentSortKey> = new Set<DocumentSortKey>([
  "subtotal",
  "vatTotal",
  "withholdingTotal",
  "payable",
]);

/** Newest first: by day, then number, the drafts of a day (no number) after its documents. */
const newestOf = (row: string): string =>
  `${row}.date DESC, ${row}.number DESC, ${row}.created_at DESC, ${row}.id DESC`;

/**
 * The query's order in SQL: its column (an empty value last), then newest first. A column that is
 * never empty is ordered by itself alone, which an index gives without sorting.
 */
const orderSql = (
  row: string,
  sort: DocumentQuery["sort"],
  column: string
): string => {
  if (sort === undefined) return newestOf(row);
  const empty = EMPTY_LAST.has(sort.by) ? `${column} IS NULL, ` : "";
  return `${empty}${column} ${sort.direction === "desc" ? "DESC" : "ASC"}, ${newestOf(row)}`;
};

/**
 * The SQL condition of a final document that is not cancelled and has no e-document's number;
 * one its receiver rejected (never a quote, whose rejection is a decision) counts or not.
 */
const lacksEDocumentSql = (ctx: Context, withRejected: boolean): string =>
  `(d.status = 'final' AND d.edocument_number IS NULL AND NOT EXISTS (
    SELECT 1 FROM commercialdocument_event e WHERE e.document_id = d.id AND (e.kind = 'cancelled'${
      withRejected
        ? ""
        : ` OR (e.kind = 'rejected' AND NOT ${typeIn(ctx, "d.type", "quote")})`
    })))`;

/** A page further than this is read from every type's documents at once. */
const FIRST_OF_TYPE = 10_000;

/** The states in the order a document goes through them. */
const STATUS_ORDER = Object.keys(STORED_OF) as readonly DocumentStatus[];

/** The documents of one party name: how many, and their ids, newest first, as JSON. */
type NameRow = { name: string | null; count: number; ids: string };

/**
 * The ids of a page of documents that go by their party, in Turkish order (none last either way)
 * and newest first within a name. Names that compare equal go together; `merged` puts the ids of
 * their lists in one order.
 */
const pageByName = (
  names: readonly NameRow[],
  direction: "asc" | "desc",
  offset: number,
  limit: number,
  merged: (lists: readonly string[]) => string[]
): string[] => {
  const sign = direction === "desc" ? -1 : 1;
  const compared = (a: NameRow, b: NameRow): number =>
    a.name === null || b.name === null
      ? Number(a.name === null) - Number(b.name === null)
      : sign * compareTr(a.name, b.name);
  const ordered = [...names].sort(compared);
  const ids: string[] = [];
  let passed = 0;
  for (let at = 0; at < ordered.length && passed < offset + limit;) {
    const from = ordered[at] as NameRow;
    const equal: NameRow[] = [];
    for (
      let next = ordered[at];
      next !== undefined && compared(from, next) === 0;
      next = ordered[at]
    ) {
      equal.push(next);
      at += 1;
    }
    const count = equal.reduce((sum, name) => sum + name.count, 0);
    if (passed + count > offset) {
      const here =
        equal.length === 1
          ? (JSON.parse(from.ids) as string[])
          : merged(equal.map((name) => name.ids));
      for (const id of here.slice(
        Math.max(0, offset - passed),
        offset + limit - passed
      ))
        ids.push(id);
    }
    passed += count;
  }
  return ids;
};

/**
 * The live documents a query asks for, newest first (date, then number) unless it gives an
 * order. The filters, the order and the page run in SQL, the state that follows from the ledgers
 * too (`stateSql`); a party's order is Turkish, so its names are read first. Only the page's
 * documents are read whole.
 */
const listDocuments = (
  ctx: Context,
  query: DocumentQuery = {}
): { rows: DocumentSummary[]; total: number } => {
  const where = ["d.deleted_at IS NULL"];
  const params: SqlValue[] = [];
  if (query.direction !== undefined) {
    where.push("d.direction = ?");
    params.push(query.direction);
  }
  if (query.accountId !== undefined) {
    where.push("d.account_id = ?");
    params.push(query.accountId);
  }
  const accountIds = query.accountIds ?? [];
  if (accountIds.length > 0) {
    where.push(`d.account_id IN (${accountIds.map(() => "?").join(", ")})`);
    params.push(...accountIds);
  }
  if (query.dateFrom !== undefined) {
    where.push("d.date >= ?");
    params.push(query.dateFrom);
  }
  if (query.dateTo !== undefined) {
    where.push("d.date <= ?");
    params.push(query.dateTo);
  }
  const made: { sql: string; params: SqlValue[] }[] = [];
  for (const origins of [
    query.origin === undefined ? [] : [query.origin],
    query.origins ?? [],
  ]) {
    if (origins.length === 0) continue;
    const pairs = JSON.stringify(origins.map(({ type, id }) => [type, id]));
    // From the origins to their documents, by the two origin indexes.
    const madeFrom = (table: string, id: string): string =>
      `SELECT o.${id} AS id FROM json_each(?) r CROSS JOIN ${table} o
        WHERE o.origin_type = r.value ->> 0 AND o.origin_id = r.value ->> 1 AND o.deleted_at IS NULL`;
    made.push({
      sql: `${madeFrom("commercialdocument_document", "id")} UNION ${madeFrom("commercialdocument_line", "document_id")}`,
      params: [pairs, pairs],
    });
  }
  const found = documentSearchFilter(ctx, query.search ?? "", "d");
  if (found !== null) {
    const elsewhere = query.searchIds ?? [];
    where.push(
      elsewhere.length === 0
        ? found.sql
        : `((${found.sql}) OR d.id IN (SELECT value FROM json_each(?)))`
    );
    params.push(
      ...found.params,
      ...(elsewhere.length === 0 ? [] : [JSON.stringify(elsewhere)])
    );
  }
  if (query.holdReason !== undefined) {
    where.push("d.hold_reason = ?");
    params.push(query.holdReason);
  }
  if (query.validUntilFrom !== undefined) {
    where.push("d.valid_until >= ?");
    params.push(query.validUntilFrom);
  }
  if (query.validUntilTo !== undefined) {
    where.push("d.valid_until <= ?");
    params.push(query.validUntilTo);
  }
  if (query.lacksEDocument !== undefined) {
    const lacks = lacksEDocumentSql(ctx, query.rejectedNeedsEDocument ?? true);
    where.push(query.lacksEDocument ? lacks : `NOT ${lacks}`);
  }
  const outcomes = query.outcome ?? [];
  const statuses = query.status ?? [];
  if (statuses.length > 0) {
    const stored = [...new Set(statuses.map((status) => STORED_OF[status]))];
    where.push(`d.status IN (${stored.map(() => "?").join(", ")})`);
    params.push(...stored);
  }
  const { sort } = query;
  const offset = Math.max(0, query.offset ?? 0);
  // Bound as a whole number: "every row" may come as Infinity.
  const limit = Math.min(
    Math.max(0, query.limit ?? 200),
    Number.MAX_SAFE_INTEGER
  );
  const types = [...new Set(query.types)];
  const condition = (typeCount: number): string =>
    [
      ...(typeCount === 0
        ? []
        : [`d.type IN (${Array(typeCount).fill("?").join(", ")})`]),
      ...where,
    ].join(" AND ");
  // The documents of an origin are few: they lead, whatever else is asked of them.
  const from = `${made.map(({ sql }, index) => `(${sql}) m${String(index)} CROSS JOIN `).join("")}commercialdocument_document d`;
  const joined = made
    .map((_, index) => `d.id = m${String(index)}.id AND `)
    .join("");
  const asked = [...made.flatMap((each) => each.params), ...types, ...params];
  /** The documents of these ids, in their order. */
  const readPage = (ids: readonly string[]): DocumentSummary[] => {
    const rows: DocumentRow[] = [];
    for (const row of ctx.all<DocumentRow & { at: number }>(
      `SELECT j.key AS at, d.* FROM json_each(?) j CROSS JOIN commercialdocument_document d
        WHERE d.id = j.value`,
      JSON.stringify(ids)
    ))
      rows[row.at] = row;
    return readDocuments(ctx, rows, { withLines: false }).map(summaryOf);
  };
  const idsOf = (sql: string, ...given: SqlValue[]): string[] =>
    ctx.all<{ id: string }>(sql, ...given).map(({ id }) => id);
  const matching = `${from} WHERE ${joined}${condition(types.length)}`;
  const { by } = sort ?? {};
  if (
    statuses.length === 0 &&
    outcomes.length === 0 &&
    by !== "party" &&
    by !== "status"
  ) {
    const orderBy = orderSql("d", sort, by === undefined ? "" : sortSql(by));
    const isByType =
      types.length > 1 &&
      made.length === 0 &&
      (by === undefined || by === "date") &&
      offset + limit <= FIRST_OF_TYPE;
    return {
      rows: readPage(
        isByType
          ? // By day, an index has each type's documents in order but not several types'
            // together: the first of each type are taken, then the page of those.
            idsOf(
              `SELECT d.id FROM (${types
                .map(
                  () =>
                    `SELECT * FROM (SELECT d.id FROM commercialdocument_document d WHERE ${condition(1)} ORDER BY ${orderBy} LIMIT ?)`
                )
                .join(
                  " UNION ALL "
                )}) t CROSS JOIN commercialdocument_document d
                WHERE d.id = t.id ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
              ...types.flatMap((type) => [type, ...params, offset + limit]),
              limit,
              offset
            )
          : idsOf(
              `SELECT d.id FROM ${matching} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
              ...asked,
              limit,
              offset
            )
      ),
      total: (
        ctx.get<{ total: number }>(
          `SELECT COUNT(*) AS total FROM ${matching}`,
          ...asked
        ) as { total: number }
      ).total,
    };
  }
  const isResolved =
    statuses.length > 0 || outcomes.length > 0 || by === "status";
  const passes = [
    ...(statuses.length === 0
      ? []
      : [`${stateSql(ctx)} IN (SELECT value FROM json_each(?))`]),
    ...(outcomes.length === 0
      ? []
      : [
          `COALESCE(${outcomeSql(ctx)}, CASE WHEN s.valid_until < ? THEN 'expired' ELSE 'waiting' END)
            IN (SELECT value FROM json_each(?))`,
        ]),
  ];
  const sorted =
    by === undefined || by === "status"
      ? "NULL"
      : by === "party"
        ? "d.party_name"
        : sortSql(by);
  const orderedBy =
    by === "status"
      ? `CASE ${stateSql(ctx)} ${STATUS_ORDER.map((status, at) => `WHEN '${status}' THEN ${String(at)}`).join(" ")} END`
      : "s.sorted";
  // The matching documents with what they are filtered and ordered by, then those that pass.
  const resolved = `WITH s AS MATERIALIZED (
      SELECT d.id, d.date, d.number, d.created_at, ${sorted} AS sorted${isResolved ? `, ${STATE_COLUMNS}` : ""}
      FROM ${matching}),
    f AS MATERIALIZED (
      SELECT s.id, s.date, s.number, s.created_at, ${orderedBy} AS sorted
      FROM s ${passes.length === 0 ? "" : `WHERE ${passes.join(" AND ")}`})`;
  const askedOfResolved = [
    ...asked,
    ...(statuses.length === 0 ? [] : [JSON.stringify(statuses)]),
    ...(outcomes.length === 0
      ? []
      : [query.asOf ?? null, JSON.stringify(outcomes)]),
  ];
  if (sort?.by === "party") {
    const names = ctx.all<NameRow>(
      `${resolved} SELECT sorted AS name, COUNT(*) AS count,
          json_group_array(f.id ORDER BY ${newestOf("f")}) AS ids FROM f GROUP BY sorted`,
      ...askedOfResolved
    );
    return {
      rows: readPage(
        pageByName(names, sort.direction, offset, limit, (lists) =>
          idsOf(
            `SELECT d.id FROM json_each(?) l CROSS JOIN json_each(l.value) j
              CROSS JOIN commercialdocument_document d WHERE d.id = j.value ORDER BY ${newestOf("d")}`,
            `[${lists.join(",")}]`
          )
        )
      ),
      total: names.reduce((sum, { count }) => sum + count, 0),
    };
  }
  const page = ctx.get<{ total: number; ids: string }>(
    `${resolved} SELECT COUNT(*) AS total, (
        SELECT json_group_array(p.id ORDER BY ${orderSql("p", sort, "p.sorted")}) FROM (
          SELECT * FROM f ORDER BY ${orderSql("f", sort, "f.sorted")} LIMIT ? OFFSET ?) p) AS ids FROM f`,
    ...askedOfResolved,
    limit,
    offset
  ) as { total: number; ids: string };
  return {
    rows: readPage(JSON.parse(page.ids) as string[]),
    total: page.total,
  };
};

export {
  closedByHand,
  getDocument,
  isCancelled,
  isRejected,
  isVoid,
  LIVE_FINAL,
  listDocuments,
  progressOf,
  readDocument,
  undeliveredOf,
};
