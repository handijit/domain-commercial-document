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
  DocumentSortKey,
  DocumentStatus,
  DocumentSummary,
  HoldReason,
  LineProgress,
  QuoteDecision,
  QuoteOption,
  QuoteOptionInput,
  StoredStatus,
} from "@handijitcom/domain-commercial-document";
import type { TaxBreakdownRow } from "@handijitcom/domain-tax";
import { compareTr } from "@handijitcom/tr";

import type { Context } from "./context";
import type { DocumentRow, LineRow, TaxRow } from "./rows";
import { documentSearchFilter } from "./search";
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
} from "./rows";

type EventRow = {
  kind: string;
  reason: string | null;
  option_key: string | null;
  value: string | null;
  created_at: string;
};

/**
 * The SQL condition of a document that is final, not cancelled and not rejected by its receiver
 * (alias `d`). A quote's rejection is a decision, but a quote is never a later document.
 */
const LIVE_FINAL = `d.status = 'final' AND d.deleted_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM commercialdocument_event c WHERE c.document_id = d.id AND c.kind IN ('cancelled', 'rejected'))`;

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

/** The document as the API gives it, its state worked out from its ledgers and its chain. */
const readDocument = (
  ctx: Context,
  row: DocumentRow,
  { withLines }: { withLines: boolean }
): CommercialDocument => {
  const type = ctx.types.get(row.type);
  const role = type?.role ?? "receipt";
  const events = ctx.all<EventRow>(
    "SELECT kind, reason, option_key, value, created_at FROM commercialdocument_event WHERE document_id = ? ORDER BY created_at, id",
    row.id
  );
  const cancelled = events.find((event) => event.kind === "cancelled") ?? null;
  const manual =
    events
      .filter((event) => event.kind === "closed" || event.kind === "reopened")
      .at(-1)?.kind ?? null;
  const decisions = events.filter((event) =>
    ["accepted", "rejected", "lost", "considering"].includes(event.kind)
  );
  const lastDecision = role === "quote" ? (decisions.at(-1) ?? null) : null;
  const rejection =
    role === "quote"
      ? null
      : (events.find((event) => event.kind === "rejected") ?? null);
  const last = (kind: string) =>
    events.filter((event) => event.kind === kind).at(-1) ?? null;
  const fixIssues = toFixIssues(row);
  const lineRows = ctx.linesOf(row.id);
  const final = row.status === "final";
  const progress = final ? lineRows.map((line) => progressOf(ctx, line)) : [];
  const counted = progress.filter((line) => line.quantity > 0);
  const converted =
    role === "quote" &&
    final &&
    ctx
      .all<{ type: string }>(
        `SELECT d.type FROM commercialdocument_link k JOIN commercialdocument_document d ON d.id = k.target_id
          WHERE k.source_id = ? AND k.kind = 'conversion' AND ${LIVE_FINAL}`,
        row.id
      )
      .some((target) => {
        const targetRole = ctx.types.get(target.type)?.role;
        return targetRole === "order" || targetRole === "invoice";
      });
  const ledger = ctx.ledger();
  const openAmount =
    final &&
    cancelled === null &&
    rejection === null &&
    row.movement_id !== null &&
    ledger !== null
      ? (ledger.get(row.movement_id as never)?.openAmount ?? null)
      : null;
  const state = resolveState({
    storedStatus: row.status as StoredStatus,
    role,
    cancelled: cancelled !== null,
    manual: manual as "closed" | "reopened" | null,
    decision: (lastDecision?.kind ?? null) as QuoteDecision | null,
    rejected: rejection !== null,
    needsFix: fixIssues !== null,
    superseded: events.some((event) => event.kind === "superseded"),
    converted,
    delivered:
      counted.length > 0 &&
      counted.every((line) => line.delivered >= line.quantity),
    invoiced:
      counted.length > 0 &&
      counted.every(
        (line) => line.invoiced + (line.undelivered ?? 0) >= line.quantity
      ),
    openAmount,
  });
  const lines: DocumentLine[] = lineRows.map(toLine);
  let totals = toTotals(row);
  let baseTotals = toBaseTotals(row);
  // A row of a list is read without its breakdown, unless a tax beside VAT is in it.
  const hasTaxes =
    withLines || row.otv_total + row.other_tax_total + row.stopaj_total !== 0;
  let taxes =
    final && hasTaxes
      ? ctx
          .all<TaxRow>(
            "SELECT * FROM commercialdocument_tax WHERE document_id = ? ORDER BY position",
            row.id
          )
          .map(toTax)
      : [];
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
    decision: (lastDecision?.kind ?? null) as QuoteDecision | null,
    decisionReason: lastDecision?.reason ?? null,
    sentAt: last("sent")?.created_at ?? null,
    exportExcluded: events.some((event) => event.kind === "export_excluded"),
    rejectedAt: rejection?.created_at ?? null,
    rejectReason: rejection?.reason ?? null,
    eDocumentNumber: row.edocument_number,
    eDocumentUuid: row.edocument_uuid,
  };
};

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

/** The orders whose column may be empty; an empty value goes last. */
const EMPTY_LAST: ReadonlySet<DocumentSortKey> = new Set<DocumentSortKey>([
  "number",
  "dueDate",
  "eDocumentNumber",
  "finalizedAt",
]);

/**
 * The query's order in SQL: its column (an empty value last), then newest first. A column that is
 * never empty is ordered by itself alone, which an index gives without sorting.
 */
const orderSql = (sort: DocumentQuery["sort"]): string => {
  const newest = "d.date DESC, d.number DESC, d.created_at DESC, d.id DESC";
  if (sort === undefined || sort.by === "party" || sort.by === "status")
    return newest;
  const column = `d.${SORT_COLUMNS[sort.by]}`;
  const empty = EMPTY_LAST.has(sort.by) ? `${column} IS NULL, ` : "";
  return `${empty}${column} ${sort.direction === "desc" ? "DESC" : "ASC"}, ${newest}`;
};

/** A page further than this is read from every type's documents at once. */
const FIRST_OF_TYPE = 10_000;

/** The states in the order a document goes through them. */
const STATUS_ORDER = Object.keys(STORED_OF) as readonly DocumentStatus[];

/** Compares two documents by their party (Turkish order, none last) or their state. */
const comparedBy =
  (by: "party" | "status", direction: "asc" | "desc") =>
  (a: DocumentSummary, b: DocumentSummary): number => {
    const sign = direction === "desc" ? -1 : 1;
    if (by === "status")
      return (
        sign * (STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status))
      );
    if (a.party === null || b.party === null)
      return Number(a.party === null) - Number(b.party === null);
    return sign * compareTr(a.party.name, b.party.name);
  };

/**
 * The live documents a query asks for, newest first (date, then number) unless it gives an
 * order. Filters on the row, the order and the page run in SQL; the closed and cancelled states
 * follow from the ledgers, so a status filter, and an order by state or party, are applied to
 * the rows read.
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
    where.push(found.sql);
    params.push(...found.params);
  }
  if (query.holdReason !== undefined) {
    where.push("d.hold_reason = ?");
    params.push(query.holdReason);
  }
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
  const compared =
    sort?.by === "party" || sort?.by === "status"
      ? comparedBy(sort.by, sort.direction)
      : null;
  const orderBy = orderSql(sort);
  const read = (page: string, ...more: SqlValue[]): CommercialDocument[] =>
    ctx
      .all<DocumentRow>(
        `SELECT d.* FROM ${from} WHERE ${joined}${condition(types.length)} ORDER BY ${orderBy}${page}`,
        ...asked,
        ...more
      )
      .map((row) => readDocument(ctx, row, { withLines: false }));
  // By day, an index has each type's documents in order but not several types' together: the first
  // of each type are taken, then the page of those.
  const readByType = (): CommercialDocument[] =>
    ctx
      .all<DocumentRow>(
        `SELECT d.* FROM (${types
          .map(
            () =>
              `SELECT * FROM (SELECT d.id FROM commercialdocument_document d WHERE ${condition(1)} ORDER BY ${orderBy} LIMIT ?)`
          )
          .join(" UNION ALL ")}) t CROSS JOIN commercialdocument_document d
          WHERE d.id = t.id ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        ...types.flatMap((type) => [type, ...params, offset + limit]),
        limit,
        offset
      )
      .map((row) => readDocument(ctx, row, { withLines: false }));
  const isByType =
    types.length > 1 &&
    made.length === 0 &&
    (sort === undefined || sort.by === "date") &&
    offset + limit <= FIRST_OF_TYPE;
  if (statuses.length === 0 && compared === null)
    return {
      rows: (isByType
        ? readByType()
        : read(" LIMIT ? OFFSET ?", limit, offset)
      ).map(summaryOf),
      total: (
        ctx.get<{ total: number }>(
          `SELECT COUNT(*) AS total FROM ${from} WHERE ${joined}${condition(types.length)}`,
          ...asked
        ) as { total: number }
      ).total,
    };
  const rows = read("").filter(
    (document) => statuses.length === 0 || statuses.includes(document.status)
  );
  if (compared !== null) rows.sort(compared);
  return {
    rows: rows.slice(offset, offset + limit).map(summaryOf),
    total: rows.length,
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
