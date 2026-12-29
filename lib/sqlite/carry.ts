import type { Kurus, Pct2 } from "@handijitcom/decimal";
import {
  calculateCommercialDocument,
  carriedShares,
  limitFieldOf,
  lineVatBase,
  progressFieldsOf,
} from "@handijitcom/domain-commercial-document";
import type {
  CarriedDiscount,
  DocumentRole,
  LineInput,
} from "@handijitcom/domain-commercial-document";

import type { Context } from "./context";
import { LIVE_FINAL } from "./read";
import { withAgreedDiscount } from "./rows";

// The amount discounts on the chain (engine specification §4.4 rule 16): a line made from a
// source line carries its share of the source line's amount discounts (its own `discountAmount`
// and its `allocatedDiscount`, its share of its document's discount, rate or amount) as its own
// `discountAmount`, in proportion to the quantity it carries, the kuruş remainder on the part
// that takes the rest. The parts that came before are tracked: a source line's amount is never
// given twice and all its parts add up to it exactly. The amount is the chain's, worked out
// whenever the draft is saved and again at `finalize`, so a part finalized meanwhile is counted.
//
// How much of that share its source's document gave on its whole is kept beside it
// (`carriedDiscount`), so a page and a paper show it under the lines as the source did. A draft may
// leave that part out (`dropsCarriedDiscount`): its lines keep the source lines' own discounts, and
// what it left out is not given to a later part.
//
// A source line's special VAT base (özel matrah) is shared the same way, from what its VAT was
// taken on (its document's discount already off it). A conversion fills it in; a return keeps
// it, since what is given back is what was taxed, while an invoice made from an older offer may
// take the day's own base (the bullion's value has moved).

/** A line as the rule reads it: a line input whose source and discount are written out. */
type CarryLine = LineInput & {
  readonly sourceLineId: string | null;
  readonly discountAmount: Kurus;
  readonly carriedDiscount: CarriedDiscount | null;
  readonly specialVatBase: Kurus | null;
};

/** What the rule reads of the draft beside its lines. */
type CarryHeader = {
  readonly date: string;
  readonly currency?: string;
  readonly pricesIncludeVat?: boolean;
  readonly dropsCarriedDiscount?: boolean;
};

type SourceRow = {
  id: string;
  quantity: number;
  discount_amount: number;
  carried_discount: number;
  carried_discount_rate: number | null;
  allocated_discount: number;
  special_vat_base: number | null;
  base_amount: number;
  vat_amount: number;
  vat_rate: number;
  prices_include_vat: number;
  document_id: string;
};

/** What is left of a source line for a target role. */
type SourceLeft = {
  /** Its amount discounts, its share of its documents' included. */
  readonly amount: number;
  /** Of `amount`, what its document, or one before it, gave on its whole. */
  readonly carried: number;
  readonly rate: Pct2 | null;
  readonly role: DocumentRole;
  readonly special: number | null;
  readonly quantity: number;
};

const roleOf = (ctx: Context, type: string): DocumentRole =>
  ctx.types.get(type)?.role ?? "receipt";

/**
 * What is left of a source line for a target role: its amount discounts, its special base (null
 * when it has none) and its quantity, less the final, live parts that count against the same
 * progress field (all of it for a role that puts no limit: an offer's lines may be ordered again).
 */
const leftOf = (
  ctx: Context,
  sourceLineId: string,
  targetRole: DocumentRole
): SourceLeft => {
  // The draft's and finalize's checks found the source line first.
  const stored = ctx.get<SourceRow>(
    `SELECT id, document_id, quantity, discount_amount, carried_discount, carried_discount_rate,
            allocated_discount, special_vat_base, base_amount, vat_amount, vat_rate
       FROM commercialdocument_line WHERE id = ?`,
    sourceLineId
  ) as SourceRow;
  // An order's discount may have changed since it was made final.
  const agreed = withAgreedDiscount(ctx.documentRow(stored.document_id));
  const source = agreed.line(stored);
  const document = agreed.row;
  const sourceRole = roleOf(ctx, document.type);
  const field = limitFieldOf(targetRole, sourceRole);
  const own = source.discount_amount - source.carried_discount;
  const wholeCarried = source.carried_discount + source.allocated_discount;
  let amount = source.discount_amount + source.allocated_discount;
  let carried = wholeCarried;
  const base =
    source.special_vat_base === null
      ? null
      : (lineVatBase(
          {
            specialVatBase: source.special_vat_base as Kurus,
            allocatedDiscount: source.allocated_discount as Kurus,
            baseAmount: source.base_amount as Kurus,
            vatAmount: source.vat_amount as Kurus,
            vatRate: source.vat_rate as Pct2,
          },
          document.prices_include_vat === 1
        ) as number);
  const whole = base ?? 0;
  let special = base;
  let quantity = source.quantity;
  if (field !== null)
    for (const part of ctx.all<{
      quantity: number;
      discount_amount: number;
      carried_discount: number;
      special_vat_base: number | null;
      type: string;
      drops_carried_discount: number;
    }>(
      `SELECT l.quantity, l.discount_amount, l.carried_discount, l.special_vat_base, d.type,
              d.drops_carried_discount FROM commercialdocument_line l
         JOIN commercialdocument_document d ON d.id = l.document_id
        WHERE l.source_line_id = ? AND l.deleted_at IS NULL AND ${LIVE_FINAL}`,
      sourceLineId
    ))
      if (
        progressFieldsOf(roleOf(ctx, part.type), sourceRole).includes(field)
      ) {
        // What a part left out is not another's; one made before the two were told apart has it in
        // its amount.
        const leftOut =
          part.drops_carried_discount === 1
            ? (carriedShares(wholeCarried, source.quantity, [
                part.quantity,
              ])[0] as number)
            : 0;
        amount -= part.discount_amount + leftOut;
        carried -=
          leftOut + (own === 0 ? part.discount_amount : part.carried_discount);
        // A return has the share given to it; any other part may have a base of its own, so it
        // takes what its quantity is of the source's.
        if (special !== null)
          special -=
            targetRole === "return"
              ? (part.special_vat_base as number)
              : (carriedShares(whole, source.quantity, [
                  part.quantity,
                ])[0] as number);
        quantity -= part.quantity;
      }
  const rates = [
    ...(source.allocated_discount === 0 ? [] : [document.discount_rate]),
    ...(source.carried_discount === 0 ? [] : [source.carried_discount_rate]),
  ];
  return {
    amount: Math.max(0, amount),
    carried: Math.min(Math.max(0, carried), Math.max(0, amount)),
    rate: (new Set(rates).size === 1 ? rates[0] : null) as Pct2 | null,
    role: sourceRole,
    special: special === null ? null : Math.max(0, special),
    quantity: Math.max(0, quantity),
  };
};

/** A line's part of what the documents before it gave on their whole; null for nothing. */
const carriedOf = (
  amount: number,
  { rate, role }: SourceLeft
): CarriedDiscount | null =>
  amount === 0 ? null : { amount: amount as Kurus, rate, from: role };

/** A line's amount without its VAT, document discount aside: its special base is at most this. */
const wholeBaseOf = (header: CarryHeader, line: CarryLine): number =>
  calculateCommercialDocument({
    date: header.date,
    ...(header.currency === undefined ? {} : { currency: header.currency }),
    pricesIncludeVat: header.pricesIncludeVat === true,
    lines: [{ ...line, specialVatBase: null, option: null }],
  }).totals.subtotal;

/**
 * The lines of a document of `targetRole` with what the chain gives them: a line from a source
 * line takes its share of what is left of the source line's amount discounts (the lines of the
 * document from one source line share it in their order) and, on a return or when `fill` asks
 * for it (a conversion), of its special base, never more than the line's own amount. Any other
 * line stays as given.
 */
const carriedLines = <Line extends CarryLine>(
  ctx: Context,
  targetRole: DocumentRole,
  lines: readonly Line[],
  header: CarryHeader,
  { fill = false }: { fill?: boolean } = {}
): Line[] => {
  const carried = [...lines];
  const bySource = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const id = line.sourceLineId;
    if (id !== null) bySource.set(id, [...(bySource.get(id) ?? []), index]);
  });
  for (const [sourceLineId, indexes] of bySource) {
    const left = leftOf(ctx, sourceLineId, targetRole);
    const parts = indexes.map((index) => (lines[index] as Line).quantity);
    const isDropped = header.dropsCarriedDiscount === true;
    const discounts = carriedShares(
      isDropped ? left.amount - left.carried : left.amount,
      left.quantity,
      parts
    );
    const ofDocuments = isDropped
      ? null
      : carriedShares(left.carried, left.quantity, parts);
    const bases =
      left.special === null
        ? null
        : carriedShares(left.special, left.quantity, parts);
    indexes.forEach((index, n) => {
      const line: Line = {
        ...(lines[index] as Line),
        discountAmount: discounts[n] as Kurus,
        carriedDiscount: carriedOf(
          Math.min(ofDocuments?.[n] ?? 0, discounts[n] as Kurus),
          left
        ),
      };
      carried[index] =
        fill || targetRole === "return"
          ? {
              ...line,
              specialVatBase:
                bases === null
                  ? null
                  : (Math.min(
                      bases[n] as Kurus,
                      wholeBaseOf(header, line)
                    ) as Kurus),
            }
          : line;
    });
  }
  return carried;
};

export { carriedLines };
export type { CarryHeader, CarryLine };
