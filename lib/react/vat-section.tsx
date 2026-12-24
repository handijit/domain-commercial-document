import { fillText, formatMoney, formatPct } from "@handijitcom/app-kit";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2 } from "@handijitcom/decimal";
import {
  calculateCommercialDocument,
  hasCard,
  isOrdinary,
  vatChoiceOf,
  vatRatesOn,
  withCardlessRate,
  withExemption,
  withVatAmount,
  withVatRate,
  withWithholding,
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
  Button,
  Combobox,
  DataTable,
  Field,
  FormGrid,
  FormGridItem,
  Select,
  TotalsList,
  UISize,
  UIVariant,
} from "@handijitcom/ui";
import type { ComboboxOption } from "@handijitcom/ui";
import { moneyCell, selectCell } from "@handijitcom/ui/table-cells";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { LineChecks } from "./line-checks";
import { useCommercialDocumentTexts } from "./texts-context";
import { VatDoubtDialog } from "./vat-doubt-dialog";
import type { VatDoubt } from "./vat-doubt-dialog";

/** Props of `VatSection`. */
type VatSectionProps<Draft extends CalculationInput> = VatEndOptions & {
  /** The document: its money fields and its lines, each with the VAT it is kept with. */
  readonly value: Draft;
  /** The document with the choice on its lines and in its `vatCorrections`. */
  readonly onChange: (next: Draft) => void;
  /**
   * The company's VAT rate, for lines without a card; default the general rate of the date, for a
   * screen whose every line has a card.
   */
  readonly defaultVatRate?: Pct2;
  /** The calculation the page has already; default worked out here. */
  readonly calculation?: DocumentCalculation;
  /** A supplier's own paper (`takesSupplierVat`): a rate and its VAT may be put as it has them. */
  readonly isSupplier?: boolean;
  /**
   * Offers the exemption and the withholding (an invoice); default true. They show when they are
   * opened or needed, and on any document whose lines have one already.
   */
  readonly hasReasons?: boolean;
  /** The page's own totals say the VAT: here it is shown only where it may be typed over. */
  readonly isInTotals?: boolean;
  readonly isReadOnly?: boolean;
  /** What a line is called where it is chosen; default its description or its code. */
  readonly nameOf?: (line: LineInput, index: number) => string;
};

/** GİB's reasons for a line without VAT; the other lists of the table are of other taxes. */
const EXEMPTIONS: readonly ComboboxOption[] = TAX_EXEMPTION_REASONS.filter(
  ({ code, group }) => group === "partial" || group === "full" || code === "351"
).map(({ code, name }) => ({ value: code, label: `${code} · ${name}` }));

/** A rate of the breakdown, with what its lines come to before the supplier's own amount. */
type RateRow = TaxBreakdownRow & {
  readonly calculated: Kurus;
  readonly round: number;
};

const rateOfLine = (line: LineInput): Pct2 => line.vatRate ?? (0 as Pct2);
const isSpecial = (tax: TaxBreakdownRow): boolean =>
  tax.outsideVatBase !== undefined;

const nameOfLine = (
  { description, itemCode }: LineInput,
  index: number
): string => description || itemCode || `${String(index + 1)}.`;

/** "Not exempt, but without VAT": on a supplier's paper it is the program's own note, no reason. */
const NOT_EXEMPT = "351";

/**
 * The VAT at the end of a document: what it comes to, by rate when there are several, one rate for
 * the lines without a card, the exemption and the withholding when they are wanted, and on a
 * supplier's paper the rate and the amount as it has them. No line asks for its VAT; each keeps it, so the calculation,
 * the paper and the e-document stay as they are. Any screen with lines of its own can use it.
 */
const VatSection = <Draft extends CalculationInput>({
  value,
  onChange,
  defaultVatRate: givenRate,
  calculation: given,
  isCarded = hasCard,
  rateOf,
  isSupplier = false,
  hasReasons = true,
  isInTotals = false,
  isReadOnly = false,
  nameOf = nameOfLine,
}: VatSectionProps<Draft>): ReactElement | null => {
  const t = useCommercialDocumentTexts().vat;
  const calculation = useMemo(
    () => given ?? calculateCommercialDocument(value),
    [given, value]
  );
  const plain = useMemo(
    () =>
      (value.vatCorrections ?? []).length === 0
        ? calculation
        : calculateCommercialDocument({ ...value, vatCorrections: [] }),
    [calculation, value]
  );
  const { currency = BASE_CURRENCY, date } = value;
  const defaultVatRate = givenRate ?? (vatRatesOn(date)[0] as Pct2);
  const lines = value.lines.filter(isOrdinary);
  // The rate each line had when the document was made exempt, for when it no longer is.
  const [known, setKnown] = useState<ReadonlyMap<string, Pct2>>(new Map());
  const keyOf = (line: LineInput): string =>
    isCarded(line) ? JSON.stringify(line.item) : "";
  const cardless = isReadOnly ? [] : lines.filter((line) => !isCarded(line));

  /** Moves on when a typed amount is given up: the cell shows the row's own again. */
  const [round, setRound] = useState(0);
  const rates = useMemo(
    (): RateRow[] =>
      calculation.result.taxes.flatMap((tax, index) =>
        tax.type === "kdv"
          ? [
              {
                ...tax,
                round,
                calculated: (plain.result.taxes[index] as TaxBreakdownRow)
                  .amount,
              },
            ]
          : []
      ),
    [calculation, plain, round]
  );
  const lineRates = [
    ...new Set([...vatRatesOn(date), ...lines.map(rateOfLine)]),
  ].sort((a, b) => b - a);
  const rateOptions = lineRates.map((rate) => ({
    value: String(rate),
    label: formatPct(rate),
  }));
  const zero = lines.filter((line) => rateOfLine(line) === 0);
  const taxed = lines.filter((line) => rateOfLine(line) > 0);
  const withheld = taxed.filter(
    ({ withholding: part = null }) => part !== null
  );
  // A choice is of the lines that have one already; without any, of them all.
  const exemption = vatChoiceOf(zero, (line) => line.exemptionCode);
  const withholding = vatChoiceOf(withheld, (line) => line.withholding?.code);
  const [isOpened, setOpened] = useState(false);
  /** The supplier's VAT that is over the limit, until the user says that it is so. */
  const [doubted, setDoubted] = useState<VatDoubt | null>(null);
  const isReasonShown =
    zero.length > 0 &&
    ((hasReasons && !isSupplier) ||
      zero.some(
        ({ exemptionCode = null }) =>
          exemptionCode !== null &&
          !(isSupplier && exemptionCode === NOT_EXEMPT)
      ));
  const canOpen = hasReasons && !isReadOnly && lines.length > 0;
  const cardlessRate = vatChoiceOf(cardless, rateOfLine);

  const exempt = (
    code: string | null,
    isChosen: (line: LineInput, index: number) => boolean
  ): void => {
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
        isChosen,
        cardlessRate: known.get("") ?? defaultVatRate,
        rateOf: (line) => rateOf?.(line) ?? known.get(keyOf(line)) ?? null,
      })
    );
  };

  /** A choice for the lines together, and under it which of them it is for. */
  const reason = ({
    all,
    choice,
    choose,
    chosen,
    label,
    options,
    question,
    tick,
  }: {
    readonly label: string;
    readonly question: string;
    readonly choice: VatChoice<string>;
    readonly options: readonly ComboboxOption[];
    readonly choose: (code: string | null) => void;
    /** The lines it may be for, and those it is for. */
    readonly all: readonly LineInput[];
    readonly chosen: readonly LineInput[];
    readonly tick: (
      code: string | null,
      isChosen: (line: LineInput, index: number) => boolean
    ) => void;
  }): ReactElement => (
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
      {choice.value === null || all.length < 2 || isReadOnly ? null : (
        <LineChecks
          label={question}
          checks={value.lines.flatMap((line, index) =>
            all.includes(line)
              ? [
                  {
                    index,
                    name: nameOf(line, index),
                    isChosen: chosen.includes(line),
                  },
                ]
              : []
          )}
          onChange={(wanted, isChosen) => {
            tick(
              isChosen ? choice.value : null,
              (_line, index) => index === wanted
            );
          }}
        />
      )}
    </FormGridItem>
  );
  const canCorrect = isSupplier && !isReadOnly;

  const rateName = (tax: TaxBreakdownRow): string => {
    const rate = formatPct(tax.rate as Pct2);
    return isSpecial(tax) ? fillText(t.specialRate, { rate }) : rate;
  };
  const isOne = rates.length === 1;
  // What has no VAT adds nothing to say beside what has.
  const withVat = rates.filter(({ amount }) => amount > 0);
  const shown = withVat.length === 0 ? rates : withVat;
  const choices = [
    ...(isOpened || isReasonShown
      ? [
          reason({
            label: t.exemption,
            question: t.exemptLines,
            choice: exemption,
            options: EXEMPTIONS,
            choose: (code) => {
              exempt(
                code,
                zero.length === 0 ? () => true : (line) => zero.includes(line)
              );
            },
            all: lines,
            chosen: zero,
            tick: exempt,
          }),
        ]
      : []),
    ...(taxed.length > 0 && (isOpened || withheld.length > 0)
      ? [
          reason({
            label: t.withholding,
            question: t.withheldLines,
            choice: withholding,
            options: WITHHOLDINGS.filter((row) => isInForce(row, date)).map(
              ({ code, denominator, numerator, title }) => ({
                value: code,
                label: `${code} · ${title}`,
                description: fillText(t.share, { numerator, denominator }),
              })
            ),
            choose: (code) => {
              onChange(
                withWithholding(
                  value,
                  code,
                  withheld.length === 0
                    ? () => true
                    : (line) => withheld.includes(line)
                )
              );
            },
            all: taxed,
            chosen: withheld,
            tick: (code, isChosen) => {
              onChange(withWithholding(value, code, isChosen));
            },
          }),
        ]
      : []),
  ];

  const hasRows = rates.length > 0 && (canCorrect || !isInTotals);
  if (!hasRows && !canOpen && cardless.length + choices.length === 0)
    return null;
  return (
    <section className="hd-commercialdocument-vat" aria-label={t.title}>
      {!hasRows || canCorrect ? null : (
        <TotalsList
          items={shown.map((tax) => ({
            term: shown.length === 1 ? t.title : `${t.title} ${rateName(tax)}`,
            description: formatMoney(tax.amount, currency),
          }))}
        />
      )}
      {hasRows && canCorrect ? (
        <DataTable<RateRow>
          label={t.title}
          rows={rates}
          getRowKey={(tax) =>
            `${String(tax.rate)}|${tax.exemptionCode ?? ""}|${String(isSpecial(tax))}`
          }
          columns={[
            {
              key: "rate",
              label: t.rate,
              isAlwaysVisible: true,
              render: rateName,
              edit: selectCell<RateRow, string>({
                options: rateOptions,
                canEdit: (tax) => !isSpecial(tax),
                value: (tax) => String(tax.rate),
                onSave: (tax, rate) => {
                  onChange(
                    withVatRate(value, tax.rate as Pct2, Number(rate) as Pct2)
                  );
                  return null;
                },
              }),
            },
            // One rate's base is the document's own subtotal.
            ...(isOne
              ? []
              : [
                  {
                    key: "base",
                    label: t.base,
                    isMoney: true,
                    readOnly: "computed" as const,
                    render: (tax: RateRow) => formatMoney(tax.base, currency),
                  },
                ]),
            {
              key: "amount",
              label: t.amount,
              isMoney: true,
              isAlwaysVisible: true,
              render: (tax) => {
                const { calculated } = tax;
                return (
                  <>
                    {formatMoney(tax.amount, currency)}
                    {calculated === tax.amount ? null : (
                      <span className="hd-commercialdocument-vat__note">
                        {fillText(t.calculated, {
                          amount: formatMoney(calculated, currency),
                        })}
                      </span>
                    )}
                  </>
                );
              },
              edit: moneyCell<RateRow>({
                minorDigits: minorUnitOf(currency),
                min: 0,
                canEdit: (tax) => !isSpecial(tax) && (tax.rate as Pct2) > 0,
                value: ({ amount }) => amount,
                onSave: (tax, amount) => {
                  const rate = tax.rate as Pct2;
                  const { calculated } = tax;
                  // An emptied cell is the amount the lines come to.
                  const typed = (amount ?? calculated) as Kurus;
                  // A supplier is a few kuruş off; more is likely a slip of the hand.
                  if (
                    Math.abs(typed - calculated) >
                    10 ** minorUnitOf(currency)
                  )
                    setDoubted({ rate, typed, calculated });
                  else onChange(withVatAmount(value, rate, typed));
                  return null;
                },
              }),
            },
          ]}
        />
      ) : null}
      {cardless.length === 0 && choices.length === 0 ? null : (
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
          {choices}
        </FormGrid>
      )}
      {canOpen ? (
        <div>
          <Button
            type="button"
            size={UISize.SMALL}
            variant={UIVariant.GHOST}
            aria-expanded={isOpened}
            onClick={() => setOpened(!isOpened)}
          >
            {t.reasons}
          </Button>
        </div>
      ) : null}
      {doubted === null ? null : (
        <VatDoubtDialog
          doubt={doubted}
          value={value}
          rates={lineRates}
          nameOf={nameOf}
          onChange={onChange}
          onClose={() => {
            setDoubted(null);
            setRound(round + 1);
          }}
        />
      )}
    </section>
  );
};

export { VatSection };
export type { VatSectionProps };
