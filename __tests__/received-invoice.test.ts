import { describe, expect, test } from "vitest";

import {
  eInvoiceXml,
  isCommercialDocumentError,
  readReceivedInvoice,
} from "../lib/index";
import { p, pct, q } from "./support/units";
import { setup } from "./support/world";

const line = (inner: string): string =>
  `<cac:InvoiceLine><cbc:ID>1</cbc:ID>${inner}</cac:InvoiceLine>`;
const invoice = (inner: string, root = "Invoice"): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!-- <Invoice> in a comment is no element -->
<${root} xmlns:cac="a" xmlns:cbc='b'><cbc:IssueDate>2026-12-18</cbc:IssueDate>${inner}</${root}>`;

const refused = (xml: string): boolean => {
  try {
    readReceivedInvoice(xml);
    return false;
  } catch (error) {
    return (
      isCommercialDocumentError(error) &&
      error.details?.["reason"] === "RECEIVED_INVOICE_FILE"
    );
  }
};

describe("readReceivedInvoice", () => {
  test("reads back what eInvoiceXml writes", () => {
    const world = setup();
    const made = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [
        {
          description: "Süt & kaymak <1 L>",
          itemCode: "SUT-1",
          quantity: q(12),
          unitCode: "C62",
          unitPrice: p(40.5),
          discountRates: [pct(10)],
          vatRate: pct(1),
        },
        {
          description: "Beyaz peynir",
          quantity: q(2.25),
          unitCode: "KGM",
          unitPrice: p(200),
          vatRate: pct(20),
        },
      ],
    });
    const document = world.service.finalize(made.id, made.version);
    const { xml } = eInvoiceXml(document, {
      supplier: {
        name: "Toptan Gıda",
        legalName: "Toptan Gıda A.Ş.",
        taxNumber: "1234567890",
        taxOffice: "Kadıköy",
        address: "Hal Cad. 1",
        district: "Kadıköy",
        city: "İstanbul",
        postalCode: "34710",
        phone: "0216 123 45 67",
        email: "info@example.com",
      },
      buyer: {
        eInvoice: false,
        party: {
          name: "Ali Veli",
          address: "Atatürk Mah.",
          district: "Çankaya",
          city: "Ankara",
        },
        firstName: "Ali",
        lastName: "Veli",
      },
    });
    const read = readReceivedInvoice(`\uFEFF${xml}`);
    expect(read).toMatchObject({
      number: document.number,
      uuid: document.id.toUpperCase(),
      date: "2026-12-18",
      scenario: "EARSIVFATURA",
      invoiceKind: "SATIS",
      currency: "TRY",
      supplier: {
        name: "Toptan Gıda A.Ş.",
        taxNumber: "1234567890",
        taxOffice: "Kadıköy",
      },
      totals: {
        base: 88_740,
        vat: 9437,
        payable: document.totals.payable,
      },
    });
    expect(read.lines).toEqual([
      {
        name: "Süt & kaymak <1 L>",
        sellerCode: "SUT-1",
        buyerCode: null,
        manufacturerCode: null,
        gtin: null,
        quantity: q(12),
        unitCode: "C62",
        unitPrice: p(40.5),
        discountAmount: 4860,
        amount: 43_740,
        vatRate: pct(1),
      },
      expect.objectContaining({
        name: "Beyaz peynir",
        quantity: q(2.25),
        amount: 45_000,
        vatRate: pct(20),
      }),
    ]);
  });

  test("reads a sparse file of another integrator, a person as the supplier", () => {
    expect(
      readReceivedInvoice(
        invoice(
          `<cac:AccountingSupplierParty><cac:Party>
             <cac:PartyIdentification><cbc:ID>x</cbc:ID></cac:PartyIdentification>
             <cac:PartyIdentification><cbc:ID schemeID='TCKN'>11111111110</cbc:ID></cac:PartyIdentification>
             <cac:Person><cbc:FirstName>Ay&#351;e</cbc:FirstName><cbc:FamilyName>Ko&#xE7;</cbc:FamilyName></cac:Person>
           </cac:Party></cac:AccountingSupplierParty>
           <ext:Empty a="1>2"/>${line(
             `<cac:Item><cbc:Name><![CDATA[Ekmek <250 g>]]> &unknown; &#x110000;</cbc:Name>
              <cac:StandardItemIdentification><cbc:ID>8690000000012</cbc:ID></cac:StandardItemIdentification></cac:Item>`
           )}`
        )
      )
    ).toMatchObject({
      currency: "TRY",
      supplier: { name: "Ayşe Koç", taxNumber: "11111111110", taxOffice: null },
      lines: [
        {
          name: "Ekmek <250 g> &unknown; &#x110000;",
          gtin: "8690000000012",
          quantity: 0,
          unitCode: null,
          vatRate: 0,
        },
      ],
      totals: { base: 0, vat: 0, payable: 0 },
    });
  });

  test("a file without a supplier's number still reads", () => {
    expect(readReceivedInvoice(invoice(line(""))).supplier).toEqual({
      name: "",
      taxNumber: null,
      taxOffice: null,
    });
  });

  test.each([
    ["no markup", "hello"],
    ["another document", invoice(line(""), "DespatchAdvice")],
    ["no lines", invoice("")],
    ["no day", `<Invoice>${line("")}</Invoice>`],
    ["an element left open", `<Invoice>${line("")}`],
    ["elements crossed", "<Invoice><a><b></a></b></Invoice>"],
    ["a closing tag alone", "</Invoice>"],
    [
      "a document type",
      `<!DOCTYPE Invoice [<!ENTITY x "y">]>${invoice(line(""))}`,
    ],
  ])("refuses %s", (_, xml) => {
    expect(refused(xml)).toBe(true);
  });
});
