import type { DocumentStatus } from "../../types/model";
import { COMMERCIAL_DOCUMENT_TEXTS } from "../texts";
import type { CommercialDocumentTexts } from "../texts";
import { SALES_INVOICE_TYPES } from "../types";

// The fields of a document's and a number series' record (`/sqlite`'s `documentRecordService` and
// `seriesRecordService`) as `@handijitcom/engine-kit`'s `defineRecord` takes them. An engine
// spreads them, says any of them in its own words and adds its own beside them. Plain data: this
// package does not depend on engine-kit.

/** A document type a record's choice offers; its label may be an engine's term. */
type DocumentTypeOption<Label = string> = {
  readonly value: string;
  readonly label: Label;
};

/** An amount of the document, in the document's own currency. */
const amount = <L extends string>(label: L) =>
  ({
    kind: "number",
    label,
    scale: "kurus",
    currency: { field: "currency" },
    readOnly: true,
  }) as const;

const buildDocumentFields = ({
  account = "account",
  types = SALES_INVOICE_TYPES,
  texts = COMMERCIAL_DOCUMENT_TEXTS,
}: {
  readonly account?: string;
  readonly types?: readonly string[];
  readonly texts?: CommercialDocumentTexts;
} = {}) => {
  const { fields: label, statuses } = texts;
  return {
    number: { kind: "text", label: label.number, readOnly: true },
    document_type: {
      kind: "choice",
      label: label.document_type,
      readOnly: true,
      options: typeOptions(types, texts),
    },
    date: { kind: "date", label: label.date, required: true },
    due_date: { kind: "date", label: label.due_date },
    account: {
      kind: "ref",
      label: label.account,
      record: account,
      display: "name",
      table: "party_account",
      readOnly: true,
    },
    party_name: {
      kind: "text",
      label: label.party_name,
      readOnly: true,
      search: true,
    },
    status: {
      kind: "choice",
      label: label.status,
      readOnly: true,
      options: (Object.keys(statuses) as DocumentStatus[]).map((value) => ({
        value,
        label: statuses[value],
      })),
    },
    currency: { kind: "text", label: label.currency, readOnly: true },
    subtotal: amount(label.subtotal),
    vat_total: amount(label.vat_total),
    other_tax_total: amount(label.other_tax_total),
    other_tax_text: {
      kind: "text",
      label: label.other_tax_text,
      readOnly: true,
    },
    withholding_total: amount(label.withholding_total),
    payable: amount(label.payable),
    open_amount: amount(label.open_amount),
    note: { kind: "text", label: label.note, multiline: true },
    e_document_number: {
      kind: "text",
      label: label.e_document_number,
      readOnly: true,
    },
    e_document_uuid: {
      kind: "text",
      label: label.e_document_uuid,
      readOnly: true,
    },
    finalized_at: {
      kind: "instant",
      label: label.finalized_at,
      readOnly: true,
    },
  } as const;
};

const buildSeriesFields = <Label = string>({
  types,
  texts = COMMERCIAL_DOCUMENT_TEXTS,
}: {
  readonly types: readonly (string | DocumentTypeOption<Label>)[];
  readonly texts?: CommercialDocumentTexts;
}) => {
  const { fields: label } = texts;
  const options = types.map((type) =>
    typeof type === "string"
      ? (typeOptions([type], texts)[0] as DocumentTypeOption)
      : type
  );
  return {
    prefix: {
      kind: "text",
      label: label.prefix,
      required: true,
      search: true,
      maxLength: 3,
    },
    name: { kind: "text", label: label.name, required: true, search: true },
    document_type: {
      kind: "choice",
      label: label.document_type,
      required: true,
      default: options[0]?.value ?? "",
      options,
    },
    is_default: { kind: "boolean", label: label.is_default },
    /** Numbers the invoices of registered e-Fatura users (`createSalesInvoices`'s `issue`). */
    is_e_invoice: { kind: "boolean", label: label.is_e_invoice },
    is_active: { kind: "boolean", label: label.is_active, default: true },
  } as const;
};

const typeOptions = (
  types: readonly string[],
  texts: CommercialDocumentTexts
): DocumentTypeOption[] =>
  types.map((value) => ({ value, label: texts.types[value] ?? value }));

type DocumentFieldsOptions = NonNullable<
  Parameters<typeof buildDocumentFields>[0]
>;
type DocumentFields = ReturnType<typeof buildDocumentFields>;
type SeriesFieldsOptions<Label = string> = Parameters<
  typeof buildSeriesFields<Label>
>[0];
type SeriesFields<Label = string> = ReturnType<typeof buildSeriesFields<Label>>;

/**
 * The fields of a document's record: a draft's day, due day and note are written, the rest is
 * the package's. `account` names the record of a party's account in the engine (default
 * `account`); `types` are the document types its list holds (default a sales invoice and its
 * return).
 */
const documentFields = (options?: DocumentFieldsOptions): DocumentFields =>
  buildDocumentFields(options);

/**
 * The fields of a number series' record. `types` are the document types a series may number, the
 * first a new one's; an engine that names a type in its own words gives `{ value, label }`.
 */
const seriesFields = <Label = string>(
  options: SeriesFieldsOptions<Label>
): SeriesFields<Label> => buildSeriesFields(options);

export type { DocumentFields, DocumentTypeOption, SeriesFields };
export { documentFields, seriesFields };
