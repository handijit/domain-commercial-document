import {
  BASE_CURRENCY,
  mulDiv,
  percentOf,
  sum,
  toBase,
} from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import type {
  DocumentLineResult,
  DocumentResult,
  TaxBreakdownRow,
} from "@handijitcom/domain-tax";

import type { DocumentTypeDefinition, VatCorrection } from "../types/model";

/**
 * Whether a document of the type is one a supplier wrote, whose VAT may be a few kuruş off the
 * one worked out: any purchase but a return, which is the program's own invoice.
 */
const takesSupplierVat = ({
  direction,
  role,
}: Pick<DocumentTypeDefinition, "direction" | "role">): boolean =>
  direction === "purchase" && role !== "return";

/** Whether a line is in the rate's ordinary row: a special base's row is never corrected. */
const isOfRate = (line: DocumentLineResult, rate: number): boolean =>
  line.vatRate === rate && line.outsideVatBase === undefined;

/** A line with `step` more VAT; prices with VAT in them stay, so its base gives the kuruş. */
const moved = (
  line: DocumentLineResult,
  step: number,
  pricesIncludeVat: boolean
): DocumentLineResult => {
  const vat = line.vat + step;
  const fromBase = pricesIncludeVat ? step : 0;
  const base = line.base - fromBase;
  const withholding =
    line.withholdingNumerator === null
      ? 0
      : mulDiv(
          vat,
          line.withholdingNumerator,
          line.withholdingDenominator as number
        );
  const stopaj =
    line.stopajRate === null ? 0 : percentOf(base as Kurus, line.stopajRate);
  const total = base + line.otv + line.otherTax + vat;
  return {
    ...line,
    base: base as Kurus,
    vatBase: (line.vatBase - fromBase) as Kurus,
    vat: vat as Kurus,
    vatAdjustment: (line.vatAdjustment + step) as Kurus,
    withholding: withholding as Kurus,
    stopaj: stopaj as Kurus,
    total: total as Kurus,
    payable: (total - withholding - stopaj) as Kurus,
  };
};

/**
 * The lines with a rate's difference on them, the largest VAT first; no VAT and no base goes
 * below zero.
 */
const spreadOver = (
  lines: readonly DocumentLineResult[],
  { difference, rate }: VatCorrection,
  pricesIncludeVat: boolean
): DocumentLineResult[] => {
  const next = [...lines];
  let left: number = difference;
  const order = lines
    .filter((line) => isOfRate(line, rate) && line.vat > 0)
    .sort((a, b) => b.vat - a.vat || a.index - b.index);
  for (const line of order) {
    const step =
      left < 0
        ? Math.max(left, -line.vat)
        : pricesIncludeVat
          ? Math.min(left, line.base)
          : left;
    if (step === 0) continue;
    next[lines.indexOf(line)] = moved(line, step, pricesIncludeVat);
    left -= step;
  }
  return next;
};

/** Whether the rate's lines still come to what they did when the correction was written. */
const isLive = (
  lines: readonly DocumentLineResult[],
  { base, rate }: VatCorrection
): boolean =>
  rate > 0 &&
  sum(
    lines.filter((line) => isOfRate(line, rate)).map(({ vatBase }) => vatBase)
  ) === base;

/** The breakdown's rows with the corrected lines' amounts in them. */
const taxesOf = (
  taxes: readonly TaxBreakdownRow[],
  lines: readonly DocumentLineResult[]
): TaxBreakdownRow[] =>
  taxes.map((tax) => {
    const total = (
      of: readonly DocumentLineResult[],
      pick: (line: DocumentLineResult) => number
    ): Kurus => sum(of.map(pick)) as Kurus;
    if (
      tax.type === "kdv" &&
      tax.outsideVatBase === undefined &&
      tax.rate !== null &&
      tax.rate > 0
    ) {
      const own = lines.filter((line) => isOfRate(line, tax.rate as number));
      return {
        ...tax,
        base: total(own, ({ vatBase }) => vatBase),
        amount: total(own, ({ vat }) => vat),
        adjustment: total(own, ({ vatAdjustment }) => vatAdjustment),
      };
    }
    if (tax.type === "tevkifat") {
      const own = lines.filter(
        (line) =>
          line.withholdingCode === tax.code &&
          line.withholdingNumerator === tax.numerator &&
          line.withholdingDenominator === tax.denominator
      );
      return {
        ...tax,
        base: total(own, ({ vat }) => vat),
        amount: total(own, ({ withholding }) => withholding),
      };
    }
    return tax;
  });

/**
 * A calculated document with the supplier's own VAT: each rate's difference goes to the lines of
 * the rate, so that the lines, the breakdown, the totals and the lira totals still add up, and
 * what is posted and what the goods cost follow from them. Prices without VAT: the bases stay and
 * the total moves. A correction of lines that changed since is left out. Prices with VAT: the total stays, as the supplier wrote it, and the bases move.
 */
const correctVat = (
  result: DocumentResult,
  corrections: readonly VatCorrection[]
): DocumentResult => {
  const { currency, inBase, minorDigits, pricesIncludeVat } = result;
  let lines: readonly DocumentLineResult[] = result.lines;
  for (const correction of corrections.filter((each) =>
    isLive(result.lines, each)
  ))
    lines = spreadOver(lines, correction, pricesIncludeVat);
  if (lines.every((line, index) => line === result.lines[index])) return result;
  const total = (pick: (line: DocumentLineResult) => number): Kurus =>
    sum(lines.map(pick)) as Kurus;
  const parts = {
    base: total((line) => line.base),
    otvTotal: result.otvTotal,
    otherTaxTotal: result.otherTaxTotal,
    vatTotal: total((line) => line.vat),
    withholdingTotal: total((line) => line.withholding),
    stopajTotal: total((line) => line.stopaj),
  };
  const ends = ({
    base,
    otherTaxTotal,
    otvTotal,
    stopajTotal,
    vatTotal,
    withholdingTotal,
  }: typeof parts) => {
    const grandTotal = base + otvTotal + otherTaxTotal + vatTotal;
    return {
      grandTotal: grandTotal as Kurus,
      payable: (grandTotal - withholdingTotal - stopajTotal) as Kurus,
    };
  };
  const lira = (amount: Kurus): Kurus =>
    currency === BASE_CURRENCY || inBase === null
      ? amount
      : toBase(amount, inBase.rate, { minorDigits });
  const inLira = {
    base: lira(parts.base),
    otvTotal: lira(parts.otvTotal),
    otherTaxTotal: lira(parts.otherTaxTotal),
    vatTotal: lira(parts.vatTotal),
    withholdingTotal: lira(parts.withholdingTotal),
    stopajTotal: lira(parts.stopajTotal),
  };
  return {
    ...result,
    ...parts,
    ...ends(parts),
    lines,
    taxes: taxesOf(result.taxes, lines),
    inBase:
      inBase === null
        ? null
        : { rate: inBase.rate, ...inLira, ...ends(inLira) },
  };
};

export { correctVat, isLive, takesSupplierVat };
