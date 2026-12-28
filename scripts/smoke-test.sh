#!/bin/sh
# The gate measures the source; this measures the tarball a consumer installs. It packs the built
# package, installs the tarball into an empty project with its peers, loads every entry by its
# published name as an ES module and as CommonJS, and runs real work through each: an invoice
# made final on a migrated file and posted to domain-party's ledger, its printed layout rendered
# through doc-template, and the editor drawn on the server. Run it after `npm run build`.
# Network access is needed for the peers.
set -e

ROOT="$(pwd)"
TARBALL="$ROOT/$(npm pack --silent | tail -n 1)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"; rm -f "$TARBALL"' EXIT
cd "$WORK"
npm init -y >/dev/null
npx --prefix "$ROOT" handijit-smoke-install "$ROOT" --tarball "$TARBALL" @handijitcom/app-kit \
  @handijitcom/data @handijitcom/date @handijitcom/decimal @handijitcom/tr @handijitcom/tr-codes \
  @handijitcom/domain-tax @handijitcom/domain-party @handijitcom/doc-template \
  @handijitcom/document-theme @handijitcom/ui react react-dom react-bootstrap-icons

test -f node_modules/@handijitcom/domain-commercial-document/build/styles.css

cat > esm.mjs <<'JS'
import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { renderDocument } from "@handijitcom/doc-template";
import { createPartyStore, migratePartySchema } from "@handijitcom/domain-party/sqlite";
import { commercialDocumentPrintData, commercialDocumentTemplates, eInvoiceXml, isCommercialDocumentError, layoutOf } from "@handijitcom/domain-commercial-document";
import { createCommercialDocumentService, migrateCommercialDocumentSchema } from "@handijitcom/domain-commercial-document/sqlite";

const db = new DatabaseSync(":memory:");
migrateDataTables(db);
migratePartySchema(db);
migrateCommercialDocumentSchema(db);
const data = createDataContext(db);
const party = createPartyStore(data);
const account = party.accounts.ensure(party.contacts.save({ kind: "customer", name: "Ada Gıda" }).id).id;
const service = createCommercialDocumentService(data, { ledger: party.ledger });
service.series.create({ prefix: "SFT", name: "Satış", documentType: "sales_invoice", isDefault: true });
const draft = service.createDraft({ type: "sales_invoice", date: "2026-11-10", accountId: account, party: { name: "Ada Gıda" },
  lines: [{ description: "Vida", quantity: 20_000, unitCode: "C62", unitPrice: 1_255_000, vatRate: 2000 }] });
const invoice = service.finalize(draft.id, draft.version);
if (invoice.number !== "SFT2026000000001" || invoice.totals.payable !== 30_120 || party.ledger.balance(account).balance !== 30_120)
  throw new Error("ESM: the sqlite entry is broken");
const page = renderDocument(commercialDocumentTemplates()[layoutOf(invoice.role)].source,
  commercialDocumentPrintData(invoice, { company: { name: "Han Ticaret" } }), { title: "Fatura", stylesheet: "" });
if (!page.html.includes("SFT2026000000001")) throw new Error("ESM: the printed layout is broken");
const file = eInvoiceXml(invoice, {
  supplier: { name: "Han Ticaret", taxNumber: "1234567890", taxOffice: "Pendik", address: null, district: "Pendik", city: "İstanbul" },
  buyer: { eInvoice: false, party: { name: "Ada Gıda", district: "Tuzla", city: "İstanbul" }, firstName: "Ada", lastName: "Gıda" },
});
if (file.fileName !== "SFT2026000000001.xml" || !file.xml.includes("<cbc:ProfileID>EARSIVFATURA</cbc:ProfileID>"))
  throw new Error("ESM: the e-invoice file is broken");
try {
  service.removeDraft(invoice.id, invoice.version);
  throw new Error("ESM: a final document went");
} catch (error) {
  if (!isCommercialDocumentError(error) || error.details.reason !== "NOT_DRAFT") throw error;
}
console.log("@handijitcom/domain-commercial-document, /sqlite: ESM OK");
JS

cat > cjs.cjs <<'JS'
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { AppKitProvider } = require("@handijitcom/app-kit/react");
const { COMMERCIAL_DOCUMENT_TEXTS, calculateCommercialDocument } = require("@handijitcom/domain-commercial-document");
const { COMMERCIAL_DOCUMENT_SCHEMA_VERSION } = require("@handijitcom/domain-commercial-document/sqlite");
const { CommercialDocumentEditor } = require("@handijitcom/domain-commercial-document/react");

const value = { type: "quote", date: "2026-11-10", lines: [{ description: "Vida", quantity: 10_000, unitPrice: 1_000_000, vatRate: 2000 }] };
if (calculateCommercialDocument(value).totals.grandTotal !== 12_000 || COMMERCIAL_DOCUMENT_TEXTS.types.quote !== "Teklif")
  throw new Error("CJS: the pure entry is broken");
if (COMMERCIAL_DOCUMENT_SCHEMA_VERSION !== 10) throw new Error("CJS: the sqlite entry is broken");
const html = renderToStaticMarkup(createElement(AppKitProvider, null,
  createElement(CommercialDocumentEditor, { value, onChange: () => undefined, type: null })));
if (!html.includes("Vida")) throw new Error("CJS: the react entry is broken");
console.log("@handijitcom/domain-commercial-document, /sqlite, /react: CJS OK");
JS

node esm.mjs
node cjs.cjs
