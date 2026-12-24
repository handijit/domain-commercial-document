import { fillText, formatMoney, formatPct } from "@handijitcom/app-kit";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2 } from "@handijitcom/decimal";
import {
  isOrdinary,
  withSupplierVat,
} from "@handijitcom/domain-commercial-document";
import type {
  CalculationInput,
  LineInput,
} from "@handijitcom/domain-commercial-document";
import { ConfirmDialog, Field, Select } from "@handijitcom/ui";
import { useState } from "react";
import type { ReactElement } from "react";

import { LineChecks } from "./line-checks";
import { useCommercialDocumentTexts } from "./texts-context";

/** A supplier's VAT that is over a lira off what the lines come to. */
type VatDoubt = {
  readonly rate: Pct2;
  readonly typed: Kurus;
  readonly calculated: Kurus;
};

/**
 * Asks about a supplier's VAT that is over a lira off: it is so, or some of the lines are at another
 * rate on the supplier's invoice.
 */
const VatDoubtDialog = <Draft extends CalculationInput>({
  doubt: { calculated, rate, typed },
  nameOf,
  onChange,
  onClose,
  rates,
  value,
}: {
  readonly doubt: VatDoubt;
  readonly value: Draft;
  /** The rates a line may be at. */
  readonly rates: readonly Pct2[];
  readonly nameOf: (line: LineInput, index: number) => string;
  readonly onChange: (next: Draft) => void;
  readonly onClose: () => void;
}): ReactElement => {
  const t = useCommercialDocumentTexts().vat;
  const { currency = BASE_CURRENCY } = value;
  const others = rates.filter((each) => each !== rate);
  const [other, setOther] = useState<Pct2>(others[0] as Pct2);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const checks = value.lines.flatMap((line, index) =>
    isOrdinary(line) && line.vatRate === rate
      ? [{ index, name: nameOf(line, index), isChosen: chosen.has(index) }]
      : []
  );
  const answer = withSupplierVat(
    value,
    rate,
    typed,
    chosen.size === 0
      ? undefined
      : { rate: other, isChosen: (_line, index) => chosen.has(index) }
  );
  return (
    <ConfirmDialog
      isOpen
      variant="warning"
      title={t.doubtTitle}
      description={fillText(t.doubt, {
        calculated: formatMoney(calculated, currency),
        typed: formatMoney(typed, currency),
      })}
      confirmLabel={t.doubtConfirm}
      testId="vat-doubt"
      onClose={onClose}
      onConfirm={() => {
        onChange(answer.draft);
        onClose();
      }}
    >
      <div className="hd-commercialdocument-vat">
        <LineChecks
          label={t.doubtLines}
          checks={checks}
          onChange={(index, isChosen) => {
            const next = new Set(chosen);
            if (isChosen) next.add(index);
            else next.delete(index);
            setChosen(next);
          }}
        />
        {chosen.size === 0 ? null : (
          <>
            <Field label={t.doubtRate}>
              {(field) => (
                <Select
                  {...field}
                  label={t.doubtRate}
                  options={others.map((each) => ({
                    value: String(each),
                    label: formatPct(each),
                  }))}
                  value={String(other)}
                  onChange={(next) => {
                    setOther(Number(next) as Pct2);
                  }}
                />
              )}
            </Field>
            <p role="status" className="hd-commercialdocument-vat__note">
              {fillText(t.doubtResult, {
                calculated: formatMoney(answer.calculated, currency),
                typed: formatMoney(typed, currency),
              })}
            </p>
          </>
        )}
      </div>
    </ConfirmDialog>
  );
};

export { VatDoubtDialog };
export type { VatDoubt };
