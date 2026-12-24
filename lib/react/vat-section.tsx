import { fillText, formatMoney, formatPct } from "@handijitcom/app-kit";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2 } from "@handijitcom/decimal";
import {
  calculateCommercialDocument,
  hasCard,
  vatChoiceOf,
  vatRatesOn,
  withCardlessRate,
  withExemption,
  withVatAmount,
  withVatRate,
  withWithholding,
  withZeroReason,
} from "@handijitcom/domain-commercial-document";
import type {
  CalculationInput,
  DocumentCalculation,
  LineInput,
  VatChoice,
  VatEndOptions,
} from "@handijitcom/domain-commercial-document";
import type { TaxBreakdownRow } from "@handijitcom/domain-tax";
import {
  isInForce,
  minorUnitOf,
  TAX_EXEMPTION_REASONS,
  WITHHOLDINGS,
} from "@handijitcom/tr-codes";
import {
  Combobox,
  DataTable,
  Field,
  FormGrid,
  FormGridItem,
  Select,
} from "@handijitcom/ui";
import type { ComboboxOption } from "@handijitcom/ui";
import { moneyCell, selectCell } from "@handijitcom/ui/table-cells";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { useCommercialDocumentTexts } from "./texts-context";

/** Props of `VatSection`. */
type VatSectionProps<Draft extends CalculationInput> = VatEndOptions & {
  /** The document: its money fields and its lines, each with the VAT it is kept with. */
  readonly value: Draft;
  /** The document with the choice on its lines and in its `vatCorrections`. */
  readonly onChange: (next: Draft) => void;
  /** The program's VAT rate for lines without a card. */
  readonly defaultVatRate: Pct2;
  /** The calculation the page has already; default worked out here. */
  readonly calculation?: DocumentCalculation;
  /** A supplier's own paper (`takesSupplierVat`): a rate and its VAT may be put as it has them. */
  readonly isSupplier?: boolean;
  /**
   * Asks for the exemption and the withholding too (an invoice); default true. They show on any
   * document whose lines have one already.
   */
  readonly hasReasons?: boolean;
  readonly isReadOnly?: boolean;
};

/** GİB's reasons for a line without VAT; the other lists of the table are of other taxes. */
const EXEMPTIONS: readonly ComboboxOption[] = TAX_EXEMPTION_REASONS.filter(
  ({ code, group }) => group === "partial" || group === "full" || code === "351"
).map(({ code, name }) => ({ value: code, label: `${code} · ${name}` }));

const rateOfLine = (line: LineInput): Pct2 => line.vatRate ?? (0 as Pct2);
const isSpecial = (tax: TaxBreakdownRow): boolean =>
  tax.outsideVatBase !== undefined;

/**
 * The VAT at the end of a document: what each rate comes to, one rate for the lines without a
 * card, the exemption and the withholding for the lines together, and on a supplier's paper the
 * rate and the amount as it has them. No line asks for its VAT; each keeps it, so the calculation,
 * the paper and the e-document stay as they are. Any screen with lines of its own can use it.
 */
const VatSection = <Draft extends CalculationInput>({
  value,
  onChange,
  defaultVatRate,
  calculation: given,
  isCarded = hasCard,
  rateOf,
  isSupplier = false,
  hasReasons = true,
  isReadOnly = false,
}: VatSectionProps<Draft>): ReactElement => {
  const t = useCommercialDocumentTexts().vat;
  const calculation = useMemo(
    () => given ?? calculateCommercialDocument(value),
    [given, value]
  );
  const { currency = BASE_CURRENCY, date } = value;
  const lines = value.lines.filter(
    (line) => (line.specialVatBase ?? null) === null
  );
  // The rate each line had when the document was made exempt, for when it no longer is.
  const [known, setKnown] = useState<ReadonlyMap<string, Pct2>>(new Map());
  const keyOf = (line: LineInput): string =>
    isCarded(line) ? JSON.stringify(line.item) : "";
  const cardless = lines.filter((line) => !isCarded(line));

  const rates = calculation.result.taxes.filter(({ type }) => type === "kdv");
  const rateOptions = [
    ...new Set([...vatRatesOn(date), ...lines.map(rateOfLine)]),
  ]
    .sort((a, b) => b - a)
    .map((rate) => ({ value: String(rate), label: formatPct(rate) }));
  const zero = lines.filter((line) => rateOfLine(line) === 0);
  const exemption = vatChoiceOf(lines, (line) => line.exemptionCode);
  const zeroReason = vatChoiceOf(zero, (line) => line.exemptionCode);
  const taxed = lines.filter((line) => rateOfLine(line) > 0);
  const withholding = vatChoiceOf(taxed, (line) => line.withholding?.code);
  const isAsked =
    hasReasons ||
    lines.some(
      (line) =>
        (line.exemptionCode ?? null) !== null ||
        (line.withholding ?? null) !== null
    );
  const cardlessRate = vatChoiceOf(cardless, rateOfLine);

  const chooseExemption = (code: string | null): void => {
    if (code !== null)
      setKnown(
        new Map([
          ...known,
          ...taxed.map((line) => [keyOf(line), rateOfLine(line)] as const),
        ])
      );
    onChange(
      withExemption(value, code, {
        isCarded,
        cardlessRate: known.get("") ?? defaultVatRate,
        rateOf: (line) => rateOf?.(line) ?? known.get(keyOf(line)) ?? null,
      })
    );
  };

  const reason = (
    label: string,
    choice: VatChoice<string>,
    options: readonly ComboboxOption[],
    choose: (code: string | null) => void
  ): ReactElement => (
    <FormGridItem key={label} span={6}>
      <div data-vat-choice="">
        <Field label={label}>
          {(field) => (
            <Combobox
              {...field}
              label={label}
              options={[...options]}
              value={choice.value}
              isClearable
              isDisabled={isReadOnly}
              onChange={choose}
              labels={{
                placeholder: choice.isMixed ? t.mixed : t.none,
                searchPlaceholder: t.search,
                emptyMessage: t.notFound,
                clearLabel: t.clear,
              }}
            />
          )}
        </Field>
      </div>
    </FormGridItem>
  );
  const canCorrect = isSupplier && !isReadOnly;

  return (
    <section className="hd-commercialdocument-vat" aria-label={t.title}>
      <DataTable<TaxBreakdownRow>
        label={t.title}
        rows={rates}
        getRowKey={(tax) =>
          `${String(tax.rate)}|${tax.exemptionCode ?? ""}|${String(isSpecial(tax))}`
        }
        emptyMessage={t.noLines}
        columns={[
          {
            key: "rate",
            label: t.rate,
            isAlwaysVisible: true,
            render: (tax) => {
              const rate = formatPct(tax.rate as Pct2);
              return isSpecial(tax) ? fillText(t.specialRate, { rate }) : rate;
            },
            ...(canCorrect
              ? {
                  edit: selectCell<TaxBreakdownRow, string>({
                    options: rateOptions,
                    canEdit: (tax) => !isSpecial(tax),
                    value: (tax) => String(tax.rate),
                    onSave: (tax, rate) => {
                      onChange(
                        withVatRate(
                          value,
                          tax.rate as Pct2,
                          Number(rate) as Pct2
                        )
                      );
                      return null;
                    },
                  }),
                }
              : { readOnly: "page" }),
          },
          {
            key: "base",
            label: t.base,
            isMoney: true,
            readOnly: "computed",
            render: (tax) => formatMoney(tax.base, currency),
          },
          {
            key: "amount",
            label: t.amount,
            isMoney: true,
            isAlwaysVisible: true,
            render: (tax) => {
              const difference = isSpecial(tax)
                ? undefined
                : value.vatCorrections?.find(({ rate }) => rate === tax.rate);
              return (
                <>
                  {formatMoney(tax.amount, currency)}
                  {difference === undefined ? null : (
                    <span className="hd-commercialdocument-vat__note">
                      {fillText(t.calculated, {
                        amount: formatMoney(
                          (tax.amount - difference.difference) as Kurus,
                          currency
                        ),
                      })}
                    </span>
                  )}
                </>
              );
            },
            ...(canCorrect
              ? {
                  edit: moneyCell<TaxBreakdownRow>({
                    minorDigits: minorUnitOf(currency),
                    min: 0,
                    canEdit: (tax) => !isSpecial(tax) && (tax.rate as Pct2) > 0,
                    value: ({ amount }) => amount,
                    onSave: (tax, amount) => {
                      // An emptied cell is the amount the lines come to.
                      onChange(
                        amount === null
                          ? {
                              ...value,
                              vatCorrections: (
                                value.vatCorrections ?? []
                              ).filter(({ rate }) => rate !== tax.rate),
                            }
                          : withVatAmount(
                              value,
                              tax.rate as Pct2,
                              amount as Kurus
                            )
                      );
                      return null;
                    },
                  }),
                }
              : { readOnly: "computed" }),
          },
        ]}
      />
      {lines.length === 0 ? null : (
        <FormGrid>
          {cardless.length === 0 ? null : (
            <FormGridItem span={6}>
              <Field label={t.cardlessRate}>
                {(field) => (
                  <Select
                    {...field}
                    label={t.cardlessRate}
                    placeholder={t.mixed}
                    options={rateOptions}
                    value={
                      cardlessRate.value === null
                        ? null
                        : String(cardlessRate.value)
                    }
                    isDisabled={isReadOnly}
                    onChange={(rate) =>
                      onChange(
                        withCardlessRate(value, Number(rate) as Pct2, {
                          isCarded,
                        })
                      )
                    }
                  />
                )}
              </Field>
            </FormGridItem>
          )}
          {isAsked
            ? [
                reason(t.exemption, exemption, EXEMPTIONS, chooseExemption),
                ...(zero.length === 0 || taxed.length === 0
                  ? []
                  : [
                      reason(t.zeroReason, zeroReason, EXEMPTIONS, (code) =>
                        onChange(withZeroReason(value, code))
                      ),
                    ]),
                ...(taxed.length === 0
                  ? []
                  : [
                      reason(
                        t.withholding,
                        withholding,
                        WITHHOLDINGS.filter((row) => isInForce(row, date)).map(
                          ({ code, denominator, numerator, title }) => ({
                            value: code,
                            label: `${code} · ${title}`,
                            description: fillText(t.share, {
                              numerator,
                              denominator,
                            }),
                          })
                        ),
                        (code) => onChange(withWithholding(value, code))
                      ),
                    ]),
              ]
            : null}
        </FormGrid>
      )}
    </section>
  );
};

export { VatSection };
export type { VatSectionProps };
