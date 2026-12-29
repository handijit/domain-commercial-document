import { describe, expect, test } from "vitest";

import * as pure from "../lib/index";
import * as react from "../lib/react";
import * as sqlite from "../lib/sqlite";

// The public surface of every entry, name for name (NPM_PACKAGE.md section 12): a name missing
// or added here is a breaking change or a new feature, never an accident.

const PURE_EXPORTS = [
  "BUILT_IN_DOCUMENT_TYPES",
  "COMMERCIAL_DOCUMENT_RECORD_TYPES",
  "COMMERCIAL_DOCUMENT_REFUSAL_CODES",
  "COMMERCIAL_DOCUMENT_TEMPLATE_KEYS",
  "COMMERCIAL_DOCUMENT_TEXTS",
  "CommercialDocumentError",
  "EXEMPTION_FIELD",
  "EXEMPTION_OPTIONS",
  "MAX_RUNNING_NUMBER",
  "SALES_INVOICE_TYPES",
  "breakdownRows",
  "calculateCommercialDocument",
  "cardlessVat",
  "carriedShares",
  "commercialDocumentError",
  "commercialDocumentLiveData",
  "commercialDocumentPaper",
  "commercialDocumentPrintData",
  "commercialDocumentTemplates",
  "compareRevisions",
  "createTypeRegistry",
  "defineDocumentType",
  "dispatchNumberOf",
  "documentFields",
  "documentRecordLines",
  "eArchivePortalSheet",
  "eInvoiceIssues",
  "eInvoiceXml",
  "effectiveOption",
  "formatDocumentNumber",
  "goodsPaper",
  "goodsSums",
  "hasCard",
  "isCommercialDocumentError",
  "isDocumentNumber",
  "isExemption",
  "isOrdinary",
  "isSeriesPrefix",
  "layoutOf",
  "limitFieldOf",
  "lineVatBase",
  "liveVatCorrections",
  "mergeCommercialDocumentTexts",
  "otherTaxesOf",
  "parseDocumentNumber",
  "progressFieldsOf",
  "readReceivedInvoice",
  "remainingOf",
  "resolveState",
  "seriesFields",
  "stockLinesOf",
  "storedRate",
  "takesSupplierVat",
  "untaxedLines",
  "validateDocument",
  "vatChoiceOf",
  "vatRatesOn",
  "withCardlessRate",
  "withExemption",
  "withSupplierVat",
  "withVatAmount",
  "withVatRate",
  "withWithholding",
];

const SQLITE_EXPORTS = [
  "COMMERCIAL_DOCUMENT_MODULE",
  "COMMERCIAL_DOCUMENT_SCHEMA_SQL",
  "COMMERCIAL_DOCUMENT_SCHEMA_STEPS",
  "COMMERCIAL_DOCUMENT_SCHEMA_VERSION",
  "COMMERCIAL_DOCUMENT_TABLES",
  "commercialDocumentSchemaVersion",
  "createCommercialDocumentService",
  "createSalesInvoices",
  "documentRecordService",
  "documentSearchFilter",
  "migrateCommercialDocumentSchema",
  "seriesRecordService",
];

const REACT_EXPORTS = [
  "CommercialDocumentEditor",
  "CommercialDocumentTextsProvider",
  "DispatchNumberDialog",
  "EDITOR_COLUMNS",
  "ExemptionDialog",
  "ExemptionField",
  "IssueList",
  "SalesInvoicePage",
  "VatSection",
  "columnOf",
  "documentTotals",
  "invoiceBadge",
  "invoiceColumns",
  "useCommercialDocumentTexts",
  "useDocumentEditor",
  "useEDocument",
];

describe("the public surface", () => {
  test.each([
    ["@handijitcom/domain-commercial-document", pure, PURE_EXPORTS],
    ["@handijitcom/domain-commercial-document/sqlite", sqlite, SQLITE_EXPORTS],
    ["@handijitcom/domain-commercial-document/react", react, REACT_EXPORTS],
  ])("%s exports exactly its names", (_name, entry, names) => {
    expect(Object.keys(entry).sort()).toEqual(names);
  });
});
