import { todayIso } from "@handijitcom/app-kit";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Qty4 } from "@handijitcom/decimal";
import {
  formatDocumentNumber,
  MAX_RUNNING_NUMBER,
  remainingOf,
  stockLinesOf,
  validateDocument,
} from "@handijitcom/domain-commercial-document";
import type {
  BaseTotals,
  CommercialDocument,
  DocumentIssue,
  DocumentTypeDefinition,
  HoldReason,
  QuoteDecision,
  QuoteOutcome,
  StockLine,
} from "@handijitcom/domain-commercial-document";
import type {
  AccountId,
  MovementId,
  MovementSide,
} from "@handijitcom/domain-party";
import { isDay } from "@handijitcom/domain-tax";
import type { DocumentLineResult } from "@handijitcom/domain-tax";

import { carriedLines } from "./carry";
import {
  checkOpenSource,
  checkRemaining,
  finalRow,
  refreshProgress,
  roleOf,
} from "./chain";
import type { Context } from "./context";
import { calculationOf, draftInputOf, sayExemption } from "./drafts";
import { LIVE_FINAL } from "./facts";
import {
  closedByHand,
  getDocument,
  isVoid,
  progressOf,
  readDocument,
  undeliveredOf,
} from "./read";
import type { DocumentRow, LineRow, SeriesRow } from "./rows";
import { ref, toLine, toOptions } from "./rows";
import { findSeries, highestGiven } from "./series";

/**
 * Whether a source line still holds a reservation a delivery from it releases: a stock line of
 * an order type that reserves, its order not closed by hand (the close released its rest).
 */
const holdsReservation = (ctx: Context, sourceLineId: string): boolean => {
  const source = ctx.get<{
    document_id: string;
    tracks_stock: number;
    item_id: string | null;
    doc_type: string;
  }>(
    `SELECT l.document_id, l.tracks_stock, l.item_id, d.type AS doc_type
       FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id WHERE l.id = ?`,
    sourceLineId
  );
  return (
    source !== undefined &&
    ctx.types.get(source.doc_type)?.stock === "reserve" &&
    source.tracks_stock === 1 &&
    source.item_id !== null &&
    !closedByHand(ctx, source.document_id)
  );
};

/**
 * The stock lines of a final document: its type's effect on them, net of dispatches and of
 * what the receiver did not take of a dispatch (it came back already). `quantities` gives a
 * line's own quantity to hand over instead (an undelivered part); a part is no longer the
 * line's serial numbers.
 */
const stockOf = (
  ctx: Context,
  type: DocumentTypeDefinition,
  lines: readonly LineRow[],
  quantities?: ReadonlyMap<string, number>
): StockLine[] =>
  stockLinesOf(
    type,
    lines.map((line) => {
      const quantity =
        quantities?.get(line.id) ?? line.quantity - undeliveredOf(ctx, line.id);
      return {
        id: line.id,
        item: ref(line.item_type, line.item_id),
        warehouse: ref(line.warehouse_type, line.warehouse_id),
        quantity: quantity as Qty4,
        unitCode: line.unit_code,
        tracksStock: line.tracks_stock === 1,
        sourceLineId: line.source_line_id,
        lotCode: line.lot_code,
        serialNumbers:
          quantity === line.quantity
            ? (JSON.parse(line.serial_numbers_json) as string[])
            : [],
      };
    }),
    (lineId) =>
      roleOf(
        ctx,
        (
          ctx.get<{ type: string }>(
            "SELECT d.type FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id WHERE l.id = ?",
            lineId
          ) as { type: string }
        ).type
      ),
    (sourceLineId) => holdsReservation(ctx, sourceLineId)
  );

/**
 * What a reserving order still holds: each reserve line's undelivered rest. A close releases
 * it, a reopen reserves it again, a cancellation of an open order gives it back.
 */
const heldRest = (
  ctx: Context,
  type: DocumentTypeDefinition,
  lines: readonly LineRow[]
): StockLine[] =>
  type.stock !== "reserve"
    ? []
    : stockOf(ctx, type, lines).flatMap((line) => {
        const progress = progressOf(
          ctx,
          lines.find((each) => each.id === line.lineId) as LineRow
        );
        const left = line.quantity - progress.delivered;
        // A part of the line is no longer its serial numbers: the engine picks them.
        return left === line.quantity
          ? [line]
          : left > 0
            ? [{ ...line, quantity: left as Qty4, serialNumbers: [] }]
            : [];
      });

/**
 * The checks of the chain before a document is final: each source line a final, live
 * document's that may still be a source (not closed by hand, not a superseded or rejected
 * quote), of a type that converts into this one, and no source line carried on past what is
 * left of it (all of this document's lines from it together), unless more came in than was
 * ordered and the user said so (`checkRemaining`).
 */
const checkChain = (
  ctx: Context,
  type: DocumentTypeDefinition,
  lines: readonly LineRow[],
  accept: readonly string[]
): void => {
  // Each source line: what this document asks of it, and its first line's place.
  const asked = new Map<string, { quantity: number; position: number }>();
  for (const line of lines)
    if (line.source_line_id !== null) {
      const before = asked.get(line.source_line_id);
      asked.set(line.source_line_id, {
        quantity: (before?.quantity ?? 0) + line.quantity,
        position: before?.position ?? line.position,
      });
    }
  const checked = new Set<string>();
  for (const [sourceLineId, { quantity, position }] of asked) {
    const source = ctx.get<
      LineRow & {
        doc_type: string;
        doc_status: string;
        doc_deleted: string | null;
      }
    >(
      `SELECT l.*, d.type AS doc_type, d.status AS doc_status, d.deleted_at AS doc_deleted
         FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id WHERE l.id = ?`,
      sourceLineId
    ) as LineRow & {
      doc_type: string;
      doc_status: string;
      doc_deleted: string | null;
    };
    if (
      source.doc_status !== "final" ||
      source.doc_deleted !== null ||
      isVoid(ctx, source.document_id)
    )
      ctx.fail("SOURCE_NOT_FINAL");
    if (!checked.has(source.document_id)) {
      checked.add(source.document_id);
      checkOpenSource(ctx, ctx.documentRow(source.document_id));
    }
    const sourceType = ctx.type(source.doc_type);
    if (!sourceType.convertsTo.includes(type.id))
      ctx.fail("CONVERSION_NOT_ALLOWED", {
        source: sourceType.label,
        target: type.label,
      });
    const left = remainingOf(
      progressOf(ctx, source),
      type.role,
      sourceType.role
    );
    checkRemaining(ctx, [sourceType, type], accept, {
      line: position,
      quantity,
      left,
    });
  }
};

/** The next number of a series in a year: `data`'s series, above any given (`highestGiven`). */
const nextNumber = (ctx: Context, series: SeriesRow, year: number): string => {
  const key = `commercialdocument.${series.id}.${String(year)}`;
  const highest = highestGiven(ctx, series, year);
  if (highest > 0) ctx.sequences.ensureAtLeast(key, highest);
  const { value } = ctx.sequences.next(key, { node: false });
  if (value > MAX_RUNNING_NUMBER)
    ctx.fail("SERIES_FULL", { prefix: series.prefix, year });
  return formatDocumentNumber(series.prefix, year, value);
};

/**
 * The number an owner gives a document of a type it numbers (a receipt: domain-treasury's makbuz
 * number): 1 to 40 characters, used by no other live document of the type.
 */
const ownerNumber = (
  ctx: Context,
  type: DocumentTypeDefinition,
  given: string | undefined
): string => {
  const number = (given ?? "").trim();
  if (number === "" || number.length > 40) ctx.fail("NUMBER_REQUIRED");
  const taken = ctx.get<{ one: number }>(
    "SELECT 1 AS one FROM commercialdocument_document WHERE type = ? AND number = ? AND deleted_at IS NULL",
    type.id,
    number
  );
  if (taken !== undefined) ctx.fail("NUMBER_TAKEN", { number });
  return number;
};

/**
 * Whether a series numbers a document of this type: its own type's, and for a return the series
 * of the document it gives back (a sales return is an invoice of type IADE, numbered in the
 * sales invoices' series).
 */
const numbersType = (
  ctx: Context,
  series: SeriesRow,
  type: DocumentTypeDefinition
): boolean =>
  series.document_type === type.id ||
  (type.role === "return" &&
    ctx.types.get(series.document_type)?.convertsTo.includes(type.id) === true);

/** The series a document is numbered from, checked for its type and this node. */
const seriesFor = (
  ctx: Context,
  row: DocumentRow,
  given: string | null | undefined
): SeriesRow => {
  const id = given ?? row.series_id;
  const series =
    id === null
      ? (ctx.get<SeriesRow>(
          `SELECT * FROM commercialdocument_series WHERE document_type = ? AND node_id = ? AND is_default = 1
             AND is_active = 1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`,
          row.type,
          ctx.data.nodeId
        ) ?? ctx.fail("SERIES_REQUIRED"))
      : findSeries(ctx, id);
  if (series.is_active !== 1)
    ctx.fail("SERIES_INACTIVE", { prefix: series.prefix });
  if (!numbersType(ctx, series, ctx.type(row.type)))
    ctx.fail("SERIES_TYPE_MISMATCH", { prefix: series.prefix });
  if (series.node_id !== ctx.data.nodeId)
    ctx.fail("SERIES_OTHER_NODE", { prefix: series.prefix });
  return series;
};

/**
 * Posts a final document to its cari account through the ledger (data contract §7.2,
 * `source_type = 'commercialdocument.document'`): the payable, in the account's currency, the document's
 * own when they match, its lira amount on a TRY account. Answers the movement's id, or null when
 * the type posts nothing (or the host keeps it off the ledger) or nothing is payable.
 */
const postToLedger = (
  ctx: Context,
  type: DocumentTypeDefinition,
  row: DocumentRow,
  number: string,
  payable: number,
  payableBase: number
): string | null => {
  if (!ctx.posts(type) || payable <= 0 || row.account_id === null) return null;
  const ledger = ctx.ledger() ?? ctx.fail("LEDGER_MISSING");
  const account =
    ledger.account(row.account_id as AccountId) ??
    ctx.fail("ACCOUNT_NOT_FOUND");
  const same = account.currency === row.currency;
  if (!same && account.currency !== BASE_CURRENCY)
    ctx.fail("CURRENCY_MISMATCH", {
      currency: row.currency,
      accountCurrency: account.currency,
    });
  const foreign = same && row.currency !== BASE_CURRENCY;
  const movement = ledger.post({
    accountId: account.id,
    date: row.date,
    ...(row.due_date === null ? {} : { dueDate: row.due_date }),
    kind: type.movementKind as string,
    // `posts` said the type posts: its side is debit or credit.
    side: type.account as MovementSide,
    amount: (same ? payable : payableBase) as Kurus,
    ...(foreign
      ? {
          rate: row.rate as never,
          rateDate: row.rate_date,
          amountBase: payableBase as Kurus,
        }
      : {}),
    sourceType: "commercialdocument.document",
    sourceId: row.id,
    reference: number,
    description: ctx.texts.types[type.id] ?? type.label,
  });
  return movement.id;
};

/** Options of `finalize`. */
type FinalizeOptions = {
  /** The series to number it from; default the draft's, else the type's default series. */
  readonly seriesId?: string | null;
  /** The owner's number, for a type its owner numbers. */
  readonly number?: string;
  /** The e-document scenario it is issued with, over the draft's. */
  readonly scenario?: string;
  /**
   * Whether the document posts its debt to its cari account; default true. False when the host
   * posts this document's debt itself in the same transaction (the lines of a payment plan): the
   * document then has no movement and no open amount, and the host takes its own postings back
   * when the document is cancelled or rejected.
   */
  readonly postsDebt?: boolean;
  /**
   * Why its lines without VAT have none (GİB's code), for a tax document's lines that do not say
   * it. Given at all, null included, it says that the host can ask for it: while a line has none,
   * the refusal is `EXEMPTION_MISSING` and names the field `exemption`.
   */
  readonly exemption?: string | null;
  /**
   * The questions already answered with yes: `over_quantity` takes in more than was ordered
   * (`MORE_THAN_ORDERED`).
   */
  readonly accept?: readonly string[];
};

/**
 * Makes a draft final in one transaction (`kesinlestir`, engine specification §4.4): it is
 * checked again, numbered, posted to its cari account, its lines and breakdown frozen, its
 * links written, its source lines' progress moved, and `commercialdocument.finalized` raised with the stock
 * lines; a throw anywhere (a hook's included) leaves the draft as it was and the number unused.
 */
const finalize = (
  ctx: Context,
  id: string,
  version: number,
  options: FinalizeOptions = {}
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = ctx.documentRow(id);
    if (row.status === "final" || row.status === "pending_approval")
      ctx.fail("NOT_DRAFT", {
        status: ctx.texts.statuses[row.status as "final"],
      });
    if (row.hold_reason !== null)
      ctx.fail("DOCUMENT_HELD", {
        reason: ctx.texts.holds[row.hold_reason as HoldReason],
      });
    if (row.fix_issues_json !== null) ctx.fail("NEEDS_FIX");
    const type = ctx.type(row.type);
    if (type.taxDocument) sayExemption(ctx, id, options.exemption);
    const lines = ctx.linesOf(id);
    const stored = draftInputOf(row, lines);
    // The amounts carried from source lines, again: a part finalized since the draft was saved
    // has taken its share.
    const carried = carriedLines(ctx, type.role, lines.map(toLine), stored);
    const input = { ...stored, lines: carried };
    if (
      row.status === "draft" &&
      ctx.requiresApproval(readDocument(ctx, row, { withLines: true }))
    )
      ctx.fail("APPROVAL_REQUIRED");
    // The lines as stored: an item its source has dropped since does not stop the document.
    const calculation = calculationOf(input);
    const issues: DocumentIssue[] = validateDocument(input, type, {
      texts: ctx.texts,
      calculation,
    });
    if (issues.length > 0)
      ctx.fail(
        "DOCUMENT_INVALID",
        { count: issues.length, first: (issues[0] as DocumentIssue).message },
        [],
        { issues }
      );
    checkChain(ctx, type, lines, options.accept ?? []);
    // The number: a revision keeps its quote's; otherwise the series gives the next one.
    let seriesId: string | null;
    let number: string;
    if (type.numberedBy === "owner") {
      // Catalog Ç26: the owner's number (a receipt's makbuz number from domain-treasury).
      seriesId = null;
      number = ownerNumber(ctx, type, options.number);
    } else if (options.number !== undefined) {
      return ctx.fail("NUMBER_FROM_SERIES");
    } else if (row.revision_of !== null) {
      const first = readDocument(ctx, ctx.documentRow(row.revision_of), {
        withLines: false,
      });
      seriesId = first.seriesId as string;
      // A revised quote is final, so it has its number.
      number = first.number as string;
    } else {
      const series = seriesFor(ctx, row, options.seriesId);
      seriesId = series.id;
      number = nextNumber(ctx, series, Number(row.date.slice(0, 4)));
    }
    // A foreign document without its rate stopped at the issues: the lira totals are there.
    const totals = calculation.totals;
    const baseTotals = calculation.baseTotals as BaseTotals;
    const movementId =
      options.postsDebt === false
        ? null
        : postToLedger(
            ctx,
            type,
            row,
            number,
            totals.payable,
            baseTotals.payable
          );
    const finalizedAt = ctx.data.now();
    lines.forEach((line, index) => {
      const result = calculation.result.lines[index] as DocumentLineResult;
      ctx.stores.line.update(line.id, line.version, {
        discount_amount: carried[index]?.discountAmount,
        special_vat_base: carried[index]?.specialVatBase,
        gross_amount: result.gross,
        line_discount: result.lineDiscount,
        allocated_discount: result.allocatedDiscount,
        base_amount: result.base,
        otv_amount: result.otv,
        other_tax_amount: result.otherTax,
        vat_amount: result.vat,
        withholding_amount: result.withholding,
        stopaj_amount: result.stopaj,
        line_total: result.total,
        payable_amount: result.payable,
        finalized_at: finalizedAt,
      });
    });
    ctx.stores.document.update(id, version, {
      status: "final",
      series_id: seriesId,
      number,
      scenario: options.scenario ?? row.scenario,
      line_total: totals.lineTotal,
      discount_total: totals.discountTotal,
      document_discount: totals.documentDiscount,
      subtotal: totals.subtotal,
      otv_total: totals.otvTotal,
      other_tax_total: totals.otherTaxTotal,
      vat_total: totals.vatTotal,
      withholding_total: totals.withholdingTotal,
      stopaj_total: totals.stopajTotal,
      grand_total: totals.grandTotal,
      payable_amount: totals.payable,
      subtotal_base: baseTotals.subtotal,
      otv_total_base: baseTotals.otvTotal,
      other_tax_total_base: baseTotals.otherTaxTotal,
      vat_total_base: baseTotals.vatTotal,
      withholding_total_base: baseTotals.withholdingTotal,
      stopaj_total_base: baseTotals.stopajTotal,
      grand_total_base: baseTotals.grandTotal,
      payable_base: baseTotals.payable,
      movement_id: movementId,
      finalized_at: finalizedAt,
    });
    calculation.result.taxes.forEach((tax, index) => {
      ctx.stores.tax.insert({
        document_id: id,
        position: index + 1,
        tax_type: tax.type,
        code: tax.code,
        tax_rate: tax.rate,
        numerator: tax.numerator,
        denominator: tax.denominator,
        exemption_code: tax.exemptionCode,
        base_amount: tax.base,
        amount: tax.amount,
        adjustment: tax.adjustment,
      });
    });
    // The links: the source documents of the lines, and the revised quote.
    const sources = new Set<string>();
    for (const line of lines)
      if (line.source_line_id !== null)
        sources.add(
          (
            ctx.get<{ document_id: string }>(
              "SELECT document_id FROM commercialdocument_line WHERE id = ?",
              line.source_line_id
            ) as { document_id: string }
          ).document_id
        );
    for (const source of sources)
      ctx.stores.link.insert({
        source_id: source,
        target_id: id,
        kind: type.role === "return" ? "return" : "conversion",
        created_by: ctx.data.actor(),
      });
    if (row.revision_of !== null) {
      ctx.stores.link.insert({
        source_id: row.revision_of,
        target_id: id,
        kind: "revision",
        created_by: ctx.data.actor(),
      });
      ctx.stores.event.insert({
        document_id: row.revision_of,
        kind: "superseded",
        reason: null,
        date: row.date,
        created_by: ctx.data.actor(),
      });
    }
    refreshProgress(
      ctx,
      lines.flatMap((line) =>
        line.source_line_id === null ? [] : [line.source_line_id]
      )
    );
    const document = getDocument(ctx, id) as CommercialDocument;
    ctx.emit({
      type: "commercialdocument.finalized",
      document,
      stock: stockOf(ctx, type, ctx.linesOf(id)),
    });
    return document;
  });

/**
 * Takes a final document back by reversal: cancelled (`iptal_et`) or rejected by its receiver
 * (an e-document's commercial rejection, `reject`). The event is added to its ledger with the
 * reason (a rejection's is required), its cari posting reversed on `date`, its source lines' progress given back and
 * `commercialdocument.cancelled` or `commercialdocument.rejected` raised with the stock lines to reverse. The number is
 * never given again. A document later documents were made from is refused until they are
 * taken back.
 */
const takeBack = (
  ctx: Context,
  id: string,
  input: { reason?: string | null; date?: string },
  kind: "cancelled" | "rejected"
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const type = ctx.type(row.type);
    if (
      kind === "rejected" &&
      type.role !== "invoice" &&
      type.role !== "return"
    )
      ctx.fail("REJECT_NOT_ALLOWED");
    const reason = (input.reason ?? "").trim();
    if (reason === "" && kind === "rejected") ctx.fail("REASON_REQUIRED");
    const date = input.date ?? todayIso(ctx.data.now());
    if (!isDay(date))
      ctx.fail("INVALID_INPUT", {}, [
        { field: "date", message: ctx.texts.validation.date },
      ]);
    const successor = ctx.get<{ id: string }>(
      `SELECT d.id FROM commercialdocument_line t
         JOIN commercialdocument_line s ON s.id = t.source_line_id
         JOIN commercialdocument_document d ON d.id = t.document_id
        WHERE s.document_id = ? AND t.deleted_at IS NULL AND d.status = 'final' AND d.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM commercialdocument_event c WHERE c.document_id = d.id
            AND c.kind IN ('cancelled', 'rejected'))
        LIMIT 1`,
      id
    );
    if (successor !== undefined) ctx.fail("HAS_SUCCESSORS");
    const lines = ctx.linesOf(id);
    // An order gives back what it still holds (nothing once closed by hand: the close released
    // it); any other document the lines it handed over, their releases as they stand now.
    const stock =
      type.stock !== "reserve"
        ? stockOf(ctx, type, lines)
        : closedByHand(ctx, id)
          ? []
          : heldRest(ctx, type, lines);
    ctx.stores.event.insert({
      document_id: id,
      kind,
      reason: reason === "" ? null : reason,
      date,
      created_by: ctx.data.actor(),
    });
    if (row.movement_id !== null) {
      const ledger = ctx.ledger() ?? ctx.fail("LEDGER_MISSING");
      const posted = ledger.get(row.movement_id as MovementId);
      if (posted !== null && posted.reversedBy === null)
        ledger.reverse(row.movement_id as MovementId, {
          date,
          ...(reason === "" ? {} : { reason }),
        });
    }
    refreshProgress(
      ctx,
      lines.flatMap((line) =>
        line.source_line_id === null ? [] : [line.source_line_id]
      )
    );
    const document = getDocument(ctx, id) as CommercialDocument;
    ctx.emit({
      type:
        kind === "cancelled"
          ? "commercialdocument.cancelled"
          : "commercialdocument.rejected",
      document,
      stock,
      reason,
    });
    return document;
  });

/** Cancels a final document by reversal (`iptal_et`). */
const cancel = (
  ctx: Context,
  id: string,
  input: { reason?: string | null; date?: string } = {}
): CommercialDocument => takeBack(ctx, id, input, "cancelled");

/**
 * Records that the receiver rejected a final invoice or return (an e-document's commercial
 * rejection, ticari ret): it is `rejected`, its cari posting reversed, `commercialdocument.rejected`
 * raised with its stock lines to reverse. A new document is made for it again (Yeniden Düzenle).
 */
const reject = (
  ctx: Context,
  id: string,
  input: { reason: string; date: string }
): CommercialDocument => takeBack(ctx, id, input, "rejected");

/**
 * Closes a final order, dispatch, quote or proforma by hand (an order's rest will not be
 * delivered; nothing more is made from it), or opens it again. Closing an order raises
 * `commercialdocument.closed` with what it leaves undelivered (to release), opening it again
 * `commercialdocument.reopened` with the same rest (to reserve again).
 */
const setClosed = (
  ctx: Context,
  id: string,
  closed: boolean,
  reason: string | null
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const type = ctx.type(row.type);
    const current = readDocument(ctx, row, { withLines: false });
    if (closed) {
      if (
        !["order", "dispatch", "quote", "proforma"].includes(type.role) ||
        current.status !== "final"
      )
        ctx.fail("NOT_CLOSABLE");
    } else if (current.closedBy !== "manual") ctx.fail("NOT_CLOSED");
    ctx.stores.event.insert({
      document_id: id,
      kind: closed ? "closed" : "reopened",
      reason,
      date: null,
      created_by: ctx.data.actor(),
    });
    const document = getDocument(ctx, id) as CommercialDocument;
    // An order's undelivered rest: released by the close, reserved again by the reopen.
    const stock = heldRest(ctx, type, ctx.linesOf(id));
    ctx.emit(
      closed
        ? { type: "commercialdocument.closed", document, stock }
        : { type: "commercialdocument.reopened", document, stock }
    );
    return document;
  });

/** A quote's decision is taken back unless a newer revision, an order or an invoice stands on it. */
const checkReopening = (
  ctx: Context,
  id: string,
  outcome: QuoteOutcome | null
): void => {
  if (outcome === "superseded") ctx.fail("OUTCOME_NOT_ALLOWED");
  const made = ctx
    .all<{ id: string; type: string; number: string }>(
      `SELECT d.id, d.type, d.number FROM commercialdocument_link k
         JOIN commercialdocument_document d ON d.id = k.target_id
        WHERE k.source_id = ? AND k.kind = 'conversion' AND ${LIVE_FINAL}
        ORDER BY d.finalized_at, d.id`,
      id
    )
    .find(({ type }) => ["order", "invoice"].includes(ctx.type(type).role));
  if (made !== undefined)
    ctx.fail(
      "OUTCOME_IN_USE",
      {
        document: `${made.number} numaralı ${ctx.type(made.type).label.toLocaleLowerCase("tr")}`,
      },
      [],
      { documentId: made.id, documentType: made.type, number: made.number }
    );
};

/**
 * Records a decision on a final, open quote (`sonuclandi`): accepted, rejected or lost end it,
 * `considering` leaves it open, and opens it again after one of those three. Accepting a quote
 * with options names the option (its selected one when left out), which its order is made of.
 */
const setOutcome = (
  ctx: Context,
  id: string,
  outcome: QuoteDecision,
  reason: string | null,
  option?: string | null
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const current = readDocument(ctx, row, { withLines: false });
    if (outcome === "considering" && current.closedBy === "outcome")
      checkReopening(ctx, id, current.outcome);
    else if (current.role !== "quote" || current.status !== "final")
      ctx.fail("OUTCOME_NOT_ALLOWED");
    const keys = toOptions(row).map((each) => each.key);
    const given = option ?? null;
    if (given !== null && !keys.includes(given))
      ctx.fail("OPTION_UNKNOWN", { option: given });
    const chosen =
      outcome === "accepted" && keys.length > 0
        ? (given ?? row.selected_option ?? ctx.fail("OPTION_REQUIRED"))
        : given;
    ctx.stores.event.insert({
      document_id: id,
      kind: outcome,
      reason,
      date: null,
      created_by: ctx.data.actor(),
      option_key: chosen,
    });
    const document = getDocument(ctx, id) as CommercialDocument;
    ctx.emit({
      type: "commercialdocument.decided",
      document,
      outcome,
      option: chosen,
    });
    return document;
  });

/** Links two final documents for reference (`referans`): a credit note's invoice, a contract. */
const addReference = (
  ctx: Context,
  sourceId: string,
  targetId: string
): void => {
  ctx.data.transaction(() => {
    if (sourceId === targetId) ctx.fail("LINK_SELF");
    for (const id of [sourceId, targetId]) {
      const row = ctx.documentRow(id);
      if (row.status !== "final") ctx.fail("NOT_FINAL");
    }
    const exists = ctx.get<{ one: number }>(
      "SELECT 1 AS one FROM commercialdocument_link WHERE source_id = ? AND target_id = ? AND kind = 'reference'",
      sourceId,
      targetId
    );
    if (exists === undefined)
      ctx.stores.link.insert({
        source_id: sourceId,
        target_id: targetId,
        kind: "reference",
        created_by: ctx.data.actor(),
      });
  });
};

export type { FinalizeOptions };
export {
  addReference,
  cancel,
  finalize,
  nextNumber,
  reject,
  setClosed,
  setOutcome,
  stockOf,
};
