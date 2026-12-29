import { fillText, formatKurus, formatPct } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";
import type { TaxBreakdownRow } from "@handijitcom/domain-tax";
import { findCode, TAX_TYPES } from "@handijitcom/tr-codes";

import type {
  CarriedDiscount,
  DocumentDiscount,
  DocumentTotals,
  OtherTaxTotal,
} from "../types/model";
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
  /** A saved document's own discount as it was given: its `documentDiscount` is not kept there. */
  readonly documentDiscountInput?: DocumentDiscount | null;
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

/**
 * A tax's row: its name, its rate or share, or what a special base holds. An exemption's code is
 * for the e-document, a paper says "KDV %0".
 */
const taxLabel = (
  tax: TaxBreakdownRow,
  texts: CommercialDocumentTexts
): string => {
  const special = tax.outsideVatBase !== undefined;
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
  ].join(" ");
};

/** The document's own discount, as a draft or as a saved document says it. */
const documentDiscountOf = ({
  documentDiscount,
  documentDiscountInput,
}: BreakdownSource): DocumentDiscount | null =>
  documentDiscountInput ?? documentDiscount ?? null;

/** The document's own discount and the one its lines brought, neither yet off them. */
type DiscountedLines = {
  /** Without VAT, only the lines' own discounts off. */
  readonly ownOnly: number;
  /** And what came from the sources' documents. */
  readonly withCarried: number;
};

/** What the lines come to without VAT before the discounts of whole documents. */
const discountedLinesOf = (source: BreakdownSource): DiscountedLines => {
  const { subtotal } = source.totals;
  const withCarried =
    documentDiscountOf(source) === null
      ? subtotal
      : calculateCommercialDocument({ ...source, documentDiscount: null })
          .totals.subtotal;
  if (carriedDiscountsOf(source).length === 0)
    return { ownOnly: withCarried, withCarried };
  const ownOnly = calculateCommercialDocument({
    ...source,
    documentDiscount: null,
    lines: source.lines.map((line) => ({
      ...line,
      discountAmount: ((line.discountAmount ?? 0) -
        (line.carriedDiscount?.amount ?? 0)) as Kurus,
    })),
  }).totals.subtotal;
  return { ownOnly, withCarried };
};

/** What the lines brought from the discounts of the documents they come from. */
const carriedDiscountsOf = ({
  lines,
}: Pick<BreakdownSource, "lines">): CarriedDiscount[] =>
  lines.flatMap(({ carriedDiscount }) =>
    carriedDiscount === null || carriedDiscount === undefined
      ? []
      : [carriedDiscount]
  );

/** The one value of a list; null for several. */
const onlyOf = <Value>(values: readonly Value[]): Value | null =>
  new Set(values).size === 1 ? (values[0] as Value) : null;

/**
 * The carried discount as a row names it: "İskonto (%10)" as the source did, with whose it is when
 * the document has a discount of its own beside it; no rate where the sources had different ones.
 */
const carriedDiscountLabel = (
  source: BreakdownSource,
  label: string,
  texts: CommercialDocumentTexts
): string => {
  const carried = carriedDiscountsOf(source);
  const rate = onlyOf(carried.map((each) => each.rate));
  const from = onlyOf(carried.map((each) => each.from));
  const names: Readonly<Partial<Record<string, string>>> =
    texts.print.carriedDiscount;
  const name =
    documentDiscountOf(source) === null
      ? label
      : (names[from ?? "other"] ?? texts.print.carriedDiscount.other);
  return rate === null ? name : `${name} (${formatPct(rate)})`;
};

/** The document's own discount as a row names it: "İskonto", or "İskonto (%10)" when it is a rate. */
const documentDiscountLabel = (
  source: BreakdownSource,
  label: string
): string => {
  const discount = documentDiscountOf(source);
  return discount !== null && "rate" in discount
    ? `${label} (${formatPct(discount.rate)})`
    : label;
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
 * A document's amounts as every list of them has them: the lines without VAT, the lines' own
 * discounts, the one that came with them from an earlier document's whole, the discount of the whole document (with its rate when it was given as one), each tax, the grand total, and what is withheld from it down to the amount to pay.
 */
const breakdownRows = (
  source: BreakdownSource,
  texts: CommercialDocumentTexts = COMMERCIAL_DOCUMENT_TEXTS,
  labels: BreakdownLabels = texts.print.labels
): BreakdownRow[] => {
  const { taxes, totals } = source;
  const lines = linesTotalOf(source);
  const { ownOnly, withCarried } = discountedLinesOf(source);
  const ofLines = ownOnly - lines;
  const ofSources = withCarried - ownOnly;
  const ofDocument = totals.subtotal - withCarried;
  const withheld = taxes.filter(isWithheld);
  const row = (
    kind: BreakdownRow["kind"],
    label: string,
    amount: number
  ): BreakdownRow => ({ kind, label, amount: amount as Kurus });
  return [
    row(
      "lines",
      source.pricesIncludeVat === true && totals.vatTotal !== 0
        ? fillText(texts.print.linesWithoutVat, { label: labels.lineTotal })
        : labels.lineTotal,
      lines
    ),
    ...(ofLines === 0
      ? []
      : [
          row(
            "discount",
            // Two rows of one name would not say which is which.
            ofDocument === 0 && ofSources === 0
              ? labels.discountTotal
              : texts.print.lineDiscounts,
            ofLines
          ),
        ]),
    ...(ofSources === 0
      ? []
      : [
          row(
            "discount",
            carriedDiscountLabel(source, labels.discountTotal, texts),
            ofSources
          ),
        ]),
    ...(ofDocument === 0
      ? []
      : [
          row(
            "discount",
            documentDiscountLabel(source, labels.discountTotal),
            ofDocument
          ),
        ]),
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

export { breakdownRows, isWithheld, otherTaxesOf, taxName };
export type { BreakdownLabels, BreakdownRow, BreakdownSource };
