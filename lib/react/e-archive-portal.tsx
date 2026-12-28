import { fillText } from "@handijitcom/app-kit";
import type {
  EArchivePortalField,
  EArchivePortalLine,
  EArchivePortalSheet,
} from "@handijitcom/domain-commercial-document";
import {
  Alert,
  Button,
  DataTable,
  FormGrid,
  FormGridItem,
  Heading,
  IconButton,
  Modal,
  ReadOnlyValue,
  toast,
  Tooltip,
  UISize,
  UIVariant,
} from "@handijitcom/ui";
import { useRef } from "react";
import type { ReactElement } from "react";
import { Clipboard } from "react-bootstrap-icons";

import { useCommercialDocumentTexts } from "./texts-context";
import { sentenceOf, useLoad } from "./use-load";

/** The issues as sentences, a card's missing details in one of its own: "Firma bilgisi eksik …". */
const useIssueSentences = (
  issues: EArchivePortalSheet["issues"]
): readonly string[] => {
  const { eDocumentCard: t, fields } = useCommercialDocumentTexts();
  const parts: Readonly<Record<string, string | undefined>> = t.parts;
  const partOf = (code: string, card: string): string | undefined =>
    code.startsWith(card) ? parts[code.slice(card.length)] : undefined;
  const cards = [
    { card: "SUPPLIER_", owner: t.company },
    { card: "BUYER_", owner: fields.party_name },
  ].flatMap(({ card, owner }) => {
    const missing = issues.flatMap(({ code }) => partOf(code, card) ?? []);
    return missing.length === 0
      ? []
      : [fillText(t.incomplete, { owner, parts: missing.join(", ") })];
  });
  const others = issues.filter(
    ({ code }) =>
      partOf(code, "SUPPLIER_") === undefined &&
      partOf(code, "BUYER_") === undefined
  );
  return [...cards, ...others.map(({ message }) => message)];
};

/** What keeps the e-invoice from being written, each on its own line. */
const IssueLines = ({
  issues,
}: {
  readonly issues: EArchivePortalSheet["issues"];
}): ReactElement => (
  <ul>
    {useIssueSentences(issues).map((sentence, index) => (
      <li key={`${String(index)}:${sentence}`}>{sentence}</li>
    ))}
  </ul>
);

/** A value with its copy button: one click puts it on the clipboard. */
const Copyable = ({
  field: { label, value },
  isText = false,
}: {
  readonly field: EArchivePortalField;
  /** Free text: its own line breaks are kept. */
  readonly isText?: boolean;
}): ReactElement => {
  const t = useCommercialDocumentTexts().portalDialog;
  const name = fillText(t.copy, { label });
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(fillText(t.copied, { label }));
    } catch {
      toast.error(t.copyFailed);
    }
  };
  return (
    <span
      className={`hd-commercialdocument-copy${isText ? " hd-commercialdocument-copy--text" : ""}`}
    >
      <span>{value === "" ? "–" : value}</span>
      {value === "" ? null : (
        <Tooltip content={name}>
          <IconButton
            icon={<Clipboard aria-hidden="true" />}
            label={name}
            size="sm"
            variant="ghost"
            onClick={() => void copy()}
          />
        </Tooltip>
      )}
    </span>
  );
};

/** The fields that take a whole row: free text. */
const WIDE_FIELDS: ReadonlySet<string> = new Set(["buyer.address", "note"]);

const PartTitle = ({ title }: { readonly title: string }): ReactElement => (
  <FormGridItem span={12}>
    <Heading level={3} size="xs">
      {title}
    </Heading>
  </FormGridItem>
);

/** A part of the form as the portal names it, its fields side by side. */
const Part = ({
  title,
  fields,
}: {
  readonly title: string;
  readonly fields: readonly EArchivePortalField[];
}): ReactElement => (
  <>
    <PartTitle title={title} />
    {fields.map((field) => (
      <FormGridItem key={field.key} span={WIDE_FIELDS.has(field.key) ? 12 : 4}>
        <ReadOnlyValue
          label={field.label}
          value={<Copyable field={field} isText />}
        />
      </FormGridItem>
    ))}
  </>
);

/** Every field some line has, in the portal's order (a discount or a special base on one only). */
const lineColumnsOf = (
  lines: readonly EArchivePortalLine[]
): EArchivePortalField[] => {
  const columns: EArchivePortalField[] = [];
  for (const { fields } of lines) {
    let place = 0;
    for (const field of fields) {
      const found = columns.findIndex(({ key }) => key === field.key);
      if (found === -1) columns.splice(place, 0, field);
      place = (found === -1 ? place : found) + 1;
    }
  }
  return columns;
};

/**
 * "e-Arşiv portalına aktar": GİB's free e-Arşiv portal takes no file, so the invoice is laid out
 * as the portal's own form, part by part in its order, each value with its copy button; what
 * keeps the invoice from the portal stands first. "Numarayı yaz" goes on to the number the portal
 * gave.
 */
const EArchivePortalDialog = ({
  number,
  load,
  onClose,
  onWriteNumber,
}: {
  readonly number: string;
  readonly load: () => Promise<EArchivePortalSheet>;
  readonly onClose: () => void;
  readonly onWriteNumber: () => void;
}): ReactElement => {
  const texts = useCommercialDocumentTexts();
  const t = texts.portalDialog;
  const { data, error, reload } = useLoad(load, number);
  const writeRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={fillText(t.title, { number })}
      closeLabel={t.close}
      size="document"
      initialFocus={writeRef}
      testId="e-archive-portal"
      footer={
        <>
          <Button
            type="button"
            variant={UIVariant.SECONDARY}
            size={UISize.MEDIUM}
            onClick={onClose}
          >
            {t.close}
          </Button>
          <Button
            type="button"
            ref={writeRef}
            variant={UIVariant.PRIMARY}
            size={UISize.MEDIUM}
            onClick={onWriteNumber}
          >
            {t.writeNumber}
          </Button>
        </>
      }
    >
      {error !== null ? (
        <LoadFailure
          message={sentenceOf(error, texts.invoicePage.loadFailed)}
          onRetry={reload}
        />
      ) : data === null ? null : (
        <FormGrid>
          <FormGridItem span={12}>
            <Alert tone="info" variant="inline">
              {t.help}
            </Alert>
          </FormGridItem>
          {data.issues.length === 0 ? null : (
            <FormGridItem span={12}>
              <Alert tone="warning" title={t.issues}>
                <IssueLines issues={data.issues} />
              </Alert>
            </FormGridItem>
          )}
          {data.invoice.length === 0 ? null : (
            <>
              <Part title={t.invoice} fields={data.invoice} />
              <Part title={t.buyer} fields={data.buyer} />
              <PartTitle title={t.lines} />
              <FormGridItem span={12}>
                <DataTable<EArchivePortalLine>
                  label={t.lines}
                  rows={[...data.lines]}
                  getRowKey={(line) => String(line.position)}
                  columns={lineColumnsOf(data.lines).map(
                    ({ key, label }, index) => ({
                      key,
                      label,
                      isAlwaysVisible: index === 0,
                      render: ({ fields }) => {
                        const field = fields.find((each) => each.key === key);
                        return field === undefined ? (
                          "–"
                        ) : (
                          <Copyable field={field} />
                        );
                      },
                    })
                  )}
                />
              </FormGridItem>
              <Part title={t.totals} fields={data.totals} />
              {data.note === null ? null : (
                <Part
                  title={t.note}
                  fields={[{ key: "note", label: t.note, value: data.note }]}
                />
              )}
            </>
          )}
        </FormGrid>
      )}
    </Modal>
  );
};

/** What could not be read, with the way to try again. */
const LoadFailure = ({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}): ReactElement => {
  const { retry } = useCommercialDocumentTexts().invoicePage;
  return (
    <Alert
      tone="danger"
      action={
        <Button
          type="button"
          variant={UIVariant.SECONDARY}
          size={UISize.MEDIUM}
          onClick={onRetry}
        >
          {retry}
        </Button>
      }
    >
      {message}
    </Alert>
  );
};

export { EArchivePortalDialog, IssueLines, LoadFailure };
