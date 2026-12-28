import { allocate } from "@handijitcom/decimal";
import type { Kurus, Qty4 } from "@handijitcom/decimal";

import type {
  ClosedBy,
  DocumentRole,
  DocumentStatus,
  DocumentTypeDefinition,
  LineProgress,
  QuoteOutcome,
  RecordRef,
  StockLine,
  StoredStatus,
} from "../types/model";

// The document chain (engine specification §4.4 rule 16): a line of a final document carries on
// into lines of later documents through `kaynak_satir_id`. What a source line has delivered,
// invoiced and returned follows from the final, not cancelled lines that come from it; it is
// never written on the source (a final document never changes, data contract §1).

/** What a target line adds to its source line, by the two documents' roles. */
type ProgressField = "delivered" | "invoiced" | "returned";

/** The roles that offer: what comes from them is not counted against them. */
const OFFER_ROLES: ReadonlySet<DocumentRole> = new Set<DocumentRole>([
  "quote",
  "proforma",
]);

/**
 * The progress fields a target line adds to its source line: a dispatch delivers; an invoice
 * invoices, and delivers too when it comes straight from an order (no dispatch moved the goods);
 * a return returns. Nothing comes back for an offer's lines.
 */
const progressFieldsOf = (
  targetRole: DocumentRole,
  sourceRole: DocumentRole
): readonly ProgressField[] => {
  if (OFFER_ROLES.has(sourceRole)) return [];
  if (targetRole === "dispatch") return ["delivered"];
  if (targetRole === "invoice")
    return sourceRole === "order" ? ["invoiced", "delivered"] : ["invoiced"];
  if (targetRole === "return") return ["returned"];
  return [];
};

/** The progress field that limits a target role's lines from a source role's; null for none. */
const limitFieldOf = (
  targetRole: DocumentRole,
  sourceRole: DocumentRole
): ProgressField | null => {
  if (OFFER_ROLES.has(sourceRole)) return null;
  if (
    sourceRole === "order" &&
    (targetRole === "dispatch" || targetRole === "invoice")
  )
    return "delivered";
  if (sourceRole === "dispatch" && targetRole === "invoice") return "invoiced";
  if (targetRole === "return") return "returned";
  return null;
};

/**
 * What is left of a source line for a target role: an order line's undelivered quantity for a
 * dispatch or an invoice, a dispatch line's uninvoiced quantity for an invoice, an invoice
 * line's unreturned quantity for a return. Null when the role puts no limit (an offer's lines
 * may be ordered again). What the receiver did not take of a dispatch line is not left.
 */
const remainingOf = (
  progress: LineProgress,
  targetRole: DocumentRole,
  sourceRole: DocumentRole
): Qty4 | null => {
  const field = limitFieldOf(targetRole, sourceRole);
  return field === null
    ? null
    : (Math.max(
        0,
        progress.quantity - (progress.undelivered ?? 0) - progress[field]
      ) as Qty4);
};

/**
 * The amount discount each part of a source line takes (README, "Amount discounts on the
 * chain"): `left` of the line's amount discounts over `leftQuantity`, each part's share rounded
 * down, the kuruş remainder to the part that takes the rest (`lastShare`).
 */
const carriedShares = (
  left: number,
  leftQuantity: number,
  parts: readonly number[]
): Kurus[] => {
  const weights = parts.map((part) => Math.max(0, part));
  const rest = Math.max(
    0,
    leftQuantity - weights.reduce((sum, part) => sum + part, 0)
  );
  if (left <= 0 || weights.every((part) => part === 0))
    return parts.map(() => 0 as Kurus);
  return allocate(left as Kurus, [...weights, rest], "lastShare").slice(
    0,
    parts.length
  );
};

/** A line as the stock plan reads it. */
type StockPlanLine = {
  readonly id: string;
  readonly item: RecordRef | null;
  readonly warehouse: RecordRef | null;
  readonly quantity: Qty4;
  readonly unitCode: string | null;
  readonly tracksStock: boolean;
  readonly sourceLineId: string | null;
  readonly lotCode?: string | null;
  readonly serialNumbers?: readonly string[];
};

/**
 * The lines whose stock a final document moves (`commercialdocument.finalized`): the stock lines of a type
 * that moves stock, less the lines an earlier dispatch already moved (an invoice line that comes
 * from a dispatch line). A return always moves its goods back. `holdsReservation` says whether a
 * source line still holds a reservation (an open order's stock line): a line from it releases
 * its own quantity of it (`release`); from any other source, nothing.
 */
const stockLinesOf = (
  type: DocumentTypeDefinition,
  lines: readonly StockPlanLine[],
  sourceRoleOf: (lineId: string) => DocumentRole | null,
  holdsReservation: (sourceLineId: string) => boolean = () => false
): StockLine[] => {
  const effect = type.stock;
  if (effect === "none") return [];
  return lines.flatMap((line) => {
    if (!line.tracksStock || line.item === null || line.quantity <= 0)
      return [];
    if (
      type.role === "invoice" &&
      line.sourceLineId !== null &&
      sourceRoleOf(line.sourceLineId) === "dispatch"
    )
      return [];
    return [
      {
        lineId: line.id,
        item: line.item,
        warehouse: line.warehouse,
        effect,
        quantity: line.quantity,
        unitCode: line.unitCode,
        sourceLineId: line.sourceLineId,
        release:
          line.sourceLineId !== null && holdsReservation(line.sourceLineId)
            ? line.quantity
            : (0 as Qty4),
        lotCode: line.lotCode ?? null,
        serialNumbers: line.serialNumbers ?? [],
      },
    ];
  });
};

/** What the state of a document follows from. */
type StateFacts = {
  readonly storedStatus: StoredStatus;
  readonly role: DocumentRole;
  readonly cancelled: boolean;
  /** The last manual close or reopen event, or null. */
  readonly manual: "closed" | "reopened" | null;
  /**
   * A quote's ending decision (accepted, rejected, lost), or null; a `considering` leaves it
   * open.
   */
  readonly decision: "accepted" | "rejected" | "lost" | "considering" | null;
  /** The receiver rejected the document (e-document commercial rejection; not a quote). */
  readonly rejected?: boolean;
  /** A draft given back to its preparer to fix (`needs_fix`). */
  readonly needsFix?: boolean;
  readonly superseded: boolean;
  /** A quote with a final, live order (or invoice) made from it. */
  readonly converted: boolean;
  /** Every line of quantity is delivered (an order). */
  readonly delivered: boolean;
  /** Every line of quantity is invoiced (a dispatch). */
  readonly invoiced: boolean;
  /** What is unpaid of an invoice's or a return's posting; null when it posted nothing, or its debt was taken back. */
  readonly openAmount: number | null;
};

/** A document's state, its quote outcome and why it is closed. */
const resolveState = (
  facts: StateFacts
): {
  status: DocumentStatus;
  outcome: QuoteOutcome | null;
  closedBy: ClosedBy | null;
} => {
  if (facts.storedStatus !== "final")
    return {
      status:
        facts.storedStatus === "draft" && facts.needsFix === true
          ? "needs_fix"
          : facts.storedStatus,
      outcome: null,
      closedBy: null,
    };
  if (facts.cancelled)
    return { status: "cancelled", outcome: null, closedBy: null };
  if (facts.rejected === true && facts.role !== "quote")
    return { status: "rejected", outcome: null, closedBy: null };
  if (facts.role === "quote") {
    const decision = facts.decision === "considering" ? null : facts.decision;
    const outcome: QuoteOutcome | null = facts.superseded
      ? "superseded"
      : (decision ?? (facts.converted ? "converted" : null));
    if (outcome !== null)
      return { status: "closed", outcome, closedBy: "outcome" };
  }
  if (facts.manual === "closed")
    return { status: "closed", outcome: null, closedBy: "manual" };
  if (facts.role === "order" && facts.delivered)
    return { status: "closed", outcome: null, closedBy: "delivered" };
  if (facts.role === "dispatch" && facts.invoiced)
    return { status: "closed", outcome: null, closedBy: "invoiced" };
  if (
    (facts.role === "invoice" || facts.role === "return") &&
    facts.openAmount === 0
  )
    return { status: "closed", outcome: null, closedBy: "paid" };
  return { status: "final", outcome: null, closedBy: null };
};

export {
  carriedShares,
  limitFieldOf,
  progressFieldsOf,
  remainingOf,
  resolveState,
  stockLinesOf,
};
export type { ProgressField, StateFacts, StockPlanLine };
