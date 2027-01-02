import { formatDay, formatMoney } from "@handijitcom/app-kit";
import { Reference } from "@handijitcom/app-kit/react";
import {
  COMMERCIAL_DOCUMENT_TEXTS,
  SALES_INVOICE_TYPES,
} from "@handijitcom/domain-commercial-document";
import type {
  CommercialDocumentTexts,
  DocumentRecordRow,
  DocumentStatus,
  RelatedInvoice,
  SalesInvoiceReturnState,
} from "@handijitcom/domain-commercial-document";
import { StatusBadge } from "@handijitcom/ui";
import type { DataTableColumn, StatusTone } from "@handijitcom/ui";

/** A sales invoice or its return as the list and the page read it (`documentRecordService`'s row). */
type SalesInvoiceRow = Pick<
  DocumentRecordRow,
  | "id"
  | "document_type"
  | "number"
  | "date"
  | "due_date"
  | "account"
  | "party_name"
  | "status"
  | "currency"
  | "subtotal"
  | "vat_total"
  | "withholding_total"
  | "payable"
  | "open_amount"
  | "note"
  | "e_document_number"
> & {
  /** The taxes beside VAT, by name (`documentRecordService` gives them). */
  readonly other_taxes?: DocumentRecordRow["other_taxes"];
  /** How much of it was given back (`documentRecordService` gives it). */
  readonly return_state?: SalesInvoiceReturnState;
  /** Its returns, or the invoices a return gives back (`related`); the page links them. */
  readonly related?: readonly RelatedInvoice[];
  /** Its lines (`documentRecordService` gives them for the open one); the page lists them. */
  readonly lines?: DocumentRecordRow["lines"];
  /** The lines' total and the discounts before the subtotal (`documentRecordService` gives them). */
  readonly before_discount?: DocumentRecordRow["before_discount"];
  /** Its lines without VAT (`documentRecordService` gives them for the open one). */
  readonly untaxed?: DocumentRecordRow["untaxed"];
};

const isReturn = (row: Pick<SalesInvoiceRow, "document_type">): boolean =>
  row.document_type === SALES_INVOICE_TYPES[1];

/** Its number, or which draft it is: a return's is told from an invoice's. */
const numberOf = (
  row: Pick<SalesInvoiceRow, "document_type" | "number">,
  { invoicePage }: CommercialDocumentTexts
): string =>
  row.number ?? (isReturn(row) ? invoicePage.returnDraft : invoicePage.draft);

/** The states before an invoice is issued, and those that end it; the rest its money says. */
const STATUS_TONES: Partial<Record<DocumentStatus, StatusTone>> = {
  draft: "neutral",
  needs_fix: "danger",
  pending_approval: "warning",
  approved: "info",
  cancelled: "neutral",
  rejected: "danger",
};

/** Whether the invoice is issued and stands: neither a draft nor cancelled or rejected. */
const isIssued = (row: Pick<SalesInvoiceRow, "status">): boolean =>
  STATUS_TONES[row.status] === undefined;

/**
 * An invoice's state for its badge: a draft's or a cancelled one's own; an issued one's by what
 * was given back, then by its money (open, partly paid, paid).
 */
const invoiceBadge = (
  row: Pick<
    SalesInvoiceRow,
    "document_type" | "status" | "payable" | "open_amount" | "return_state"
  >,
  texts: CommercialDocumentTexts = COMMERCIAL_DOCUMENT_TEXTS
): { readonly label: string; readonly tone: StatusTone } => {
  const own = STATUS_TONES[row.status];
  if (own !== undefined)
    return { label: texts.statuses[row.status], tone: own };
  const t = texts.invoiceStatuses;
  if (isReturn(row)) return { label: t.returnInvoice, tone: "neutral" };
  if (row.return_state === "full")
    return { label: t.returned, tone: "neutral" };
  if (row.return_state === "partial")
    return { label: t.partlyReturned, tone: "warning" };
  if (row.open_amount === 0) return { label: t.paid, tone: "success" };
  return row.open_amount !== null && row.open_amount < row.payable
    ? { label: t.partlyPaid, tone: "warning" }
    : { label: t.issued, tone: "info" };
};

/**
 * The columns of an invoice list (ui's `DataTable`, app-kit's `ListPage`), each keyed by its
 * record field, so a click on its heading is the list's `sort.field`. `onOpenParty` makes the
 * customer's name a link; `eInvoice: false` leaves the e-document's number out, and so do `rows`
 * (those on the screen) of which none has one.
 */
const invoiceColumns = <Row extends SalesInvoiceRow>({
  onOpenParty,
  eInvoice = true,
  rows,
  texts = COMMERCIAL_DOCUMENT_TEXTS,
}: {
  readonly onOpenParty?: (account: string) => void;
  readonly eInvoice?: boolean;
  readonly rows?: readonly Pick<Row, "e_document_number">[];
  readonly texts?: CommercialDocumentTexts;
} = {}): DataTableColumn<Row>[] => {
  const { fields, invoicePage } = texts;
  return [
    {
      key: "number",
      label: invoicePage.number,
      isAlwaysVisible: true,
      isSortable: true,
      render: (row) => numberOf(row, texts),
    },
    ...(eInvoice &&
    (rows === undefined || rows.some((row) => Boolean(row.e_document_number)))
      ? [
          {
            key: "e_document_number",
            label: fields.e_document_number,
            isSortable: true,
            render: (row: Row) => row.e_document_number ?? "–",
          },
        ]
      : []),
    {
      key: "date",
      label: fields.date,
      isSortable: true,
      render: (row) => formatDay(row.date),
    },
    {
      // A long name takes a second line: the amounts after it stay in sight at 1280 pixels.
      key: "party_name",
      isWrapped: true,
      label: fields.party_name,
      isSortable: true,
      render: (row) => (
        <Reference text={row.party_name} onOpen={partyLink(row, onOpenParty)} />
      ),
    },
    {
      key: "status",
      label: fields.status,
      isSortable: true,
      render: (row) => {
        const { label, tone } = invoiceBadge(row, texts);
        return <StatusBadge tone={tone}>{label}</StatusBadge>;
      },
    },
    {
      key: "payable",
      label: fields.payable,
      isMoney: true,
      readOnly: "computed",
      isSortable: true,
      render: (row) => formatMoney(row.payable, row.currency),
    },
    {
      key: "open_amount",
      label: fields.open_amount,
      isMoney: true,
      readOnly: "computed",
      isAlwaysVisible: true,
      isSortable: true,
      render: (row) => formatMoney(row.open_amount, row.currency),
    },
  ];
};

/** What opens the customer's card, when the invoice has one and the program shows it. */
const partyLink = (
  { account }: Pick<SalesInvoiceRow, "account">,
  onOpenParty: ((account: string) => void) | undefined
): (() => void) | undefined =>
  account === null || onOpenParty === undefined
    ? undefined
    : () => {
        onOpenParty(account);
      };

export {
  invoiceBadge,
  invoiceColumns,
  isIssued,
  isReturn,
  numberOf,
  partyLink,
};
export type { SalesInvoiceRow };
