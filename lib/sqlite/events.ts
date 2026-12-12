import type { SqlValue } from "@handijitcom/data/sqlite";
import type { Qty4 } from "@handijitcom/decimal";
import type {
  CommercialDocument,
  DocumentEventKind,
  DocumentEventRecord,
  FixIssue,
  HoldReason,
  UndeliveredLine,
} from "@handijitcom/domain-commercial-document";
import { isDay } from "@handijitcom/domain-tax";

import { finalRow, refreshProgress } from "./chain";
import type { Context } from "./context";
import { stockOf } from "./finalize";
import { getDocument, LIVE_FINAL, numberSql, progressOf } from "./read";
import type { DocumentRow } from "./rows";
import { toOptions } from "./rows";

// What happens to a document besides its drafting and finalization, written to its event ledger
// (`commercialdocument_event`): a draft held back or given back to its preparer, a quote's option talked over,
// a document sent or followed up, a dispatch line its receiver did not take,
// a document taken out of the accounting export. A final document never changes (data contract
// §1), so what follows it is added, never written on it.

type EventRow = {
  id: string;
  kind: string;
  number: string | null;
  reason: string | null;
  date: string | null;
  line_id: string | null;
  quantity: number | null;
  option_key: string | null;
  value: string | null;
  event_key: string | null;
  created_at: string;
  created_by: string | null;
};

/** Adds an event to a document's ledger. */
const addEvent = (
  ctx: Context,
  documentId: string,
  kind: DocumentEventKind,
  values: {
    reason?: string | null;
    date?: string | null;
    line_id?: string;
    quantity?: number;
    option_key?: string;
    value?: string;
    event_key?: string;
  } = {}
): void => {
  ctx.stores.event.insert({
    document_id: documentId,
    kind,
    number: null,
    reason: values.reason ?? null,
    date: values.date ?? null,
    created_by: ctx.data.actor(),
    ...values,
  });
};

/** A field's refusal as `INVALID_INPUT`. */
const invalid = (ctx: Context, field: string, message: string): never =>
  ctx.fail("INVALID_INPUT", {}, [{ field, message }]);

/** A non-blank text of at most `max` characters, trimmed; refused on `field` otherwise. */
const needText = (
  ctx: Context,
  value: unknown,
  field: string,
  max: number
): string => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed === "") invalid(ctx, field, ctx.texts.validation.required);
  if (trimmed.length > max) invalid(ctx, field, ctx.texts.validation.tooLong);
  return trimmed;
};

/** A document that is not final yet (a draft, waiting for or given its approval). */
const openRow = (ctx: Context, id: string): DocumentRow => {
  const row = ctx.documentRow(id);
  if (row.status === "final")
    ctx.fail("NOT_DRAFT", { status: ctx.texts.statuses.final });
  return row;
};

/**
 * Gives drafts back to whoever prepared them (`returnToPreparer`): each becomes `needs_fix`
 * with what is to be fixed, field by field, until it is saved again (`updateDraft`); a draft
 * waiting for or given its approval goes back to a draft. A final document is refused: it was
 * numbered, it is cancelled or returned instead. The preparer is the document's `createdBy`.
 */
const returnToPreparer = (
  ctx: Context,
  ids: readonly string[],
  issues: readonly Partial<FixIssue>[]
): CommercialDocument[] =>
  ctx.data.transaction(() => {
    if (issues.length === 0)
      invalid(ctx, "issues", ctx.texts.validation.issues);
    const fixes: FixIssue[] = issues.map((issue, index) => ({
      code: issue.code ?? null,
      line: issue.line ?? null,
      field: needText(ctx, issue.field, `issues.${String(index)}.field`, 200),
      message: needText(
        ctx,
        issue.message,
        `issues.${String(index)}.message`,
        500
      ),
    }));
    return [...new Set(ids)].map((id) => {
      const row = openRow(ctx, id);
      ctx.stores.document.update(id, row.version, {
        status: "draft",
        fix_issues_json: fixes,
      });
      addEvent(ctx, id, "returned_to_preparer", {
        reason: (fixes[0] as FixIssue).message,
      });
      return getDocument(ctx, id) as CommercialDocument;
    });
  });

/**
 * Holds a draft back from being final, or releases it (`null`): a subscriber whose card payment
 * was refused waits for it (`payment_pending`, Tahsilat Bekleyenler). `finalize` refuses a held
 * draft. The ledger keeps each hold and release.
 */
const setHold = (
  ctx: Context,
  id: string,
  reason: HoldReason | null
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = openRow(ctx, id);
    if (reason !== null && !Object.hasOwn(ctx.texts.holds, reason))
      invalid(ctx, "holdReason", ctx.texts.validation.holdReason);
    if (row.hold_reason !== reason) {
      ctx.stores.document.update(id, row.version, { hold_reason: reason });
      if (reason === null) addEvent(ctx, id, "released");
      else addEvent(ctx, id, "held", { value: reason });
    }
    return getDocument(ctx, id) as CommercialDocument;
  });

/**
 * Marks a quote's option as talked over with the customer (konuşulan seçenek): on a draft in its
 * options, on a final quote in its ledger. Marking it again changes nothing.
 */
const markDiscussed = (
  ctx: Context,
  id: string,
  option: string
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = ctx.documentRow(id);
    const options = toOptions(row);
    if (!options.some((each) => each.key === option))
      ctx.fail("OPTION_UNKNOWN", { option });
    if (row.status !== "final")
      ctx.stores.document.update(id, row.version, {
        options_json: options.map((each) =>
          each.key === option ? { ...each, discussed: true } : each
        ),
      });
    else {
      finalRow(ctx, id);
      const done =
        options.some(
          (each) => each.key === option && each.discussed === true
        ) ||
        ctx.get<{ one: number }>(
          "SELECT 1 AS one FROM commercialdocument_event WHERE document_id = ? AND kind = 'option_discussed' AND option_key = ?",
          id,
          option
        ) !== undefined;
      if (!done) addEvent(ctx, id, "option_discussed", { option_key: option });
    }
    return getDocument(ctx, id) as CommercialDocument;
  });

/** Records that a final document was sent (a quote by e-mail, an invoice's link), and how. */
const recordSent = (
  ctx: Context,
  id: string,
  input: { channel: string; date?: string | null }
): CommercialDocument =>
  ctx.data.transaction(() => {
    finalRow(ctx, id);
    const channel = needText(ctx, input.channel, "channel", 40);
    const date = input.date ?? null;
    if (date !== null && !isDay(date))
      invalid(ctx, "date", ctx.texts.validation.date);
    addEvent(ctx, id, "sent", { value: channel, date });
    return getDocument(ctx, id) as CommercialDocument;
  });

/**
 * Records a follow-up of a final document once per key (a quote's rule and threshold): answers
 * whether it is new, so a scan that runs again adds nothing.
 */
const recordFollowUp = (
  ctx: Context,
  id: string,
  key: string,
  note: string | null = null
): boolean =>
  ctx.data.transaction(() => {
    finalRow(ctx, id);
    const eventKey = needText(ctx, key, "key", 80);
    const done = ctx.get<{ one: number }>(
      "SELECT 1 AS one FROM commercialdocument_event WHERE document_id = ? AND kind = 'follow_up' AND event_key = ?",
      id,
      eventKey
    );
    if (done !== undefined) return false;
    addEvent(ctx, id, "follow_up", { event_key: eventKey, reason: note });
    return true;
  });

/**
 * Takes a final document out of the accounting export (aktarımdan çıkar), a cancelled one too
 * (an e-Arşiv invoice cancelled at the integrator). Once; again changes nothing.
 */
const excludeFromExport = (
  ctx: Context,
  id: string,
  reason: string | null = null
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = ctx.documentRow(id);
    if (row.status !== "final") ctx.fail("NOT_FINAL");
    if (getDocument(ctx, id)?.exportExcluded !== true)
      addEvent(ctx, id, "export_excluded", { reason });
    return getDocument(ctx, id) as CommercialDocument;
  });

/** A document's ledger, oldest first. */
const eventsOf = (ctx: Context, id: string): DocumentEventRecord[] =>
  ctx
    .all<EventRow>(
      "SELECT * FROM commercialdocument_event WHERE document_id = ? ORDER BY created_at, id",
      id
    )
    .map((row) => ({
      id: row.id,
      kind: row.kind as DocumentEventKind,
      number: row.number,
      reason: row.reason,
      date: row.date,
      lineId: row.line_id,
      quantity: row.quantity as Qty4 | null,
      option: row.option_key,
      value: row.value,
      key: row.event_key,
      createdAt: row.created_at,
      createdBy: row.created_by,
    }));

/** What `recordUndelivered` takes. */
type UndeliveredInput = {
  /** The day of the receiver's answer. */
  readonly date: string;
  readonly lines: readonly {
    readonly lineId: string;
    readonly quantity: Qty4;
    readonly reason: string;
  }[];
};

/**
 * Records what the receiver did not take of a final dispatch (an e-İrsaliye's rejection or
 * partial acceptance): a `despatch_undelivered` event a line, with its quantity and reason. The
 * quantity is no longer delivered against the order line it came from nor left to invoice; it is
 * at most what is neither invoiced nor already undelivered. `commercialdocument.undelivered` hands the
 * stock engine what came back, as a cancellation's lines are (an open order's reservation is
 * taken back by `release`).
 */
const recordUndelivered = (
  ctx: Context,
  id: string,
  input: UndeliveredInput
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const type = ctx.type(row.type);
    if (type.role !== "dispatch") ctx.fail("UNDELIVERED_NOT_ALLOWED");
    if (!isDay(input.date)) invalid(ctx, "date", ctx.texts.validation.date);
    if (input.lines.length === 0)
      invalid(ctx, "lines", ctx.texts.validation.quantity);
    const lines = ctx.linesOf(id);
    const asked = new Map<string, number>();
    const given = input.lines.map((each, index) => {
      const line =
        lines.find((own) => own.id === each.lineId) ??
        ctx.fail("LINE_NOT_FOUND");
      if (!Number.isInteger(each.quantity) || each.quantity <= 0)
        invalid(
          ctx,
          `lines.${String(index)}.quantity`,
          ctx.texts.validation.quantity
        );
      const reason = needText(
        ctx,
        each.reason,
        `lines.${String(index)}.reason`,
        500
      );
      const total = (asked.get(line.id) ?? 0) + each.quantity;
      asked.set(line.id, total);
      const progress = progressOf(ctx, line);
      const left =
        line.quantity - progress.invoiced - (progress.undelivered ?? 0);
      if (total > left)
        ctx.fail("QUANTITY_EXCEEDS_REMAINING", {
          line: line.position,
          remaining: String(left / 10_000).replace(".", ","),
        });
      return { line, quantity: each.quantity, reason };
    });
    // The stock that came back, before the events: the dispatch's own lines as they stood.
    const stock = stockOf(
      ctx,
      type,
      lines.filter((line) => asked.has(line.id)),
      asked
    );
    for (const { line, quantity, reason } of given)
      addEvent(ctx, id, "despatch_undelivered", {
        line_id: line.id,
        quantity,
        reason,
        date: input.date,
      });
    refreshProgress(
      ctx,
      given.flatMap(({ line }) =>
        line.source_line_id === null ? [] : [line.source_line_id]
      )
    );
    const document = getDocument(ctx, id) as CommercialDocument;
    ctx.emit({
      type: "commercialdocument.undelivered",
      document,
      stock,
      lines: given.map(({ line, quantity, reason }) => ({
        lineId: line.id,
        quantity,
        reason,
      })),
    });
    return document;
  });

/** What `undelivered` takes: the days of the receivers' answers, and an account. */
type UndeliveredQuery = {
  readonly from?: string;
  readonly to?: string;
  readonly accountId?: string;
};

/**
 * The dispatch lines their receivers did not take (Teslim Edilmeyenler), of dispatches that
 * still stand, newest answer first.
 */
const undeliveredLines = (
  ctx: Context,
  query: UndeliveredQuery = {}
): UndeliveredLine[] => {
  const where = [LIVE_FINAL, "e.kind = 'despatch_undelivered'"];
  const params: SqlValue[] = [];
  if (query.from !== undefined) {
    where.push("e.date >= ?");
    params.push(query.from);
  }
  if (query.to !== undefined) {
    where.push("e.date <= ?");
    params.push(query.to);
  }
  if (query.accountId !== undefined) {
    where.push("d.account_id = ?");
    params.push(query.accountId);
  }
  return ctx
    .all<{
      event_id: string;
      document_id: string;
      number: string | null;
      date: string;
      account_id: string | null;
      party_name: string | null;
      line_id: string;
      position: number;
      description: string;
      quantity: number;
      reason: string | null;
      recorded_on: string | null;
    }>(
      `SELECT e.id AS event_id, d.id AS document_id, ${numberSql("d")} AS number, d.date,
          d.account_id, d.party_name, l.id AS line_id, l.position, l.description, e.quantity,
          e.reason, e.date AS recorded_on
         FROM commercialdocument_event e JOIN commercialdocument_document d ON d.id = e.document_id
         JOIN commercialdocument_line l ON l.id = e.line_id
        WHERE ${where.join(" AND ")}
        ORDER BY e.date DESC, e.created_at DESC, e.id`,
      ...params
    )
    .map((row) => ({
      eventId: row.event_id,
      documentId: row.document_id,
      number: row.number,
      date: row.date,
      accountId: row.account_id,
      partyName: row.party_name,
      lineId: row.line_id,
      position: row.position,
      description: row.description,
      quantity: row.quantity as Qty4,
      reason: row.reason,
      recordedOn: row.recorded_on,
    }));
};

export {
  eventsOf,
  excludeFromExport,
  markDiscussed,
  recordFollowUp,
  recordSent,
  recordUndelivered,
  returnToPreparer,
  setHold,
  undeliveredLines,
};
export type { UndeliveredInput, UndeliveredQuery };
