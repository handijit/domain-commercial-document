import { divideRounded } from "@handijitcom/decimal";
import type { Kurus, Qty4 } from "@handijitcom/decimal";

import type { CommercialDocument } from "../../types/model";
import { calculateCommercialDocument } from "../calculate";

// GİB's invoice states every line without VAT: its price, its discount and its amount. A document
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

/** The unit price with the fewest decimals (at least two) that times the quantity is `amount`. */
const unitPriceOf = (
  amount: number,
  quantity: Qty4,
  digits: number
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
      divideRounded(value * BigInt(quantity) * minor, unit) === BigInt(amount)
    )
      return { value: Number(value), scale };
  }
};

/** A document's figures as GİB's invoice states them; `digits` is its currency's decimals. */
const invoiceFigures = (
  document: CommercialDocument,
  digits: number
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
  // What each line would be without any discount: the discount is stated without its VAT too.
  const whole = calculateCommercialDocument({
    date: document.date,
    currency: document.currency,
    rate: document.rate,
    pricesIncludeVat: true,
    lines: document.lines.map((line) => ({
      ...line,
      discountRates: [],
      discountAmount: 0 as Kurus,
    })),
  }).result.lines;
  const lines = document.lines.map((line, index): LineFigures => {
    const discounted = line.lineDiscount + line.allocatedDiscount !== 0;
    const gross = discounted
      ? Math.max(line.baseAmount, (whole[index] as { base: Kurus }).base)
      : line.baseAmount;
    return {
      price: unitPriceOf(gross, line.quantity, digits),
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

export { invoiceFigures };
export type { InvoiceFigures, LineFigures, UnitPrice };
