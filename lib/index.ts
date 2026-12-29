// The pure entry: the document types, the 16-character numbers, the calculation (every amount
// from `@handijitcom/domain-tax`'s one `calculateDocument`), the validation, the chain's rules, the
// state of a document, revision comparison, the e-invoice file (GİB's UBL-TR), the refusals, the
// texts and the printed layouts for `@handijitcom/doc-template`. It holds no tables and no Node module, so it loads in Electron's
// main process, the data process, a renderer and a worker alike. This file holds no logic.
export { breakdownRows, otherTaxesOf } from "./shared/breakdown";
export type {
  BreakdownLabels,
  BreakdownRow,
  BreakdownSource,
} from "./shared/breakdown";
export {
  calculateCommercialDocument,
  effectiveOption,
  lineVatBase,
  storedRate,
  validateDocument,
} from "./shared/calculate";
export type {
  CalculationInput,
  DocumentCalculation,
  OptionCalculation,
  ValidationInput,
  VatBaseLine,
} from "./shared/calculate";
export { goodsPaper, goodsSums } from "./shared/goods";
export type {
  GoodsLineInput,
  GoodsPaperInput,
  GoodsSums,
} from "./shared/goods";
export {
  carriedShares,
  limitFieldOf,
  progressFieldsOf,
  remainingOf,
  resolveState,
  stockLinesOf,
} from "./shared/chain";
export type { ProgressField, StateFacts, StockPlanLine } from "./shared/chain";
export { compareRevisions } from "./shared/compare";
export type { ComparedLine } from "./shared/compare";
export { takesSupplierVat } from "./shared/vat-corrections";
export {
  cardlessVat,
  hasCard,
  isOrdinary,
  liveVatCorrections,
  vatChoiceOf,
  vatRatesOn,
  withCardlessRate,
  withExemption,
  withSupplierVat,
  withVatAmount,
  withVatRate,
  withWithholding,
} from "./shared/vat-end";
export type { LineChoice, VatChoice, VatEndOptions } from "./shared/vat-end";
export {
  EXEMPTION_FIELD,
  EXEMPTION_OPTIONS,
  isExemption,
  untaxedLines,
} from "./shared/exemption";
export type { VatLine } from "./shared/exemption";
export { documentRecordLines } from "./shared/record-lines";
export { eInvoiceIssues, eInvoiceXml } from "./shared/e-invoice/e-invoice";
export { readReceivedInvoice } from "./shared/e-invoice/received-invoice";
export { eArchivePortalSheet } from "./shared/e-invoice/e-archive-portal";
export {
  COMMERCIAL_DOCUMENT_REFUSAL_CODES,
  CommercialDocumentError,
  commercialDocumentError,
  isCommercialDocumentError,
} from "./shared/errors";
export type {
  CommercialDocumentErrorCode,
  CommercialDocumentRefusal,
} from "./shared/errors";
export {
  formatDocumentNumber,
  isDocumentNumber,
  isSeriesPrefix,
  MAX_RUNNING_NUMBER,
  parseDocumentNumber,
} from "./shared/numbers";
export {
  commercialDocumentLiveData,
  commercialDocumentPaper,
  dispatchNumberOf,
  commercialDocumentPrintData,
} from "./shared/print/document-data";
export type {
  CommercialDocumentLiveData,
  CommercialDocumentPrintData,
  PrintAbout,
  PrintDataOptions,
  PrintLine,
  PrintTax,
} from "./shared/print/document-data";
export {
  COMMERCIAL_DOCUMENT_TEMPLATE_KEYS,
  commercialDocumentTemplates,
  layoutOf,
} from "./shared/print/templates";
export type {
  CommercialDocumentLayout,
  CommercialDocumentTemplateOptions,
} from "./shared/print/templates";
export { documentFields, seriesFields } from "./shared/records/document-fields";
export type {
  DocumentFields,
  DocumentTypeOption,
  SeriesFields,
} from "./shared/records/document-fields";
export { COMMERCIAL_DOCUMENT_RECORD_TYPES } from "./shared/record-types";
export {
  COMMERCIAL_DOCUMENT_TEXTS,
  mergeCommercialDocumentTexts,
} from "./shared/texts";
export type {
  CommercialDocumentTextOverrides,
  CommercialDocumentTexts,
} from "./shared/texts";
export {
  BUILT_IN_DOCUMENT_TYPES,
  createTypeRegistry,
  defineDocumentType,
  SALES_INVOICE_TYPES,
} from "./shared/types";
export type { DocumentTypeRegistry } from "./shared/types";
export type {
  EInvoiceBuyer,
  EInvoiceFile,
  EArchivePortalField,
  EArchivePortalLine,
  EArchivePortalOptions,
  EArchivePortalSheet,
  EInvoiceIssue,
  EInvoiceIssueCode,
  EInvoiceOptions,
  EInvoiceProfile,
  EInvoiceReturned,
  EInvoiceSupplier,
  EInvoiceType,
  ReceivedInvoice,
  ReceivedInvoiceLine,
} from "./types/e-invoice";
export type {
  CommercialDocumentEvent,
  CommercialDocumentEventType,
} from "./types/events";
export type {
  AccountEffect,
  BaseTotals,
  ClosedBy,
  CommercialDocument,
  DocumentDirection,
  CarriedDiscount,
  DocumentDiscount,
  DocumentEventKind,
  DocumentEventRecord,
  DocumentIssue,
  DocumentIssueCode,
  DocumentLine,
  DocumentLink,
  DocumentQuery,
  DocumentRole,
  DocumentSortKey,
  DocumentStatus,
  DocumentSummary,
  DocumentTotals,
  DocumentTypeDefinition,
  DocumentTypeInput,
  DraftInput,
  DraftPatch,
  Driver,
  FixIssue,
  HoldReason,
  InternetSale,
  InternetSaleInput,
  ItemInfo,
  ItemSource,
  LineInclusion,
  LineInput,
  DocumentProgress,
  LineProgress,
  LinkKind,
  NumberedBy,
  Party,
  PartyInput,
  QuoteDecision,
  QuoteOption,
  QuoteOptionInput,
  QuoteOutcome,
  PriceBasis,
  RecordRef,
  RemainingLine,
  RevisionComparison,
  RevisionLineChange,
  Series,
  SeriesInput,
  Shipment,
  StockEffect,
  StockLine,
  StoredStatus,
  UndeliveredLine,
  UninvoicedDispatch,
  VatCorrection,
  Vehicle,
} from "./types/model";
export type {
  DocumentRecordLine,
  DocumentRecordRow,
  RelatedInvoice,
  SalesInvoiceCheck,
  SalesInvoiceReturnState,
  UntaxedLines,
} from "./types/records";
