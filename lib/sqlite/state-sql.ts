import type { DocumentRole } from "@handijitcom/domain-commercial-document";

import type { Context } from "./context";
import { LIVE_FINAL } from "./facts";

// `resolveState` in SQL, for a list that is filtered or ordered by the state: working it out in
// the statement keeps every document but the page's in the file. It is the same rule in the same
// order; the tests hold the two against each other over documents in every state.

/** The events a state follows from, as the bits of `state_events`. */
const CANCELLED = 1;
const REJECTED = 2;
const SUPERSEDED = 4;
const CLOSED = 8;
const DECIDED = 16;

const bit = (test: string, value: number): string =>
  `MAX(${test}) * ${String(value)}`;

/** The columns `stateSql` and `outcomeSql` read, of a document `d`. */
const STATE_COLUMNS = `d.type, d.status, d.movement_id, d.valid_until, d.fix_issues_json IS NOT NULL AS needs_fix,
  CASE WHEN d.status = 'final' THEN (SELECT ${[
    bit("e.kind = 'cancelled'", CANCELLED),
    bit("e.kind = 'rejected'", REJECTED),
    bit("e.kind = 'superseded'", SUPERSEDED),
    bit("e.kind = 'closed'", CLOSED),
    bit("e.kind IN ('accepted', 'rejected', 'lost')", DECIDED),
  ].join(" + ")}
    FROM commercialdocument_event e WHERE e.document_id = d.id) END AS state_events`;

const has = (event: number): string => `s.state_events & ${String(event)}`;

/** The last event of these kinds of a document `s`. */
const lastOf = (kinds: readonly string[]): string =>
  `(SELECT e.kind FROM commercialdocument_event e WHERE e.document_id = s.id
    AND e.kind IN (${kinds.map((kind) => `'${kind}'`).join(", ")}) ORDER BY e.created_at DESC, e.id DESC LIMIT 1)`;

/** Whether a document `s` has lines of quantity and none of them is short of it. */
const isWhole = (carried: string): string => `(EXISTS (
    SELECT 1 FROM commercialdocument_line l WHERE l.document_id = s.id AND l.deleted_at IS NULL AND l.quantity > 0)
  AND NOT EXISTS (
    SELECT 1 FROM commercialdocument_line l LEFT JOIN commercialdocument_line_progress p ON p.line_id = l.id
    WHERE l.document_id = s.id AND l.deleted_at IS NULL AND l.quantity > 0 AND ${carried} < l.quantity))`;

/** Whether a document `s` is of a type with one of these roles. */
const isOf = (ctx: Context, ...roles: DocumentRole[]): string =>
  typeIn(ctx, "s.type", ...roles);

const typeIn = (
  ctx: Context,
  column: string,
  ...roles: DocumentRole[]
): string =>
  `${column} IN (${ctx.types
    .list()
    .filter(({ role }) => roles.includes(role))
    .map(({ id }) => `'${id.replaceAll("'", "''")}'`)
    .join(", ")})`;

/** How a quote `s` ended, or null: `resolveState`'s outcome. */
const outcomeSql = (ctx: Context): string => {
  const decision = lastOf(["accepted", "rejected", "lost", "considering"]);
  return `CASE WHEN s.status <> 'final' OR ${has(CANCELLED)} OR NOT ${isOf(ctx, "quote")} THEN NULL
    WHEN ${has(SUPERSEDED)} THEN 'superseded'
    WHEN ${has(DECIDED)} AND ${decision} <> 'considering' THEN ${decision}
    WHEN EXISTS (SELECT 1 FROM commercialdocument_link k JOIN commercialdocument_document d ON d.id = k.target_id
      WHERE k.source_id = s.id AND k.kind = 'conversion' AND ${typeIn(ctx, "d.type", "order", "invoice")}
        AND ${LIVE_FINAL}) THEN 'converted' END`;
};

/** The state of a document `s`: `resolveState`'s status. */
const stateSql = (ctx: Context): string => {
  const undelivered = `COALESCE((SELECT SUM(e.quantity) FROM commercialdocument_event e
    WHERE e.line_id = l.id AND e.kind = 'despatch_undelivered'), 0)`;
  return `CASE WHEN s.status = 'draft' AND s.needs_fix THEN 'needs_fix'
    WHEN s.status <> 'final' THEN s.status
    WHEN ${has(CANCELLED)} THEN 'cancelled'
    WHEN ${has(REJECTED)} AND NOT ${isOf(ctx, "quote")} THEN 'rejected'
    WHEN ${isOf(ctx, "quote")} AND ${outcomeSql(ctx)} IS NOT NULL THEN 'closed'
    WHEN ${has(CLOSED)} AND ${lastOf(["closed", "reopened"])} = 'closed' THEN 'closed'
    WHEN ${isOf(ctx, "order")} AND ${isWhole("COALESCE(p.delivered_quantity, 0)")} THEN 'closed'
    WHEN ${isOf(ctx, "dispatch")} AND ${isWhole(`COALESCE(p.invoiced_quantity, 0) + ${undelivered}`)} THEN 'closed'
    ${
      // The ledger keeps an open item while something is unpaid; a debt taken back was not paid.
      ctx.ledger() === null
        ? ""
        : `WHEN ${isOf(ctx, "invoice", "return")} AND s.movement_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM party_open_item o WHERE o.movement_id = s.movement_id)
      AND EXISTS (SELECT 1 FROM party_movement m WHERE m.id = s.movement_id AND m.reversed_by IS NULL) THEN 'closed'`
    }
    ELSE 'final' END`;
};

export { outcomeSql, STATE_COLUMNS, stateSql, typeIn };
