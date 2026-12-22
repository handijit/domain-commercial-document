import { describe, expect, test } from "vitest";

import {
  calculateCommercialDocument,
  eInvoiceXml,
  isCommercialDocumentError,
  readReceivedInvoice,
} from "../lib/index";
import { p, pct, q, tl } from "./support/units";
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
        otherTaxes: [],
        withholding: 0,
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
        specialVatBase: null,
        otv: null,
        otherTaxes: [],
        withholding: null,
      },
      expect.objectContaining({
        name: "Beyaz peynir",
        quantity: q(2.25),
        amount: 45_000,
        vatRate: pct(20),
      }),
    ]);
  });

  test("reads what VAT is taken on when it is not the whole line (özel matrah)", () => {
    const read = (base: string) =>
      readReceivedInvoice(
        invoice(
          line(
            `<cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount>10000</cbc:LineExtensionAmount>
             <cac:TaxTotal><cac:TaxSubtotal>${base}<cbc:TaxAmount>200</cbc:TaxAmount><cbc:Percent>20</cbc:Percent>
             <cac:TaxCategory><cac:TaxScheme><cbc:TaxTypeCode>0015</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
             <cac:Item><cbc:Name>Çeyrek altın</cbc:Name></cac:Item><cac:Price><cbc:PriceAmount>10000</cbc:PriceAmount></cac:Price>`
          )
        )
      ).lines[0]!;
    const { otherTaxes, otv, quantity, specialVatBase, unitPrice, vatRate } =
      read("<cbc:TaxableAmount>1000</cbc:TaxableAmount>");
    expect(specialVatBase).toBe(tl(1000));
    // The purchase drafted from it owes the file's own total.
    expect(
      calculateCommercialDocument({
        date: "2026-12-18",
        lines: [
          {
            description: "Çeyrek altın",
            exemptionCode: "805",
            otherTaxes,
            otv,
            quantity,
            specialVatBase,
            unitPrice,
            vatRate,
          },
        ],
      }).totals
    ).toMatchObject({ vatTotal: tl(200), payable: tl(10_200) });
    // A file that leaves the base out means the whole line.
    expect(read("").specialVatBase).toBeNull();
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

  test("tells each tax beside VAT, and a draft of the lines comes to the same total", () => {
    const tax = (
      code: string,
      name: string,
      base: number,
      rate: number,
      amount: number
    ) =>
      `<cac:TaxSubtotal><cbc:TaxableAmount>${String(base)}</cbc:TaxableAmount><cbc:TaxAmount>${String(amount)}</cbc:TaxAmount>${
        rate === 0 ? "" : `<cbc:Percent>${String(rate)}</cbc:Percent>`
      }<cac:TaxCategory><cac:TaxScheme><cbc:Name>${name}</cbc:Name><cbc:TaxTypeCode>${code}</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
    const total = (name: string, ...taxes: string[]) =>
      `<cac:${name}>${taxes.join("")}</cac:${name}>`;
    const item = (quantity: number, amount: number, taxes: string) =>
      line(
        `<cbc:InvoicedQuantity unitCode="C62">${String(quantity)}</cbc:InvoicedQuantity>
         <cbc:LineExtensionAmount>${String(amount)}</cbc:LineExtensionAmount>${taxes}
         <cac:Item><cbc:Name>Kalem</cbc:Name></cac:Item>
         <cac:Price><cbc:PriceAmount>${String(amount / quantity)}</cbc:PriceAmount></cac:Price>`
      );
    const VAT = ["0015", "KDV GERCEK"] as const;
    const read = readReceivedInvoice(
      invoice(
        [
          total(
            "TaxTotal",
            tax(...VAT, 630, 20, 126),
            tax("0074", "ÖTV 4.LİSTE", 100, 20, 20),
            tax("8004", "TRT PAYI", 100, 0, 10),
            tax("0059", "", 500, 2, 10),
            tax("9999", "Özel pay", 500, 0, 5),
            tax("0003", "GV STOPAJI", 500, 20, 100)
          ),
          total("WithholdingTaxTotal", tax("616", "Diğer", 100, 50, 50)),
          "<cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount>600</cbc:TaxExclusiveAmount><cbc:PayableAmount>621</cbc:PayableAmount></cac:LegalMonetaryTotal>",
          item(
            4,
            100,
            total(
              "TaxTotal",
              tax(...VAT, 130, 20, 26),
              tax("0074", "ÖTV 4.LİSTE", 100, 20, 20),
              tax("8004", "TRT PAYI", 100, 0, 10),
              tax("0003", "GV STOPAJI", 100, 0, 0)
            )
          ),
          item(
            1,
            500,
            total(
              "TaxTotal",
              tax(...VAT, 500, 20, 100),
              tax("0059", "", 500, 2, 10),
              tax("9999", "Özel pay", 500, 0, 5)
            ) + total("WithholdingTaxTotal", tax("616", "Diğer", 100, 50, 50))
          ),
        ].join("")
      )
    );
    expect(read.totals).toEqual({
      base: tl(600),
      vat: tl(126),
      otherTaxes: [
        { name: "ÖTV (IV sayılı liste)", amount: tl(20) },
        { name: "TRT payı", amount: tl(10) },
        { name: "Konaklama vergisi", amount: tl(10) },
        { name: "Özel pay", amount: tl(5) },
        { name: "Gelir vergisi stopajı", amount: tl(-100) },
      ],
      withholding: tl(50),
      payable: tl(621),
    });
    expect(read.lines).toMatchObject([
      {
        otv: { kind: "percent", rate: pct(20), code: "0074" },
        otherTaxes: [
          { kind: "fixed", perUnit: p(2.5), code: "8004", inVatBase: true },
        ],
        withholding: null,
      },
      {
        otv: null,
        otherTaxes: [
          { kind: "percent", rate: pct(2), code: "0059", inVatBase: false },
          { kind: "fixed", perUnit: p(5), code: "9999", inVatBase: false },
        ],
        withholding: { code: "616", numerator: 5, denominator: 10 },
      },
    ]);
    const { totals } = calculateCommercialDocument({
      date: read.date,
      lines: read.lines.map(({ name, ...each }) => ({
        ...each,
        description: name,
      })),
    });
    // The file's stopaj is on no line of it.
    expect(totals.payable).toBe(tl(721));
    expect(totals.vatTotal).toBe(read.totals.vat);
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
