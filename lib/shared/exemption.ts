import { TAX_EXEMPTION_REASONS } from "@handijitcom/tr-codes";

import type { LineInput } from "../types/model";
import type { UntaxedLines } from "../types/records";
import { isOrdinary } from "./vat-end";

// Why something is sold without VAT (GİB's code): what an invoice cannot be issued without. Which
// reason it is, is the company's to say: none is suggested and none is written by itself.

/** GİB's reasons for a line without VAT in force; the other lists of the table are of other taxes. */
const EXEMPTION_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = Object.freeze(
  TAX_EXEMPTION_REASONS.filter(
    ({ group, validTo }) =>
      validTo === null && (group === "partial" || group === "full")
  ).map(({ code, name }) => ({ value: code, label: `${code} · ${name}` }))
);

/** The field of a card, asked only while the card's own VAT rate (`vat_rate`) is 0 %. */
const EXEMPTION_FIELD = Object.freeze({
  kind: "choice",
  label: "KDV istisna kodu",
  options: EXEMPTION_OPTIONS,
  visibleWhen: { field: "vat_rate", is: [0] },
  help: "Boş bırakılırsa fatura kesilirken sorulur.",
} as const);

/** A line's VAT: a draft's line, a stored one, or one of a record that is not invoiced yet. */
type VatLine = Pick<LineInput, "exemptionCode" | "specialVatBase" | "vatRate"> &
  Partial<Pick<LineInput, "description" | "id">>;

/**
 * The lines without VAT, and how many of them do not say why: of a draft, of what a sale or a
 * delivery is about to invoice, or of several invoices together.
 */
const untaxedLines = (all: readonly VatLine[]): UntaxedLines => {
  const lines = all
    .filter(
      (line) => (line.vatRate ?? 0) === 0 && isOrdinary(line as LineInput)
    )
    .map(({ description = "", exemptionCode = null, id = null }) => ({
      id,
      description,
      code: exemptionCode,
    }));
  const [first] = lines;
  return {
    count: lines.length,
    unsaid: lines.filter(({ code }) => code === null).length,
    code:
      first !== undefined && lines.every(({ code }) => code === first.code)
        ? first.code
        : null,
    lines,
  };
};

/** Whether a code is one of `EXEMPTION_OPTIONS`. */
const isExemption = (code: string): boolean =>
  EXEMPTION_OPTIONS.some(({ value }) => value === code);

export { EXEMPTION_FIELD, EXEMPTION_OPTIONS, isExemption, untaxedLines };
export type { VatLine };
