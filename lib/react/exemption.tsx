import { fieldError, fillText } from "@handijitcom/app-kit";
import { WriteFormDialog } from "@handijitcom/app-kit/react";
import { EXEMPTION_OPTIONS } from "@handijitcom/domain-commercial-document";
import type { UntaxedLines } from "@handijitcom/domain-commercial-document";
import {
  Combobox,
  Field,
  FormGrid,
  FormGridItem,
  toast,
} from "@handijitcom/ui";
import { useState } from "react";
import type { ReactElement } from "react";

import { LineChecks } from "./line-checks";
import { useCommercialDocumentTexts } from "./texts-context";
import { sentenceOf } from "./use-load";

/** The choice itself. Nothing is chosen beforehand. */
const ExemptionChoice = ({
  hint,
  value,
  onChange,
  error,
}: Omit<ExemptionFieldProps, "untaxed"> & {
  readonly hint: string;
}): ReactElement => {
  const { exemption: t } = useCommercialDocumentTexts();
  return (
    <Field
      label={t.label}
      isRequired
      hint={hint}
      {...(error === undefined ? {} : { error })}
    >
      {(field) => (
        <Combobox
          {...field}
          label={t.label}
          options={[...EXEMPTION_OPTIONS]}
          value={value}
          onChange={onChange}
          labels={{
            placeholder: t.placeholder,
            searchPlaceholder: t.search,
            emptyMessage: t.notFound,
          }}
        />
      )}
    </Field>
  );
};

/** Props of `ExemptionField`. */
type ExemptionFieldProps = {
  /** What is about to be invoiced (`untaxedLines`). */
  readonly untaxed: UntaxedLines;
  readonly value: string | null;
  readonly onChange: (code: string | null) => void;
  readonly error?: string | undefined;
};

/**
 * "KDV istisna kodu": one choice for every line without VAT that does not say why. For a form of
 * the program's own that invoices as it saves (a delivery, a payment), so that the code is there
 * before the operation; nothing is drawn when no line needs it.
 */
const ExemptionField = ({
  untaxed: { unsaid },
  ...choice
}: ExemptionFieldProps): ReactElement | null => {
  const { exemption: t } = useCommercialDocumentTexts();
  return unsaid === 0 ? null : (
    <ExemptionChoice
      {...choice}
      hint={`${fillText(t.unsaid, { count: unsaid })} ${t.help}`}
    />
  );
};

/** Props of `ExemptionDialog`. */
type ExemptionDialogProps = {
  /** The lines without VAT of the invoice, or of all those that are issued together. */
  readonly untaxed: UntaxedLines;
  /** The program's operation with the code; a refusal may name `exemption`. */
  readonly onSubmit: (
    code: string,
    /** The lines it was chosen for (`isByLine`); else those without one. */
    lineIds: readonly string[]
  ) => Promise<unknown>;
  readonly onClose: () => void;
  readonly onDone: () => void;
  /**
   * Lets the lines be chosen, for a draft whose lines have different reasons or a wrong one.
   * Default false: the code is asked once, for every line without one.
   */
  readonly isByLine?: boolean;
  /** What it goes on to do ("Faturayı kes"); default "Kaydet". */
  readonly submitLabel?: string;
  /** What is said once it is done; default that the code was written. */
  readonly savedMessage?: string;
};

/** Asks why lines have no VAT, then goes on: issues the invoice, or several, or keeps the code. */
const ExemptionDialog = ({
  untaxed: { code: known, lines, unsaid },
  onSubmit,
  onClose,
  onDone,
  isByLine = false,
  submitLabel,
  savedMessage,
}: ExemptionDialogProps): ReactElement => {
  const { exemption: t } = useCommercialDocumentTexts();
  // The lines that wait for a code, or all of them once each has one.
  const [first] = useState(() =>
    lines.flatMap(({ code, id }) =>
      id === null || (unsaid > 0 && code !== null) ? [] : [id]
    )
  );
  const [chosen, setChosen] = useState(first);
  const [code, setCode] = useState(known);
  const [error, setError] = useState<unknown>(null);
  const [isAsked, setAsked] = useState(false);
  const [isSaving, setSaving] = useState(false);
  const refused = fieldError(error, "exemption");
  const isNone = isByLine && chosen.length === 0;
  const submit = async (): Promise<void> => {
    setAsked(true);
    if (code === null || isNone) return;
    setSaving(true);
    setError(null);
    try {
      await onSubmit(code, chosen);
      toast.success(savedMessage ?? t.saved);
      onDone();
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };
  return (
    <WriteFormDialog
      isOpen
      onClose={onClose}
      title={t.title}
      submitLabel={submitLabel ?? t.submit}
      onSubmit={submit}
      isSubmitting={isSaving}
      isDirty={code !== known || chosen !== first}
      error={
        isAsked && isNone
          ? t.whichRequired
          : error === null || refused !== undefined
            ? null
            : sentenceOf(error, t.failed)
      }
      testId="invoice-exemption-dialog"
    >
      <FormGrid>
        <FormGridItem span={12}>
          <ExemptionChoice
            value={code}
            onChange={setCode}
            hint={
              isByLine
                ? t.help
                : `${fillText(t.unsaid, { count: unsaid })} ${t.help}`
            }
            error={isAsked && code === null ? t.required : refused}
          />
        </FormGridItem>
        {isByLine && lines.length > 1 ? (
          <FormGridItem span={12}>
            <LineChecks
              label={t.which}
              checks={lines.map((line, index) => ({
                index,
                name: [line.description, line.code]
                  .filter((part) => part !== null)
                  .join(" · "),
                isChosen: chosen.includes(line.id as string),
              }))}
              onChange={(index, isChosen) => {
                const id = lines[index]?.id as string;
                setChosen(
                  isChosen
                    ? [...chosen, id]
                    : chosen.filter((each) => each !== id)
                );
              }}
            />
          </FormGridItem>
        ) : null}
      </FormGrid>
    </WriteFormDialog>
  );
};

export { ExemptionDialog, ExemptionField };
export type { ExemptionDialogProps, ExemptionFieldProps };
