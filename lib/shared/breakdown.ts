import { fillText, formatKurus, formatPct } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";
import type { TaxBreakdownRow } from "@handijitcom/domain-tax";
import { findCode, TAX_TYPES } from "@handijitcom/tr-codes";

import type { DocumentTotals, OtherTaxTotal } from "../types/model";
import { calculateCommercialDocument } from "./calculate";
import type { CalculationInput } from "./calculate";
import { COMMERCIAL_DOCUMENT_TEXTS } from "./texts";
import type { CommercialDocumentTexts } from "./texts";

// How a document's amounts are listed, on a page, in the editor and on paper: every list adds up
// to its total. What is withheld (VAT withholding, stopaj) is never added to the grand total; it
// comes off it.

/** One row of a document's amounts, signed: the rows above a total add up to it. */
type BreakdownRow = {
  readonly kind: "lines" | "discount" | "tax" | "total" | "withheld";
  readonly label: string;
  readonly amount: Kurus;
};

/** What `breakdownRows` reads: a saved document, or a draft with its calculation. */
type BreakdownSource = CalculationInput & {
  readonly totals: DocumentTotals;
  readonly taxes: readonly TaxBreakdownRow[];
};

/** The words of the rows that are no tax. */
type BreakdownLabels = Pick<
  CommercialDocumentTexts["editor"],
  "discountTotal" | "grandTotal" | "lineTotal" | "payable"
>;

/** Whether a tax is taken off what is paid instead of added to it. */
const isWithheld = ({ type }: Pick<TaxBreakdownRow, "type">): boolean =>
  type === "tevkifat" || type === "stopaj";

/**
 * A tax's name as a reader knows it: a tax beside VAT and ÖTV by its GİB code ("Konaklama
 * vergisi", `@handijitcom/tr-codes`), any other by the texts' word for its kind.
 */
const taxName = (
  { type, code }: Pick<TaxBreakdownRow, "type" | "code">,
  texts: CommercialDocumentTexts
): string =>
  (code !== null && (type === "diger" || type === "stopaj")
    ? findCode(TAX_TYPES, code)?.title
    : undefined) ?? texts.print.taxes[type];

/**
 * The taxes of a breakdown beside VAT and its withholding, each name once: what it adds to the
 * document, below zero for a stopaj. `subtotal + vatTotal + Σ amount − withholdingTotal` is the
 * document's `payable`.
 */
const otherTaxesOf = (
  taxes: readonly TaxBreakdownRow[],
  texts: CommercialDocumentTexts = COMMERCIAL_DOCUMENT_TEXTS
): OtherTaxTotal[] => {
  const found = new Map<string, OtherTaxTotal>();
  for (const tax of taxes) {
    if (tax.type === "kdv" || tax.type === "tevkifat" || tax.amount === 0)
      continue;
    const name = taxName(tax, texts);
    const signed = isWithheld(tax) ? -tax.amount : tax.amount;
    found.set(name, {
      name,
      amount: ((found.get(name)?.amount ?? 0) + signed) as Kurus,
    });
  }
  return [...found.values()];
};

/** GİB's "İstisna Olmayan Diğer": a line without VAT that no exemption covers. */
const NO_EXEMPTION = "351";
/** The exemption a tax's row names on paper; 351 is none, and only the e-document needs its code. */
const printedExemption = ({ exemptionCode }: TaxBreakdownRow): string | null =>
  exemptionCode === NO_EXEMPTION ? null : exemptionCode;

/** A tax's row: its name, its rate or share and its exemption, or what a special base holds. */
const taxLabel = (
  tax: TaxBreakdownRow,
  texts: CommercialDocumentTexts
): string => {
  const special = tax.outsideVatBase !== undefined;
  const exemption = printedExemption(tax);
  return [
    special
      ? fillText(texts.print.specialBase, {
          base: formatKurus(tax.base),
          outside: formatKurus(tax.outsideVatBase as Kurus),
          code: tax.exemptionCode as string,
        })
      : taxName(tax, texts),
    ...(tax.rate === null ? [] : [formatPct(tax.rate)]),
    ...(tax.numerator === null
      ? []
      : [`(${String(tax.numerator)}/${String(tax.denominator)})`]),
    ...(exemption === null || special
      ? []
      : [`(${texts.print.labels.exemption} ${exemption})`]),
  ].join(" ");
};

/**
 * What the lines come to without VAT before any discount. Where prices include VAT the document's
 * own `lineTotal` has the VAT in it, which the VAT's row would add once more.
 */
const linesTotalOf = (source: BreakdownSource): Kurus => {
  const { totals } = source;
  if (source.pricesIncludeVat !== true) return totals.lineTotal;
  if (totals.discountTotal === 0) return totals.subtotal;
  const whole = calculateCommercialDocument({
    ...source,
    documentDiscount: null,
    lines: source.lines.map((line) => ({
      ...line,
      discountRates: [],
      discountAmount: 0 as Kurus,
    })),
  }).totals.subtotal;
  return Math.max(whole, totals.subtotal) as Kurus;
};

/**
 * A document's amounts as every list of them has them: the lines without VAT, the discount, each
 * tax, the grand total, and what is withheld from it down to the amount to pay.
 */
const breakdownRows = (
  source: BreakdownSource,
  texts: CommercialDocumentTexts = COMMERCIAL_DOCUMENT_TEXTS,
  labels: BreakdownLabels = texts.print.labels
): BreakdownRow[] => {
  const { taxes, totals } = source;
  const lines = linesTotalOf(source);
  const discount = totals.subtotal - lines;
  const withheld = taxes.filter(isWithheld);
  const row = (
    kind: BreakdownRow["kind"],
    label: string,
    amount: number
  ): BreakdownRow => ({ kind, label, amount: amount as Kurus });
  return [
    row("lines", labels.lineTotal, lines),
    ...(discount === 0
      ? []
      : [row("discount", labels.discountTotal, discount)]),
    ...taxes
      .filter((tax) => !isWithheld(tax))
      .map((tax) => row("tax", taxLabel(tax, texts), tax.amount)),
    row("total", labels.grandTotal, totals.grandTotal),
    ...withheld.map((tax) =>
      row("withheld", taxLabel(tax, texts), -tax.amount)
    ),
    ...(withheld.length === 0
      ? []
      : [row("total", labels.payable, totals.payable)]),
  ];
};

export { breakdownRows, isWithheld, otherTaxesOf, printedExemption, taxName };
export type { BreakdownLabels, BreakdownRow, BreakdownSource };
