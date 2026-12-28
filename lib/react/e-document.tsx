import { fieldError, fillText } from "@handijitcom/app-kit";
import { ContentCard, WriteFormDialog } from "@handijitcom/app-kit/react";
import type { RecordAction } from "@handijitcom/app-kit/react";
import type {
  EArchivePortalSheet,
  SalesInvoiceCheck,
} from "@handijitcom/domain-commercial-document";
import {
  Alert,
  Button,
  Disclosure,
  Field,
  FormGrid,
  FormGridItem,
  Input,
  ReadOnlyValue,
  toast,
  UISize,
  UIVariant,
} from "@handijitcom/ui";
import { useState } from "react";
import type { ReactElement } from "react";

import {
  EArchivePortalDialog,
  IssueLines,
  LoadFailure,
} from "./e-archive-portal";
import type { SalesInvoiceRow } from "./invoice-list";
import { useCommercialDocumentTexts } from "./texts-context";
import { sentenceOf, useLoad } from "./use-load";

/** The e-document's number and ETTN as the user writes them; null clears. */
type EDocumentNumbers = {
  readonly number: string | null;
  readonly uuid: string | null;
};

/** What the page reaches for an invoice's e-document (`createSalesInvoices`' operations). */
type EDocumentPort = {
  readonly check: (id: string) => Promise<SalesInvoiceCheck>;
  readonly portal: (id: string) => Promise<EArchivePortalSheet>;
  /**
   * Writes GİB's file where the user chooses: its name; null when they gave up; the sentence of
   * what went wrong.
   */
  readonly saveFile: (id: string) => Promise<{
    readonly fileName: string | null;
    readonly error?: string | null;
  }>;
  /** A refusal may name `number` or `uuid`. */
  readonly recordEDocument: (
    id: string,
    numbers: EDocumentNumbers
  ) => Promise<unknown>;
};

/**
 * The e-document part of an issued invoice's page: the action that saves the file (passive while
 * something is missing) and the one that records the e-document, its card and its dialogs.
 */
const useEDocument = (
  invoice: SalesInvoiceRow | null,
  port: EDocumentPort | null,
  onRecorded: () => void,
  onOpenCompany: (() => void) | undefined
): {
  readonly save: readonly RecordAction[];
  readonly record: readonly RecordAction[];
  readonly card: ReactElement | null;
  readonly dialog: ReactElement | null;
} => {
  const t = useCommercialDocumentTexts().eDocumentCard;
  const [dialog, setDialog] = useState<"file" | "fromPortal" | "portal" | null>(
    null
  );
  const isShown = invoice !== null && port !== null;
  const check = useLoad(
    () => (isShown ? port.check(invoice.id) : null),
    isShown ? invoice.id : ""
  );
  if (!isShown) return { save: [], record: [], card: null, dialog: null };
  const state = check.data;
  if (state === null)
    return {
      save: [],
      record: [],
      card:
        check.error === null ? null : (
          <ContentCard title={t.title} testId="e-document-card">
            <LoadFailure
              message={sentenceOf(check.error, t.loadFailed)}
              onRetry={check.reload}
            />
          </ContentCard>
        ),
      dialog: null,
    };

  const saveFile = async (): Promise<void> => {
    try {
      const { fileName, error } = await port.saveFile(invoice.id);
      if (error != null) toast.error(error);
      else if (fileName !== null)
        toast.success(fillText(t.saved, { file: fileName }));
    } catch (error) {
      toast.error(sentenceOf(error, t.saveFailed));
    }
  };
  const close = (): void => {
    setDialog(null);
  };
  return {
    save: [
      {
        id: "e-invoice",
        label: t.save,
        onSelect: saveFile,
        ...(state.issues.length === 0
          ? {}
          : { isDisabled: true, disabledReason: t.saveBlocked }),
      },
    ],
    record: [
      {
        id: "e-document",
        label: t.record,
        isWrite: true,
        onSelect: () => {
          setDialog("file");
        },
      },
    ],
    card: (
      <EDocumentCard
        state={state}
        onOpenCompany={onOpenCompany}
        onPortal={() => {
          setDialog("portal");
        }}
      />
    ),
    dialog:
      dialog === null ? null : dialog === "portal" ? (
        <EArchivePortalDialog
          // An issued invoice has its number.
          number={invoice.number as string}
          load={() => port.portal(invoice.id)}
          onClose={close}
          onWriteNumber={() => {
            setDialog("fromPortal");
          }}
        />
      ) : (
        <EDocumentDialog
          state={state}
          isFromPortal={dialog === "fromPortal"}
          onSave={(numbers) => port.recordEDocument(invoice.id, numbers)}
          onClose={close}
          onSaved={() => {
            close();
            check.reload();
            onRecorded();
          }}
        />
      ),
  };
};

/** What is missing for the e-document, with the way to the company's details when some are its. */
const MissingAlert = ({
  title,
  issues,
  onOpenCompany,
  testId,
}: {
  readonly title: string;
  readonly issues: SalesInvoiceCheck["issues"];
  readonly onOpenCompany: (() => void) | undefined;
  readonly testId: string;
}): ReactElement => {
  const t = useCommercialDocumentTexts().eDocumentCard;
  const isCompany = issues.some(({ code }) => code.startsWith("SUPPLIER_"));
  return (
    <Alert
      tone="warning"
      title={title}
      testId={testId}
      action={
        onOpenCompany !== undefined && isCompany ? (
          <Button
            type="button"
            variant={UIVariant.SECONDARY}
            size={UISize.MEDIUM}
            onClick={onOpenCompany}
          >
            {t.openCompany}
          </Button>
        ) : null
      }
    >
      <IssueLines issues={issues} />
    </Alert>
  );
};

/** What a draft's invoice will be missing for its e-document, while it is still easy to put right. */
const DraftIssues = ({
  id,
  port,
  onOpenCompany,
}: {
  readonly id: string;
  readonly port: Pick<EDocumentPort, "check">;
  readonly onOpenCompany: (() => void) | undefined;
}): ReactElement | null => {
  const t = useCommercialDocumentTexts().eDocumentCard;
  const { data } = useLoad(() => port.check(id), id);
  return data === null || data.issues.length === 0 ? null : (
    <MissingAlert
      title={t.beforeIssue}
      issues={data.issues}
      onOpenCompany={onOpenCompany}
      testId="draft-issues"
    />
  );
};

/**
 * The kind, the recorded number and ETTN, what the file needs and how the e-document is issued. Until
 * one is recorded it is closed: a business that only prints its invoices reads none of it.
 */
const EDocumentCard = ({
  state,
  onPortal,
  onOpenCompany,
}: {
  readonly state: SalesInvoiceCheck;
  readonly onOpenCompany: (() => void) | undefined;
  readonly onPortal: () => void;
}): ReactElement => {
  const { eDocumentCard: t, fields } = useCommercialDocumentTexts();
  // GİB's free portal is for e-Arşiv invoices only.
  const portal =
    state.kind === "earsiv" ? (
      <Button
        type="button"
        variant={UIVariant.SECONDARY}
        size={UISize.MEDIUM}
        onClick={onPortal}
        testId="e-archive-portal-open"
      >
        {t.portal}
      </Button>
    ) : null;
  const facts = (
    <FormGrid>
      <FormGridItem span={4}>
        <ReadOnlyValue label={t.kind} value={t[state.kind]} />
      </FormGridItem>
      <FormGridItem span={4}>
        <ReadOnlyValue
          label={fields.e_document_number}
          value={state.eDocumentNumber}
        />
      </FormGridItem>
      <FormGridItem span={4}>
        <ReadOnlyValue
          label={fields.e_document_uuid}
          value={state.eDocumentUuid}
        />
      </FormGridItem>
      {state.issues.length === 0 ? null : (
        <FormGridItem span={12}>
          <MissingAlert
            title={t.issues}
            issues={state.issues}
            onOpenCompany={onOpenCompany}
            testId="e-invoice-issues"
          />
        </FormGridItem>
      )}
      <FormGridItem span={12}>
        <Alert tone="info" variant="inline" testId="e-invoice-help">
          {t.help}
        </Alert>
      </FormGridItem>
    </FormGrid>
  );
  if (state.eDocumentNumber === null && state.eDocumentUuid === null)
    return (
      <Disclosure summary={t.title} testId="e-document-card">
        {facts}
        {portal}
      </Disclosure>
    );
  return (
    <ContentCard
      title={t.title}
      testId="e-document-card"
      {...(portal === null ? {} : { actions: portal })}
    >
      {facts}
    </ContentCard>
  );
};

/**
 * "e-Belge bilgisi": the recorded number and ETTN, or else the file's (an integrator that takes
 * the file keeps them). After the portal nothing is suggested: it gives its own. Blank clears.
 */
const EDocumentDialog = ({
  state,
  isFromPortal,
  onSave,
  onClose,
  onSaved,
}: {
  readonly state: SalesInvoiceCheck;
  readonly isFromPortal: boolean;
  readonly onSave: (numbers: EDocumentNumbers) => Promise<unknown>;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}): ReactElement => {
  const { eDocumentDialog: t, fields } = useCommercialDocumentTexts();
  const suggested = isFromPortal
    ? { number: "", uuid: "" }
    : { number: state.number ?? "", uuid: state.uuid };
  const initial = {
    number: state.eDocumentNumber ?? suggested.number,
    uuid: state.eDocumentUuid ?? suggested.uuid,
  };
  const [number, setNumber] = useState(initial.number);
  const [uuid, setUuid] = useState(initial.uuid);
  const [error, setError] = useState<unknown>(null);
  const [isSaving, setSaving] = useState(false);
  const numberError = fieldError(error, "number");
  const uuidError = fieldError(error, "uuid");
  const submit = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await onSave({
        number: number.trim() === "" ? null : number,
        uuid: uuid.trim() === "" ? null : uuid,
      });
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
      description={isFromPortal ? t.fromPortal : t.fromFile}
      submitLabel={t.submit}
      onSubmit={submit}
      isSubmitting={isSaving}
      isDirty={number !== initial.number || uuid !== initial.uuid}
      error={
        error === null || numberError !== undefined || uuidError !== undefined
          ? null
          : sentenceOf(error, t.failed)
      }
      testId="e-document"
    >
      <FormGrid>
        <FormGridItem span={12}>
          <Field
            label={fields.e_document_number}
            {...(numberError === undefined ? {} : { error: numberError })}
          >
            {(props) => (
              <Input
                {...props}
                placeholder={t.numberExample}
                value={number}
                onChange={(event) => {
                  setNumber(event.target.value);
                }}
              />
            )}
          </Field>
        </FormGridItem>
        <FormGridItem span={12}>
          <Field
            label={fields.e_document_uuid}
            hint={t.uuidHint}
            {...(uuidError === undefined ? {} : { error: uuidError })}
          >
            {(props) => (
              <Input
                {...props}
                value={uuid}
                onChange={(event) => {
                  setUuid(event.target.value);
                }}
              />
            )}
          </Field>
        </FormGridItem>
      </FormGrid>
    </WriteFormDialog>
  );
};

export { DraftIssues, useEDocument };
export type { EDocumentNumbers, EDocumentPort };
