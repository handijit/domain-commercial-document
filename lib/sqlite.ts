// The SQLite entry: the module's table declarations and migration steps (steps of the host's
// chain, on @handijitcom/data's module migration) and the document service over the host's data
// context: drafts, approval, finalization that posts to @handijitcom/domain-party's ledger and
// hands the stock lines to the engine's hook, cancellation by reversal, the chain, the series, the
// dispatch cards; and a program's sales invoices over that service (`createSalesInvoices`). It
// imports no Node module: the connection comes with the data context.
export type { CardApi, CardQuery, DriverApi, VehicleApi } from "./sqlite/cards";
export type { ConvertOptions, UninvoicedQuery } from "./sqlite/chain";
export type { CommercialDocumentServiceOptions } from "./sqlite/context";
export type { EDocumentInput } from "./sqlite/e-document";
export type { DocumentDiscountChange } from "./sqlite/order-discount";
export type { UndeliveredInput, UndeliveredQuery } from "./sqlite/events";
export type { FinalizeOptions } from "./sqlite/finalize";
export type {
  SalesInvoiceCheck,
  SalesInvoiceReturnState,
} from "@handijitcom/domain-commercial-document";
export { documentRecordService } from "./sqlite/document-record";
export type {
  DocumentFilterQuery,
  DocumentRecordFilter,
  DocumentRecordOptions,
  DocumentRecordService,
} from "./sqlite/document-record";
export type {
  RecordFilterValue,
  RecordItem,
  RecordList,
  RecordListQuery,
  RecordRow,
  RecordSave,
} from "./sqlite/record-list";
export { createSalesInvoices } from "./sqlite/sales-invoices";
export type {
  CustomerWord,
  SalesInvoiceCompany,
  SalesInvoiceContact,
  SalesInvoices,
  SalesInvoicesOptions,
} from "./sqlite/sales-invoices";
export {
  COMMERCIAL_DOCUMENT_MODULE,
  COMMERCIAL_DOCUMENT_SCHEMA_SQL,
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  COMMERCIAL_DOCUMENT_SCHEMA_VERSION,
  commercialDocumentSchemaVersion,
  migrateCommercialDocumentSchema,
} from "./sqlite/schema";
export type { MigrateCommercialDocumentOptions } from "./sqlite/schema";
export { documentSearchFilter } from "./sqlite/search";
export type { DocumentSearchFilter } from "./sqlite/search";
export type { SeriesApi } from "./sqlite/series";
export { seriesRecordService } from "./sqlite/series-record";
export type {
  SeriesRecordOptions,
  SeriesRecordService,
} from "./sqlite/series-record";
export { createCommercialDocumentService } from "./sqlite/service";
export type { CommercialDocumentService } from "./sqlite/service";
export type { MovePartyAccount } from "./sqlite/account-merge";
export { COMMERCIAL_DOCUMENT_TABLES } from "./sqlite/tables";
