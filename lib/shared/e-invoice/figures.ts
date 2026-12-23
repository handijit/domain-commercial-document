import { divideRounded } from "@handijitcom/decimal";
import type { Kurus, Qty4 } from "@handijitcom/decimal";
import { minorUnitOf } from "@handijitcom/tr-codes";

import type { CommercialDocument } from "../../types/model";
import { calculateCommercialDocument } from "../calculate";

// The one place a document's lines are worked out without VAT, for GİB's file, for the portal's sheet
// and for paper. GİB's invoice states every line without VAT: its price, its discount and its amount. A document
// whose prices include VAT is written from what its calculation gave: the line's base and VAT
// are the document's to the kuruş, so the totals are what the customer was told; the price
// without VAT is the shortest decimal that gives the line's amount exactly. The VAT rounded from
// the base alone may then differ from the line's by a kuruş (0,15 TL at %20 is 0,12 + 0,03,
// and %20 of 0,12 is 0,02); GİB's schematron compares neither.

/** A unit price: `value ÷ 10^scale`. */
type UnitPrice = { readonly value: number; readonly scale: number };

/** A line's figures without VAT: `gross − discount` is the line's base. */
type LineFigures = {
  readonly price: UnitPrice;
  /** `quantity × price`, rounded to the currency's minor unit. */
  readonly gross: Kurus;
  /** Every discount of the line, its share of the document's included. */
  readonly discount: Kurus;
};

/** A document's figures without VAT. */
type InvoiceFigures = {
  readonly lines: readonly LineFigures[];
  /** Σ gross. */
  readonly lineTotal: Kurus;
  /** Σ discount. */
  readonly discountTotal: Kurus;
};

/** A currency's decimals, or null for a unit without them (gold, SDR). */
const digitsOf = (currency: string): number | null => {
  try {
    return minorUnitOf(currency);
  } catch {
    return null;
  }
};

/** One unit, in ten-thousandths. */
const ONE = 10_000 as Qty4;

/**
 * The unit price with the fewest decimals (at least two) that times the quantity is `amount`; with
 * `most` decimals the nearest one, when none of them gives it.
 */
const unitPriceOf = (
  amount: number,
  quantity: Qty4,
  digits: number,
  most: number
): UnitPrice => {
  const minor = 10n ** BigInt(digits);
  for (let scale = 2; ; scale += 1) {
    // Amounts are in the minor unit, quantities in ten-thousandths.
    const unit = 10_000n * 10n ** BigInt(scale);
    const value = divideRounded(
      BigInt(amount) * unit,
      BigInt(quantity) * minor
    );
    if (
      scale === most ||
      divideRounded(value * BigInt(quantity) * minor, unit) === BigInt(amount)
    )
      return { value: Number(value), scale };
  }
};

/**
 * A document's figures without VAT, as GİB's invoice states them; `digits` is its currency's
 * decimals, `most` those a price may have (default as many as it takes).
 */
const invoiceFigures = (
  document: CommercialDocument,
  digits: number,
  most = Number.POSITIVE_INFINITY
): InvoiceFigures => {
  if (!document.pricesIncludeVat)
    return {
      lines: document.lines.map((line) => ({
        price: { value: line.unitPrice, scale: 4 },
        gross: line.grossAmount,
        discount: (line.lineDiscount + line.allocatedDiscount) as Kurus,
      })),
      lineTotal: document.totals.lineTotal,
      discountTotal: document.totals.discountTotal,
    };
  // What each line would be without any discount: the discount is stated without its VAT too. A line
  // outside an offer's price, of another option or still without a quantity has a price as well.
  const whole = calculateCommercialDocument({
    date: document.date,
    currency: document.currency,
    rate: document.rate,
    pricesIncludeVat: true,
    lines: document.lines.map((line) => ({
      ...line,
      discountRates: [],
      discountAmount: 0 as Kurus,
      quantity: line.quantity > 0 ? line.quantity : ONE,
      option: null,
      inclusion: "included",
    })),
  }).result.lines;
  const lines = document.lines.map((line, index): LineFigures => {
    const { base } = whole[index] as { base: Kurus };
    if (line.quantity <= 0 || line.inclusion === "excluded")
      return {
        price: unitPriceOf(
          base,
          line.quantity > 0 ? line.quantity : ONE,
          digits,
          most
        ),
        gross: line.baseAmount,
        discount: 0 as Kurus,
      };
    const discounted = line.lineDiscount + line.allocatedDiscount !== 0;
    const gross = discounted
      ? Math.max(line.baseAmount, base)
      : line.baseAmount;
    return {
      price: unitPriceOf(gross, line.quantity, digits, most),
      gross: gross as Kurus,
      discount: (gross - line.baseAmount) as Kurus,
    };
  });
  const sum = (field: "gross" | "discount"): Kurus =>
    lines.reduce((total, line) => total + line[field], 0) as Kurus;
  return {
    lines,
    lineTotal: sum("gross"),
    discountTotal: sum("discount"),
  };
};

export { digitsOf, invoiceFigures };
export type { InvoiceFigures, LineFigures, UnitPrice };
