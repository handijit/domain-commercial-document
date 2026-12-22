import { fieldError } from "@handijitcom/app-kit";
import { WriteFormDialog } from "@handijitcom/app-kit/react";
import { Field, FormGrid, FormGridItem, Input, toast } from "@handijitcom/ui";
import { useState } from "react";
import type { ReactElement } from "react";

import { useCommercialDocumentTexts } from "./texts-context";
import { sentenceOf } from "./use-load";

/** `DispatchNumberDialog`'s props. */
type DispatchNumberDialogProps = {
  /** The number written before (`dispatchNumberOf`), or null. */
  readonly number: string | null;
  /** The program's operation over `recordDispatchNumber`; a refusal may name `number`. */
  readonly onSave: (number: string | null) => Promise<unknown>;
  readonly onClose: () => void;
  readonly onSaved: () => void;
};

/** Writes the number of the sevk irsaliyesi (e-İrsaliye or printed form) the goods left with. */
const DispatchNumberDialog = ({
  number: stored,
  onSave,
  onClose,
  onSaved,
}: DispatchNumberDialogProps): ReactElement => {
  const { dispatchNumberDialog: t } = useCommercialDocumentTexts();
  const initial = stored ?? "";
  const [number, setNumber] = useState(initial);
  const [error, setError] = useState<unknown>(null);
  const [isSaving, setSaving] = useState(false);
  const numberError = fieldError(error, "number");
  const submit = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await onSave(number.trim() === "" ? null : number.trim());
      toast.success(t.saved);
      onSaved();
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
      description={t.help}
      submitLabel={t.submit}
      onSubmit={submit}
      isSubmitting={isSaving}
      isDirty={number !== initial}
      error={
        error === null || numberError !== undefined
          ? null
          : sentenceOf(error, t.failed)
      }
      testId="dispatch-number"
    >
      <FormGrid>
        <FormGridItem span={12}>
          <Field
            label={t.label}
            {...(numberError === undefined ? {} : { error: numberError })}
          >
            {(props) => (
              <Input
                {...props}
                value={number}
                onChange={(event) => {
                  setNumber(event.target.value);
                }}
              />
            )}
          </Field>
        </FormGridItem>
      </FormGrid>
    </WriteFormDialog>
  );
};

export { DispatchNumberDialog };
export type { DispatchNumberDialogProps };
