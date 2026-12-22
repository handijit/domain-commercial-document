import {
  asKurus,
  asPct2,
  asPrice4,
  asQty4,
  parseDecimalText,
} from "@handijitcom/decimal";

import type {
  ReceivedInvoice,
  ReceivedInvoiceLine,
} from "../../types/e-invoice";
import { commercialDocumentError } from "../errors";
import { COMMERCIAL_DOCUMENT_TEXTS } from "../texts";
import type { CommercialDocumentTexts } from "../texts";
import { childAt, childrenOf, readXml, textAt } from "./xml-reader";
import type { XmlElement } from "./xml-reader";

/** An XML decimal ("1250.5") at a scale; 0 when it is missing or not a number. */
const numberAt = (
  element: XmlElement | undefined,
  scale: number,
  ...path: readonly string[]
): number => parseDecimalText(textAt(element, ...path), scale)?.value ?? 0;

const orNull = (text: string): string | null => (text === "" ? null : text);

/** The party's identifier under one of GİB's schemes (`VKN`, `TCKN`). */
const identifierOf = (party: XmlElement | undefined): string | null =>
  childrenOf(party, "PartyIdentification")
    .map((each) => childAt(each, "ID"))
    .find((id) => ["VKN", "TCKN"].includes(id?.attributes["schemeID"] ?? ""))
    ?.text.trim() ?? null;

const lineOf = (line: XmlElement): ReceivedInvoiceLine => {
  const item = childAt(line, "Item");
  const quantity = childAt(line, "InvoicedQuantity");
  const taxes = childAt(line, "TaxTotal");
  const vat = childrenOf(taxes, "TaxSubtotal").find(
    (each) => textAt(each, "TaxCategory", "TaxScheme", "TaxTypeCode") === "0015"
  );
  return {
    name: textAt(item, "Name"),
    sellerCode: orNull(textAt(item, "SellersItemIdentification", "ID")),
    buyerCode: orNull(textAt(item, "BuyersItemIdentification", "ID")),
    manufacturerCode: orNull(
      textAt(item, "ManufacturersItemIdentification", "ID")
    ),
    gtin: orNull(textAt(item, "StandardItemIdentification", "ID")),
    quantity: asQty4(numberAt(line, 4, "InvoicedQuantity")),
    unitCode: quantity?.attributes["unitCode"] ?? null,
    unitPrice: asPrice4(numberAt(line, 4, "Price", "PriceAmount")),
    discountAmount: asKurus(
      childrenOf(line, "AllowanceCharge")
        .filter((each) => textAt(each, "ChargeIndicator") === "false")
        .reduce((sum, each) => sum + numberAt(each, 2, "Amount"), 0)
    ),
    amount: asKurus(numberAt(line, 2, "LineExtensionAmount")),
    vatRate: asPct2(numberAt(vat, 2, "Percent")),
  };
};

/**
 * A received e-invoice's UBL-TR file (e-Fatura or e-Arşiv, from any integrator) as what a purchase
 * invoice is drafted from: the supplier, the number, the day, and each line with the codes an item
 * is matched by. Amounts are the file's own, prices without VAT as UBL has them. A text that is not
 * such a file is `INVALID` with `details.reason` `RECEIVED_INVOICE_FILE`. The signature is not
 * checked: that is the integrator's.
 */
const readReceivedInvoice = (
  xml: string,
  {
    texts = COMMERCIAL_DOCUMENT_TEXTS,
  }: { readonly texts?: CommercialDocumentTexts } = {}
): ReceivedInvoice => {
  // A file saved with a byte order mark still starts with its declaration.
  const root = readXml(xml.replace(/^\uFEFF/, ""));
  const lines = childrenOf(root ?? undefined, "InvoiceLine");
  const date = textAt(root ?? undefined, "IssueDate");
  if (
    root?.name !== "Invoice" ||
    lines.length === 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date)
  )
    throw commercialDocumentError(texts, "RECEIVED_INVOICE_FILE");
  const party = childAt(root, "AccountingSupplierParty", "Party");
  const person = childAt(party, "Person");
  const totals = childAt(root, "LegalMonetaryTotal");
  return {
    number: textAt(root, "ID"),
    uuid: textAt(root, "UUID"),
    date,
    scenario: textAt(root, "ProfileID"),
    invoiceKind: textAt(root, "InvoiceTypeCode"),
    currency: orNull(textAt(root, "DocumentCurrencyCode")) ?? "TRY",
    supplier: {
      name:
        orNull(textAt(party, "PartyName", "Name")) ??
        `${textAt(person, "FirstName")} ${textAt(person, "FamilyName")}`.trim(),
      taxNumber: identifierOf(party),
      taxOffice: orNull(textAt(party, "PartyTaxScheme", "TaxScheme", "Name")),
    },
    lines: lines.map(lineOf),
    totals: {
      base: asKurus(numberAt(totals, 2, "TaxExclusiveAmount")),
      vat: asKurus(
        childrenOf(root, "TaxTotal").reduce(
          (sum, each) => sum + numberAt(each, 2, "TaxAmount"),
          0
        )
      ),
      payable: asKurus(numberAt(totals, 2, "PayableAmount")),
    },
  };
};

export { readReceivedInvoice };
