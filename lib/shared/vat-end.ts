import type { Kurus, Pct2 } from "@handijitcom/decimal";
import { vatRateOn } from "@handijitcom/domain-tax";

import type { LineInput } from "../types/model";
import { calculateCommercialDocument } from "./calculate";
import type { CalculationInput } from "./calculate";

// The VAT chosen at the end of a document, for its lines together: no line asks for its own. Each
// line keeps its rate, its exemption and its withholding, so the calculation, the paper and the
// e-document read them where they always did.

/** What the program knows of its lines. */
type VatEndOptions = {
  /** Whether a line is of a card, whose VAT rate the card has; default one with an `item`. */
  readonly isCarded?: (line: LineInput) => boolean;
  /** A card's own rate, for a line whose exemption is taken back; default the last it had. */
  readonly rateOf?: (line: LineInput) => Pct2 | null;
};

/** What the lines say alike: `value` is null for none, and when they differ (`isMixed`). */
type VatChoice<Value> = {
  readonly value: Value | null;
  readonly isMixed: boolean;
};

const hasCard = (line: LineInput): boolean => (line.item ?? null) !== null;
const rateOf = (line: LineInput): Pct2 => line.vatRate ?? (0 as Pct2);
/** A line whose VAT is on a base of its own (özel matrah) keeps its rate and its code. */
const isOrdinary = (line: LineInput): boolean =>
  (line.specialVatBase ?? null) === null;

const vatChoiceOf = <Value>(
  lines: readonly LineInput[],
  read: (line: LineInput) => Value | null | undefined
): VatChoice<Value> => {
  const [first = null, ...rest] = lines.map((line) => read(line) ?? null);
  return rest.every((value) => value === first)
    ? { value: first, isMixed: false }
    : { value: null, isMixed: true };
};

/** The VAT rates of a day, the general one first, and none. */
const vatRatesOn = (date: string): readonly Pct2[] => [
  ...(["general", "reduced_list_2", "reduced_list_1"] as const).flatMap(
    (tier) => vatRateOn(tier, date) ?? []
  ),
  0 as Pct2,
];

/** A line at a rate: what its old rate alone allowed goes with it. */
const atRate = (line: LineInput, rate: Pct2): LineInput => ({
  ...line,
  vatRate: rate,
  ...(rate === 0 ? { withholding: null } : { exemptionCode: null }),
});

/** Changes some lines; a rate's correction is of the lines it was made on, so it goes. */
const changed = <Draft extends CalculationInput>(
  draft: Draft,
  isChanged: (line: LineInput) => boolean,
  change: (line: LineInput) => LineInput
): Draft => {
  const touched = new Set<number>();
  const lines = draft.lines.map((line) => {
    if (!isOrdinary(line) || !isChanged(line)) return line;
    const next = change(line);
    if (rateOf(next) !== rateOf(line))
      touched.add(rateOf(line)).add(rateOf(next));
    return next;
  });
  const corrections = draft.vatCorrections ?? [];
  return {
    ...draft,
    lines,
    ...(corrections.some(({ rate }) => touched.has(rate))
      ? { vatCorrections: corrections.filter(({ rate }) => !touched.has(rate)) }
      : {}),
  };
};

/** Every line of one rate at another: the supplier's invoice says so. No card changes. */
const withVatRate = <Draft extends CalculationInput>(
  draft: Draft,
  from: Pct2,
  to: Pct2
): Draft =>
  changed(
    draft,
    (line) => rateOf(line) === from,
    (line) => atRate(line, to)
  );

/** A rate's VAT as the supplier's invoice has it: the difference from the lines' is kept. */
const withVatAmount = <Draft extends CalculationInput>(
  draft: Draft,
  rate: Pct2,
  amount: Kurus
): Draft => {
  const others = (draft.vatCorrections ?? []).filter(
    (each) => each.rate !== rate
  );
  const row = calculateCommercialDocument({
    ...draft,
    vatCorrections: [],
  }).result.taxes.find(
    (tax) =>
      tax.type === "kdv" &&
      tax.rate === rate &&
      tax.outsideVatBase === undefined
  );
  const difference = amount - (row?.amount ?? amount);
  return {
    ...draft,
    vatCorrections:
      difference === 0
        ? others
        : [...others, { rate, difference: difference as Kurus }],
  };
};

/** The one rate of the lines that have no card. */
const withCardlessRate = <Draft extends CalculationInput>(
  draft: Draft,
  rate: Pct2,
  { isCarded = hasCard }: VatEndOptions = {}
): Draft =>
  changed(
    draft,
    (line) => !isCarded(line),
    (line) => atRate(line, rate)
  );

/**
 * The document without VAT, for one reason (GİB's code); or with it again: a line that had none
 * for the reason goes back to its card's rate (`rateOf`), one without a card to `cardlessRate`.
 */
const withExemption = <Draft extends CalculationInput>(
  draft: Draft,
  code: string | null,
  {
    cardlessRate,
    isCarded = hasCard,
    rateOf: cardRate = () => null,
  }: VatEndOptions & { readonly cardlessRate: Pct2 }
): Draft =>
  code === null
    ? changed(
        draft,
        (line) => rateOf(line) === 0,
        (line) => ({
          ...line,
          exemptionCode: null,
          vatRate: isCarded(line)
            ? (cardRate(line) ?? (0 as Pct2))
            : cardlessRate,
        })
      )
    : changed(
        draft,
        () => true,
        (line) => ({ ...atRate(line, 0 as Pct2), exemptionCode: code })
      );

/** The reason (GİB's code) of the lines that have no VAT, beside others that have. */
const withZeroReason = <Draft extends CalculationInput>(
  draft: Draft,
  code: string | null
): Draft =>
  changed(
    draft,
    (line) => rateOf(line) === 0,
    (line) => ({ ...line, exemptionCode: code })
  );

/** The VAT of a line added without a card: as the others without one, else the program's rate. */
const cardlessVat = (
  lines: readonly LineInput[],
  defaultRate: Pct2,
  { isCarded = hasCard }: VatEndOptions = {}
): Pick<LineInput, "exemptionCode" | "vatRate" | "withholding"> => {
  const own = lines.filter((line) => !isCarded(line) && isOrdinary(line));
  const rate = vatChoiceOf(own, rateOf).value ?? defaultRate;
  const code = vatChoiceOf(own, (line) => line.exemptionCode).value;
  const withheld = vatChoiceOf(own, (line) => line.withholding?.code).value;
  return {
    vatRate: rate,
    exemptionCode: rate === 0 ? code : null,
    withholding: rate === 0 || withheld === null ? null : { code: withheld },
  };
};

/** The part of the VAT the buyer pays (GİB's code), on every line that has VAT. */
const withWithholding = <Draft extends CalculationInput>(
  draft: Draft,
  code: string | null
): Draft =>
  changed(
    draft,
    (line) => rateOf(line) > 0,
    (line) => ({ ...line, withholding: code === null ? null : { code } })
  );

export {
  cardlessVat,
  hasCard,
  isOrdinary,
  vatChoiceOf,
  vatRatesOn,
  withCardlessRate,
  withExemption,
  withVatAmount,
  withVatRate,
  withWithholding,
  withZeroReason,
};
export type { VatChoice, VatEndOptions };
