import type { Kurus } from "@handijitcom/decimal";
import {
  carriedShares,
  limitFieldOf,
  progressFieldsOf,
} from "@handijitcom/domain-commercial-document";
import type { DocumentRole } from "@handijitcom/domain-commercial-document";

import type { Context } from "./context";
import { LIVE_FINAL } from "./read";

// The amount discounts on the chain (engine specification §4.4 rule 16): a line made from a
// source line carries its share of the source line's amount discounts (its own `discountAmount`
// and its `allocatedDiscount`, its share of its document's discount, rate or amount) as its own
// `discountAmount`, in proportion to the quantity it carries, the kuruş remainder on the part
// that takes the rest. The parts that came before are tracked: a source line's amount is never
// given twice and all its parts add up to it exactly. The amount is the chain's, worked out
// whenever the draft is saved and again at `finalize`, so a part finalized meanwhile is counted.

/** A line as the rule reads it. */
type CarryLine = {
  readonly sourceLineId: string | null;
  readonly quantity: number;
  readonly discountAmount: number;
};

type SourceRow = {
  quantity: number;
  discount_amount: number;
  allocated_discount: number;
  doc_type: string;
};

const roleOf = (ctx: Context, type: string): DocumentRole =>
  ctx.types.get(type)?.role ?? "receipt";

/**
 * What is left of a source line for a target role: its amount discounts and its quantity, less
 * the final, live parts that count against the same progress field (all of it for a role that
 * puts no limit: an offer's lines may be ordered again).
 */
const leftOf = (
  ctx: Context,
  sourceLineId: string,
  targetRole: DocumentRole
): { amount: number; quantity: number } => {
  // The draft's and finalize's checks found the source line first.
  const source = ctx.get<SourceRow>(
    `SELECT l.quantity, l.discount_amount, l.allocated_discount, d.type AS doc_type
       FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id WHERE l.id = ?`,
    sourceLineId
  ) as SourceRow;
  const sourceRole = roleOf(ctx, source.doc_type);
  const field = limitFieldOf(targetRole, sourceRole);
  let amount = source.discount_amount + source.allocated_discount;
  let quantity = source.quantity;
  if (field !== null)
    for (const part of ctx.all<{
      quantity: number;
      discount_amount: number;
      type: string;
    }>(
      `SELECT l.quantity, l.discount_amount, d.type FROM commercialdocument_line l
         JOIN commercialdocument_document d ON d.id = l.document_id
        WHERE l.source_line_id = ? AND l.deleted_at IS NULL AND ${LIVE_FINAL}`,
      sourceLineId
    ))
      if (
        progressFieldsOf(roleOf(ctx, part.type), sourceRole).includes(field)
      ) {
        amount -= part.discount_amount;
        quantity -= part.quantity;
      }
  return { amount: Math.max(0, amount), quantity: Math.max(0, quantity) };
};

/**
 * The `discountAmount` of each line of a document of `targetRole`: a line from a source line
 * takes its share of what is left of the source line's amount discounts (the lines of the
 * document from one source line share it in their order); any other line keeps its own.
 */
const carriedDiscounts = (
  ctx: Context,
  targetRole: DocumentRole,
  lines: readonly CarryLine[]
): Kurus[] => {
  const amounts = lines.map((line) => line.discountAmount as Kurus);
  const bySource = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const id = line.sourceLineId;
    if (id !== null) bySource.set(id, [...(bySource.get(id) ?? []), index]);
  });
  for (const [sourceLineId, indexes] of bySource) {
    const left = leftOf(ctx, sourceLineId, targetRole);
    const shares = carriedShares(
      left.amount,
      left.quantity,
      indexes.map((index) => (lines[index] as CarryLine).quantity)
    );
    indexes.forEach((index, n) => {
      amounts[index] = shares[n] as Kurus;
    });
  }
  return amounts;
};

export { carriedDiscounts };
export type { CarryLine };
