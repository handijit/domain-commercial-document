import type { Qty4 } from "@handijitcom/decimal";
import type {
  DocumentProgress,
  DocumentRole,
  QuoteDecision,
} from "@handijitcom/domain-commercial-document";

import type { Context } from "./context";
import type { LineRow, TaxRow } from "./rows";

// What the state and the columns of documents follow from, read for many documents at once: a
// statement a table, never one a document. Each reader takes ids and answers by their place.

type EventRow = {
  kind: string;
  reason: string | null;
  option_key: string | null;
  value: string | null;
  created_at: string;
};

/** The place of the id a row was read for. */
type At = { at: number };

/**
 * The SQL condition of a document that is final, not cancelled and not rejected by its receiver
 * (alias `d`). A quote's rejection is a decision, but a quote is never a later document.
 */
const LIVE_FINAL = `d.status = 'final' AND d.deleted_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM commercialdocument_event c WHERE c.document_id = d.id AND c.kind IN ('cancelled', 'rejected'))`;

/** Up to this many open amounts are asked of the ledger; more are read together. */
const ASKED_OF_LEDGER = 200;

/** The rows of each place, in the order they came. */
const byPlace = <Row extends At>(
  count: number,
  rows: readonly Row[]
): Row[][] => {
  const places = Array.from({ length: count }, (): Row[] => []);
  for (const row of rows) (places[row.at] as Row[]).push(row);
  return places;
};

/** Every event of the documents, oldest first. */
const eventsAt = (ctx: Context, ids: readonly string[]): EventRow[][] =>
  byPlace(
    ids.length,
    ctx.all<EventRow & At>(
      `SELECT j.key AS at, e.kind, e.reason, e.option_key, e.value, e.created_at
        FROM json_each(?) j CROSS JOIN commercialdocument_event e
        WHERE e.document_id = j.value ORDER BY j.key, e.created_at, e.id`,
      JSON.stringify(ids)
    )
  );

/** The live lines of the documents, in their order. */
const linesAt = (ctx: Context, ids: readonly string[]): LineRow[][] =>
  byPlace(
    ids.length,
    ctx.all<LineRow & At>(
      `SELECT j.key AS at, l.* FROM json_each(?) j CROSS JOIN commercialdocument_line l
        WHERE l.document_id = j.value AND l.deleted_at IS NULL ORDER BY j.key, l.position`,
      JSON.stringify(ids)
    )
  );

/** The stored tax rows of the documents, in their order. */
const taxesAt = (ctx: Context, ids: readonly string[]): TaxRow[][] =>
  byPlace(
    ids.length,
    ctx.all<TaxRow & At>(
      `SELECT j.key AS at, t.* FROM json_each(?) j CROSS JOIN commercialdocument_tax t
        WHERE t.document_id = j.value ORDER BY j.key, t.position`,
      JSON.stringify(ids)
    )
  );

type Carried = {
  readonly progress: DocumentProgress;
  /** Every line of quantity is delivered, or invoiced; false without such a line. */
  readonly delivered: boolean;
  readonly invoiced: boolean;
  /** Every line of quantity was given back. */
  readonly returned: boolean;
};

/** How far the lines of the documents were carried on, each document's together. */
const carriedAt = (
  ctx: Context,
  ids: readonly string[]
): (Carried | undefined)[] => {
  const places: (Carried | undefined)[] = [];
  for (const row of ctx.all<
    At & {
      quantity: number;
      delivered: number;
      invoiced: number;
      returned: number;
      undelivered: number;
      counted: number;
      undelivered_lines: number;
      uninvoiced_lines: number;
      unreturned_lines: number;
    }
  >(
    `SELECT at, SUM(quantity) AS quantity, SUM(delivered) AS delivered, SUM(invoiced) AS invoiced,
        SUM(returned) AS returned, SUM(undelivered) AS undelivered, SUM(quantity > 0) AS counted,
        SUM(quantity > 0 AND delivered < quantity) AS undelivered_lines,
        SUM(quantity > 0 AND invoiced + undelivered < quantity) AS uninvoiced_lines,
        SUM(quantity > 0 AND returned < quantity) AS unreturned_lines
      FROM (SELECT j.key AS at, l.quantity, COALESCE(p.delivered_quantity, 0) AS delivered,
          COALESCE(p.invoiced_quantity, 0) AS invoiced, COALESCE(p.returned_quantity, 0) AS returned,
          COALESCE((SELECT SUM(e.quantity) FROM commercialdocument_event e
            WHERE e.line_id = l.id AND e.kind = 'despatch_undelivered'), 0) AS undelivered
        FROM json_each(?) j CROSS JOIN commercialdocument_line l
        LEFT JOIN commercialdocument_line_progress p ON p.line_id = l.id
        WHERE l.document_id = j.value AND l.deleted_at IS NULL)
      GROUP BY at`,
    JSON.stringify(ids)
  ))
    places[row.at] = {
      progress: {
        quantity: row.quantity as Qty4,
        delivered: row.delivered as Qty4,
        invoiced: row.invoiced as Qty4,
        returned: row.returned as Qty4,
        undelivered: row.undelivered as Qty4,
      },
      delivered: row.counted > 0 && row.undelivered_lines === 0,
      invoiced: row.counted > 0 && row.uninvoiced_lines === 0,
      returned: row.counted > 0 && row.unreturned_lines === 0,
    };
  return places;
};

/** The places of the quotes a live, final order or invoice was made from. */
const convertedAt = (ctx: Context, ids: readonly string[]): Set<number> => {
  const converted = new Set<number>();
  for (const { at, type } of ctx.all<At & { type: string }>(
    `SELECT j.key AS at, d.type FROM json_each(?) j
      CROSS JOIN commercialdocument_link k ON k.source_id = j.value AND k.kind = 'conversion'
      CROSS JOIN commercialdocument_document d ON d.id = k.target_id WHERE ${LIVE_FINAL}`,
    JSON.stringify(ids)
  )) {
    const role = ctx.types.get(type)?.role;
    if (role === "order" || role === "invoice") converted.add(at);
  }
  return converted;
};

/**
 * What is open of the movements, null where the ledger knows none (or none is wired) and where the
 * debt was taken back: nobody paid it. A few are asked of the ledger; for a whole list its open
 * items are read together, where a movement that is not among them is settled.
 */
const openAmountsAt = (
  ctx: Context,
  movementIds: readonly string[]
): (number | null)[] => {
  const ledger = ctx.ledger();
  if (ledger === null) return movementIds.map(() => null);
  if (movementIds.length <= ASKED_OF_LEDGER)
    return movementIds.map((id) => {
      const movement = ledger.get(id as never);
      return movement?.reversedBy === null ? movement.openAmount : null;
    });
  const places: (number | null)[] = movementIds.map(() => null);
  for (const { at, open } of ctx.all<At & { open: number }>(
    `SELECT j.key AS at, COALESCE(o.open_amount, 0) AS open FROM json_each(?) j
      CROSS JOIN party_movement m ON m.id = j.value AND m.reversed_by IS NULL
      LEFT JOIN party_open_item o ON o.movement_id = m.id`,
    JSON.stringify(movementIds)
  ))
    places[at] = open;
  return places;
};

type EventFacts<Event> = {
  readonly cancelled: Event | null;
  readonly manual: "closed" | "reopened" | null;
  /** A quote's last decision, and its kind. */
  readonly decision: Event | null;
  readonly decided: QuoteDecision | null;
  readonly rejection: Event | null;
  readonly superseded: boolean;
};

/** What a document's events, oldest first, say of its state. */
const eventFactsOf = <Event extends { readonly kind: string }>(
  role: DocumentRole,
  events: readonly Event[]
): EventFacts<Event> => {
  let cancelled: Event | null = null;
  let manual: "closed" | "reopened" | null = null;
  let decision: Event | null = null;
  let rejection: Event | null = null;
  let superseded = false;
  for (const event of events) {
    const { kind } = event;
    if (kind === "cancelled") cancelled = event;
    else if (kind === "closed" || kind === "reopened") manual = kind;
    else if (kind === "superseded") superseded = true;
    else if (kind === "rejected" && role !== "quote") rejection = event;
    else if (
      role === "quote" &&
      ["accepted", "rejected", "lost", "considering"].includes(kind)
    )
      decision = event;
  }
  return {
    cancelled,
    manual,
    decision,
    decided: ((decision as Event | null)?.kind ?? null) as QuoteDecision | null,
    rejection,
    superseded,
  };
};

export {
  carriedAt,
  convertedAt,
  eventFactsOf,
  eventsAt,
  linesAt,
  LIVE_FINAL,
  openAmountsAt,
  taxesAt,
};
export type { Carried, EventRow };
