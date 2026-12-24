import type { Kurus, Pct2 } from "@handijitcom/decimal";
import { vatRateOn } from "@handijitcom/domain-tax";

import type { LineInput, VatCorrection } from "../types/model";
import { calculateCommercialDocument } from "./calculate";
import { isLive } from "./vat-corrections";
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

/** Which of a document's lines a choice is for. */
type LineChoice = (line: LineInput, index: number) => boolean;
const everyLine: LineChoice = () => true;

/** Changes some lines; a rate's correction is of the lines it was made on, so it goes. */
const changed = <Draft extends CalculationInput>(
  draft: Draft,
  isChanged: LineChoice,
  change: (line: LineInput) => LineInput
): Draft => {
  const touched = new Set<number>();
  const lines = draft.lines.map((line, index) => {
    if (!isOrdinary(line) || !isChanged(line, index)) return line;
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

/** The document as its lines come to, without what the supplier wrote. */
const plainOf = (draft: CalculationInput) =>
  calculateCommercialDocument({ ...draft, vatCorrections: [] }).result;

/** The corrections that still stand: none of a rate whose lines changed since. */
const liveVatCorrections = (
  draft: CalculationInput
): readonly VatCorrection[] => {
  const corrections = draft.vatCorrections ?? [];
  if (corrections.length === 0) return corrections;
  const { lines } = plainOf(draft);
  return corrections.filter((correction) => isLive(lines, correction));
};

/**
 * Every line of one rate at another, or those chosen among them: the supplier's invoice says so.
 * No card changes.
 */
const withVatRate = <Draft extends CalculationInput>(
  draft: Draft,
  from: Pct2,
  to: Pct2,
  isChosen: LineChoice = everyLine
): Draft =>
  changed(
    draft,
    (line, index) => rateOf(line) === from && isChosen(line, index),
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
  const row = plainOf(draft).taxes.find(
    (tax) =>
      tax.type === "kdv" &&
      tax.rate === rate &&
      tax.outsideVatBase === undefined
  );
  const difference = amount - (row?.amount ?? amount);
  return {
    ...draft,
    vatCorrections:
      row === undefined || difference === 0
        ? others
        : [
            ...others,
            { rate, difference: difference as Kurus, base: row.base },
          ],
  };
};

/**
 * What the supplier's VAT of a rate comes to when some of its lines are at another rate on their
 * invoice: the draft with both, and the VAT the lines come to then. What is left of the
 * difference is kept as the supplier's.
 */
const withSupplierVat = <Draft extends CalculationInput>(
  draft: Draft,
  rate: Pct2,
  amount: Kurus,
  other?: { readonly rate: Pct2; readonly isChosen: LineChoice }
): { readonly draft: Draft; readonly calculated: Kurus } => {
  const isOf = (line: LineInput): boolean =>
    isOrdinary(line) && rateOf(line) === rate;
  const next =
    other === undefined
      ? draft
      : withVatRate(draft, rate, other.rate, other.isChosen);
  const { lines, taxes } = plainOf(next);
  const calculated = draft.lines.reduce(
    (all, line, index) =>
      isOf(line) ? all + (lines[index] as { vat: number }).vat : all,
    0
  ) as Kurus;
  const kept = other === undefined || next.lines.some(isOf) ? rate : other.rate;
  const row = taxes.find(
    (tax) =>
      tax.type === "kdv" &&
      tax.rate === kept &&
      tax.outsideVatBase === undefined
  );
  return {
    calculated,
    draft: withVatAmount(
      next,
      kept,
      ((row?.amount ?? 0) + amount - calculated) as Kurus
    ),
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
 * The lines without VAT, for one reason (GİB's code), all or those chosen; or with it again: a
 * chosen line at 0 % goes back to its card's rate (`rateOf`), one without a card to
 * `cardlessRate`.
 */
const withExemption = <Draft extends CalculationInput>(
  draft: Draft,
  code: string | null,
  {
    cardlessRate,
    isCarded = hasCard,
    isChosen = everyLine,
    rateOf: cardRate = () => null,
  }: VatEndOptions & {
    readonly cardlessRate: Pct2;
    readonly isChosen?: LineChoice;
  }
): Draft =>
  code === null
    ? changed(
        draft,
        (line, index) => rateOf(line) === 0 && isChosen(line, index),
        (line) => ({
          ...line,
          exemptionCode: null,
          vatRate: isCarded(line)
            ? (cardRate(line) ?? (0 as Pct2))
            : cardlessRate,
        })
      )
    : changed(draft, isChosen, (line) => ({
        ...atRate(line, 0 as Pct2),
        exemptionCode: code,
      }));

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

/** The part of the VAT the buyer pays (GİB's code), on the lines that have VAT or those chosen. */
const withWithholding = <Draft extends CalculationInput>(
  draft: Draft,
  code: string | null,
  isChosen: LineChoice = everyLine
): Draft =>
  changed(
    draft,
    (line, index) => rateOf(line) > 0 && isChosen(line, index),
    (line) => ({ ...line, withholding: code === null ? null : { code } })
  );

export {
  cardlessVat,
  hasCard,
  isOrdinary,
  liveVatCorrections,
  vatChoiceOf,
  vatRatesOn,
  withCardlessRate,
  withExemption,
  withSupplierVat,
  withVatAmount,
  withVatRate,
  withWithholding,
};
export type { LineChoice, VatChoice, VatEndOptions };
