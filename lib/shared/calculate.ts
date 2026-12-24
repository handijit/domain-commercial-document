import { BASE_CURRENCY, BASE_RATE, mulDiv } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import { calculateDocument, isDay } from "@handijitcom/domain-tax";
import type {
  DocumentLineInput,
  DocumentLineResult,
  DocumentResult,
  TaxIssue,
  VatRounding,
} from "@handijitcom/domain-tax";
import { findCode, UNIT_CODES } from "@handijitcom/tr-codes";

import type {
  BaseTotals,
  DocumentIssue,
  DocumentIssueCode,
  DocumentDiscount,
  DocumentLine,
  DocumentTotals,
  DocumentTypeDefinition,
  LineInput,
  PartyInput,
  QuoteOptionInput,
  VatCorrection,
} from "../types/model";
import { COMMERCIAL_DOCUMENT_TEXTS } from "./texts";
import type { CommercialDocumentTexts } from "./texts";
import { correctVat } from "./vat-corrections";

/** What the calculation reads of a document: its header's money fields and its lines. */
type CalculationInput = {
  readonly date: string;
  readonly currency?: string;
  readonly rate?: Rate6 | null;
  readonly pricesIncludeVat?: boolean;
  readonly vatRounding?: VatRounding;
  readonly documentDiscount?: DocumentDiscount | null;
  readonly vatCorrections?: readonly VatCorrection[];
  readonly lines: readonly LineInput[];
  /** A quote's options: each is priced with the lines every option shares. */
  readonly options?: readonly QuoteOptionInput[] | null;
  /** The option the totals are of; null or unknown for the first. */
  readonly selectedOption?: string | null;
};

/** An option's totals: the shared lines' and its own, as one document. */
type OptionCalculation = {
  readonly key: string;
  readonly totals: DocumentTotals;
  readonly baseTotals: BaseTotals | null;
};

/** A document calculated: domain-tax's result and the document's totals. */
type DocumentCalculation = {
  /** `@handijitcom/domain-tax`'s `belge_hesapla` result, line by line. */
  readonly result: DocumentResult;
  readonly totals: DocumentTotals;
  /** The lira totals; null for a foreign-currency document without its rate. */
  readonly baseTotals: BaseTotals | null;
  /** Each option's totals, in the options' order; empty for a document without options. */
  readonly options: readonly OptionCalculation[];
};

/** A line as domain-tax's calculation takes it; what is left out is zero or none. */
const toTaxLine = (line: LineInput): DocumentLineInput => ({
  quantity: line.quantity,
  unitPrice: line.unitPrice ?? (0 as DocumentLineInput["unitPrice"]),
  discountRates: line.discountRates ?? [],
  discountAmount: line.discountAmount ?? (0 as Kurus),
  vatRate: line.vatRate ?? (0 as DocumentLineInput["vatRate"]),
  exemptionCode: line.exemptionCode ?? null,
  specialVatBase: line.specialVatBase ?? null,
  otv: line.otv ?? null,
  withholding: line.withholding ?? null,
  stopajRate: line.stopajRate ?? null,
  ...(line.stopajCode === null || line.stopajCode === undefined
    ? {}
    : { stopajCode: line.stopajCode }),
  otherTaxes: line.otherTaxes ?? [],
});

/** One calculation of domain-tax over some of a document's lines. */
const calculatePart = (
  input: CalculationInput,
  lines: readonly LineInput[]
): Omit<DocumentCalculation, "options"> => {
  const currency = input.currency ?? BASE_CURRENCY;
  const foreign = currency !== BASE_CURRENCY;
  const calculated = calculateDocument({
    date: input.date,
    currency,
    rate: foreign ? (input.rate ?? null) : null,
    pricesIncludeVat: input.pricesIncludeVat === true,
    vatRounding: input.vatRounding ?? "line",
    documentDiscount: input.documentDiscount ?? null,
    lines: lines.map(toTaxLine),
  });
  const result = correctVat(calculated, input.vatCorrections ?? []);
  const totals: DocumentTotals = {
    lineTotal: result.lineTotal,
    discountTotal: result.discountTotal,
    documentDiscount: result.documentDiscount,
    subtotal: result.base,
    otvTotal: result.otvTotal,
    otherTaxTotal: result.otherTaxTotal,
    vatTotal: result.vatTotal,
    withholdingTotal: result.withholdingTotal,
    stopajTotal: result.stopajTotal,
    grandTotal: result.grandTotal,
    payable: result.payable,
  };
  const inBase = result.inBase;
  const baseTotals: BaseTotals | null = !foreign
    ? {
        subtotal: totals.subtotal,
        otvTotal: totals.otvTotal,
        otherTaxTotal: totals.otherTaxTotal,
        vatTotal: totals.vatTotal,
        withholdingTotal: totals.withholdingTotal,
        stopajTotal: totals.stopajTotal,
        grandTotal: totals.grandTotal,
        payable: totals.payable,
      }
    : inBase === null
      ? null
      : {
          subtotal: inBase.base,
          otvTotal: inBase.otvTotal,
          otherTaxTotal: inBase.otherTaxTotal,
          vatTotal: inBase.vatTotal,
          withholdingTotal: inBase.withholdingTotal,
          stopajTotal: inBase.stopajTotal,
          grandTotal: inBase.grandTotal,
          payable: inBase.payable,
        };
  return { result, totals, baseTotals };
};

/**
 * The option a quote's totals are of: the given one when the quote has it, else its first;
 * null for a document without options.
 */
const effectiveOption = (
  options: readonly QuoteOptionInput[] | null | undefined,
  selected: string | null | undefined
): string | null => {
  const keys = (options ?? []).map((option) => option.key);
  return keys.find((key) => key === selected) ?? keys[0] ?? null;
};

/** A line outside the price (hariç) or of another option: no amount. */
const emptyLine = (index: number, line: LineInput): DocumentLineResult => {
  const zero = 0 as Kurus;
  return {
    index,
    gross: zero,
    lineDiscount: zero,
    net: zero,
    allocatedDiscount: zero,
    base: zero,
    otv: zero,
    otherTaxes: [],
    otherTax: zero,
    vatBase: zero,
    vatRate: line.vatRate ?? (0 as DocumentLineResult["vatRate"]),
    vat: zero,
    vatAdjustment: zero,
    exemptionCode: null,
    withholdingCode: null,
    withholdingNumerator: null,
    withholdingDenominator: null,
    withholding: zero,
    stopajRate: null,
    stopaj: zero,
    total: zero,
    payable: zero,
  };
};

/**
 * The document calculation of a draft: every amount comes from `@handijitcom/domain-tax`'s one
 * calculation (`belge_hesapla`); the package only names its totals. The date must be a day.
 *
 * A line outside an offer's price (`inclusion: "excluded"`) has no amount. A quote with options
 * is one calculation per option, of the shared lines and the option's own: the document's
 * totals and breakdown are the selected option's (the first when none is), an option's line
 * has its own option's amounts, and `options` gives each option's totals.
 */
const calculateCommercialDocument = (
  input: CalculationInput
): DocumentCalculation => {
  const plain =
    (input.options ?? []).length === 0 &&
    input.lines.every(
      (line) => (line.option ?? null) === null && line.inclusion !== "excluded"
    );
  if (plain) return { ...calculatePart(input, input.lines), options: [] };
  const main = effectiveOption(input.options, input.selectedOption);
  const indicesOf = (key: string | null): number[] =>
    input.lines.flatMap((line, index) =>
      line.inclusion !== "excluded" &&
      ((line.option ?? null) === null || line.option === key)
        ? [index]
        : []
    );
  const lines = input.lines.map((line, index) => emptyLine(index, line));
  const issues: TaxIssue[] = [];
  /** One option's calculation, its lines and issues put back at their places. */
  const part = (key: string | null, own: (index: number) => boolean) => {
    const indices = indicesOf(key);
    const calculated = calculatePart(
      input,
      indices.map((index) => input.lines[index] as LineInput)
    );
    indices.forEach((index, at) => {
      if (own(index))
        lines[index] = {
          ...(calculated.result.lines[at] as DocumentLineResult),
          index,
        };
    });
    for (const issue of calculated.result.issues) {
      const index =
        issue.line === null ? null : (indices[issue.line] as number);
      if (index === null ? key === main : own(index))
        // The part's line is the document's line `index`: its field names that line too.
        issues.push({
          ...issue,
          line: index,
          field:
            index === null
              ? issue.field
              : issue.field.replace(/^lines\[\d+\]/, `lines[${String(index)}]`),
        });
    }
    return calculated;
  };
  const selected = part(main, () => true);
  const options = (input.options ?? []).map((option) => {
    const calculated =
      option.key === main
        ? selected
        : part(
            option.key,
            (index) => input.lines[index]?.option === option.key
          );
    return {
      key: option.key,
      totals: calculated.totals,
      baseTotals: calculated.baseTotals,
    };
  });
  return {
    result: { ...selected.result, lines, issues },
    totals: selected.totals,
    baseTotals: selected.baseTotals,
    options,
  };
};

/** The rate a final document stores: the given one, or 1 for lira. */
const storedRate = (
  currency: string,
  rate: Rate6 | null | undefined
): Rate6 | null => (currency === BASE_CURRENCY ? BASE_RATE : (rate ?? null));

/** What `lineVatBase` reads of a line. */
type VatBaseLine = Pick<
  DocumentLine,
  | "specialVatBase"
  | "allocatedDiscount"
  | "baseAmount"
  | "vatAmount"
  | "vatRate"
>;

/**
 * The amount a saved line's VAT is taken on, without VAT: its base, or for a line with a special
 * base (özel matrah) that base less the line's share of the document discount, which comes off
 * it whole. `baseAmount` less this is what VAT is not taken on (the bullion's value, the
 * purchase price).
 */
const lineVatBase = (line: VatBaseLine, pricesIncludeVat: boolean): Kurus => {
  const special = line.specialVatBase;
  if (special === null) return line.baseAmount;
  // Prices with VAT: the discount comes off the base with its VAT, whose VAT is the line's.
  const vat = pricesIncludeVat
    ? mulDiv(special, line.vatRate, 10_000) - line.vatAmount
    : 0;
  return (special + vat - line.allocatedDiscount) as Kurus;
};

/** What `validateDocument` reads beyond the calculation. */
type ValidationInput = CalculationInput & {
  readonly dueDate?: string | null;
  readonly validUntil?: string | null;
  readonly deliveryDate?: string | null;
  readonly accountId?: string | null;
  readonly party?: PartyInput | null;
};

/**
 * Whether a draft may be final, as Turkish sentences (`dogrula`): the type's needs (a cari
 * account, who it is issued to), the dates, the lines, GİB's unit codes, and domain-tax's
 * issues on a tax document (an invoice, a return). The same check runs inside `finalize`.
 */
const validateDocument = (
  input: ValidationInput,
  type: DocumentTypeDefinition | null,
  {
    texts = COMMERCIAL_DOCUMENT_TEXTS,
    calculation,
  }: { texts?: CommercialDocumentTexts; calculation?: DocumentCalculation } = {}
): DocumentIssue[] => {
  const issues: DocumentIssue[] = [];
  const add = (code: DocumentIssueCode, line: number | null, field: string) => {
    issues.push({ code, line, field, message: texts.issues[code] });
  };
  if (type === null) add("TYPE_UNKNOWN", null, "type");
  if (!isDay(input.date)) {
    add("DATE_INVALID", null, "date");
    return issues;
  }
  if (
    input.dueDate !== null &&
    input.dueDate !== undefined &&
    input.dueDate < input.date
  )
    add("DUE_BEFORE_DATE", null, "dueDate");
  if (
    input.validUntil !== null &&
    input.validUntil !== undefined &&
    input.validUntil < input.date
  )
    add("VALID_UNTIL_BEFORE_DATE", null, "validUntil");
  if (
    input.deliveryDate !== null &&
    input.deliveryDate !== undefined &&
    input.deliveryDate < input.date
  )
    add("DELIVERY_BEFORE_DATE", null, "deliveryDate");
  if (type?.needsAccount === true && !input.accountId)
    add("ACCOUNT_REQUIRED", null, "accountId");
  if (
    (type?.needsAccount === true || type?.role === "dispatch") &&
    (input.party?.name ?? "").trim() === ""
  )
    add("PARTY_REQUIRED", null, "party.name");
  if (input.lines.length === 0) add("LINES_REQUIRED", null, "lines");
  const serials = new Set<string>();
  input.lines.forEach((line, index) => {
    if ((line.description ?? "").trim() === "")
      add("LINE_DESCRIPTION_REQUIRED", index, "description");
    if (line.quantity <= 0) add("LINE_QUANTITY_ZERO", index, "quantity");
    if (
      line.unitCode !== null &&
      line.unitCode !== undefined &&
      findCode(UNIT_CODES, line.unitCode) === null
    )
      add("UNIT_UNKNOWN", index, "unitCode");
    if (
      type !== null &&
      type.stock !== "none" &&
      line.tracksStock === true &&
      (line.item ?? null) === null
    )
      add("STOCK_ITEM_REQUIRED", index, "item");
    if (
      line.deliveryDate !== null &&
      line.deliveryDate !== undefined &&
      line.deliveryDate < input.date
    )
      add("DELIVERY_BEFORE_DATE", index, "deliveryDate");
    const own = line.serialNumbers ?? [];
    // One serial number a unit: a line of 3 pieces has 3 of them, or none written yet.
    if (own.length > 0 && own.length * 10_000 !== line.quantity)
      add("SERIAL_COUNT_MISMATCH", index, "serialNumbers");
    if (
      own.some(
        (serial) =>
          serials.has(serial) || own.indexOf(serial) !== own.lastIndexOf(serial)
      )
    )
      add("SERIAL_DUPLICATE", index, "serialNumbers");
    for (const serial of own) serials.add(serial);
  });
  const taxIssues: readonly TaxIssue[] = (
    calculation ?? calculateCommercialDocument(input)
  ).result.issues;
  const taxDocument = type?.taxDocument === true;
  for (const issue of taxIssues) {
    // A quote, an order, a dispatch or an expense voucher shows its taxes but is no tax
    // document: only what breaks its amounts stops it.
    if (
      !taxDocument &&
      (issue.code.startsWith("EXEMPTION_") ||
        issue.code === "SPECIAL_BASE_CODE_REQUIRED" ||
        issue.code.startsWith("WITHHOLDING_"))
    )
      continue;
    add(issue.code, issue.line, issue.field);
  }
  return issues;
};

export {
  calculateCommercialDocument,
  effectiveOption,
  lineVatBase,
  storedRate,
  validateDocument,
};
export type {
  DocumentCalculation,
  CalculationInput,
  OptionCalculation,
  ValidationInput,
  VatBaseLine,
};
