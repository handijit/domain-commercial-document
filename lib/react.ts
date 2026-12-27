// The React entry: the document editor on app-kit's DocumentEditor, its issues and its texts;
// the sales invoice's page and its list's columns.
export {
  CommercialDocumentEditor,
  documentTotals,
} from "./react/document-editor";
export type {
  CommercialDocumentEditorHandle,
  CommercialDocumentEditorProps,
} from "./react/document-editor";
export { DispatchNumberDialog } from "./react/dispatch-number-dialog";
export type { DispatchNumberDialogProps } from "./react/dispatch-number-dialog";
export { useEDocument } from "./react/e-document";
export type { EDocumentNumbers, EDocumentPort } from "./react/e-document";
export { ExemptionDialog, ExemptionField } from "./react/exemption";
export type {
  ExemptionDialogProps,
  ExemptionFieldProps,
} from "./react/exemption";
export { invoiceBadge, invoiceColumns } from "./react/invoice-list";
export type { SalesInvoiceRow } from "./react/invoice-list";
export { IssueList } from "./react/issue-list";
export type { IssueListProps } from "./react/issue-list";
export { SalesInvoicePage } from "./react/sales-invoice-page";
export type {
  SalesInvoiceDialog,
  SalesInvoicePageProps,
  SalesInvoicePort,
} from "./react/sales-invoice-page";
export {
  CommercialDocumentTextsProvider,
  useCommercialDocumentTexts,
} from "./react/texts-context";
export type { CommercialDocumentTextsProviderProps } from "./react/texts-context";
export {
  columnOf,
  EDITOR_COLUMNS,
  useDocumentEditor,
} from "./react/use-document-editor";
export type {
  DocumentEditorOptions,
  DocumentEditorState,
  EditorColumn,
  EditorRow,
} from "./react/use-document-editor";
export { VatSection } from "./react/vat-section";
export type { VatSectionProps } from "./react/vat-section";
