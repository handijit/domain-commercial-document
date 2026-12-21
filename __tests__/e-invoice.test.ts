import { readFileSync } from "node:fs";

import { isTckn, isVkn } from "@handijitcom/tr";
import { TAX_EXEMPTION_REASONS } from "@handijitcom/tr-codes";
import { describe, expect, test } from "vitest";

import {
  eInvoiceIssues,
  eInvoiceXml,
  isCommercialDocumentError,
  mergeCommercialDocumentTexts,
} from "../lib/index";
import type {
  CommercialDocument,
  DraftInput,
  EInvoiceBuyer,
  EInvoiceOptions,
  EInvoiceSupplier,
  LineInput,
} from "../lib/index";
import {
  validateInvoiceSchematron,
  validateInvoiceXsd,
} from "./support/ubl/index";
import { p, pct, q } from "./support/units";
import { setup } from "./support/world";
import type { World } from "./support/world";

/** The first valid VKN with these nine digits. */
const vkn = (nine: string): string =>
  [..."0123456789"].map((digit) => `${nine}${digit}`).find(isVkn) as string;

/** The first valid TCKN with these nine digits. */
const tckn = (nine: string): string =>
  Array.from(
    { length: 100 },
    (_, n) => `${nine}${String(n).padStart(2, "0")}`
  ).find(isTckn) as string;

/** The day GİB's TimeCheck compares the issue date with. */
const TODAY = "2026-12-20";

const SUPPLIER: EInvoiceSupplier = {
  name: "Usta Oto",
  legalName: "Usta Otomotiv Servis Ticaret Limited Şirketi",
  taxNumber: vkn("123456789"),
  taxOffice: "Kadıköy",
  address: "Bağdat Caddesi No: 12\nKat 2",
  district: "Kadıköy",
  city: "İstanbul",
  postalCode: "34710",
  phone: "0216 123 45 67",
  email: "info@ustaoto.com.tr",
};

/** A final consumer who gives no TCKN: an e-Arşiv invoice. */
const CONSUMER: EInvoiceBuyer = {
  eInvoice: false,
  party: {
    name: "Şükrü Öztürk",
    address: "Atatürk Mah. 5. Sok. No: 7",
    district: "Çankaya",
    city: "Ankara",
  },
  firstName: "Şükrü",
  lastName: "Öztürk",
};

/** A company registered in GİB's e-Fatura users list: an e-Fatura. */
const COMPANY: EInvoiceBuyer = {
  eInvoice: true,
  party: {
    name: "Anadolu Lojistik Anonim Şirketi",
    taxNumber: vkn("987654321"),
    taxOffice: "Ulus",
    address: "Sanayi Cad. 44",
    district: "Altındağ",
    city: "Ankara",
    email: "muhasebe@anadolulojistik.com.tr",
  },
};

const options = (
  buyer: EInvoiceBuyer,
  more: Partial<EInvoiceOptions> = {}
) => ({
  supplier: SUPPLIER,
  buyer,
  ...more,
});

const LABOUR: LineInput = {
  description: "İşçilik",
  quantity: q(1.5),
  unitCode: "HUR",
  unitPrice: p(800),
  vatRate: pct(20),
};

const PADS: LineInput = {
  description: "Fren balatası & disk <ön>",
  itemCode: "FB-01",
  quantity: q(2),
  unitCode: "C62",
  unitPrice: p(1250),
  discountRates: [pct(10)],
  vatRate: pct(20),
};

/** A final invoice of the world's customer. */
const issue = (
  world: World,
  draft: Partial<DraftInput> = {}
): CommercialDocument => {
  const made = world.service.createDraft({
    type: "sales_invoice",
    date: "2026-12-18",
    accountId: world.ali,
    lines: [PADS, LABOUR],
    ...draft,
  });
  return world.service.finalize(made.id, made.version);
};

/** The file of a document, checked against GİB's schema and schematron. */
const valid = (
  document: CommercialDocument,
  buyer: EInvoiceBuyer,
  more: Partial<EInvoiceOptions> = {}
) => {
  const file = eInvoiceXml(document, options(buyer, more));
  expect(validateInvoiceXsd(file.xml)).toEqual([]);
  expect(
    validateInvoiceSchematron(file.xml, {
      type: file.profile === "EARSIVFATURA" ? "earchive" : "efatura",
      today: TODAY,
    })
  ).toEqual([]);
  return file;
};

/** The text of the first element with this name. */
const valueOf = (xml: string, name: string): string | undefined =>
  new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1];

describe("eInvoiceXml", () => {
  test("an e-Arşiv invoice to a final consumer without his TCKN passes GİB's schema and schematron", () => {
    const world = setup();
    const invoice = issue(world, {
      time: "14:30",
      note: "İş emri İE-000012 · 34 ABC 123",
    });
    const file = valid(invoice, CONSUMER);
    expect(file).toMatchObject({
      fileName: `${String(invoice.number)}.xml`,
      profile: "EARSIVFATURA",
      invoiceType: "SATIS",
      number: invoice.number,
      uuid: invoice.id.toUpperCase(),
    });
    expect(valueOf(file.xml, "cbc:ProfileID")).toBe("EARSIVFATURA");
    expect(valueOf(file.xml, "cbc:IssueTime")).toBe("14:30:00");
    expect(file.xml).toContain('<cbc:ID schemeID="TCKN">11111111111</cbc:ID>');
    expect(file.xml).toContain("<cbc:FirstName>Şükrü</cbc:FirstName>");
    expect(file.xml).toContain("Fren balatası &amp; disk &lt;ön&gt;");
    expect(file.xml).toContain(
      "<cbc:StreetName>Bağdat Caddesi No: 12, Kat 2</cbc:StreetName>"
    );
    expect(file.xml).toContain(
      '<cbc:InvoicedQuantity unitCode="HUR">1.5</cbc:InvoicedQuantity>'
    );
    // 2 × 1.250,00 − %10 = 2.250,00; 1,5 × 800,00 = 1.200,00; KDV %20 = 690,00.
    expect(valueOf(file.xml, "cbc:LineExtensionAmount")).toBe("3700.00");
    expect(valueOf(file.xml, "cbc:TaxExclusiveAmount")).toBe("3450.00");
    expect(valueOf(file.xml, "cbc:TaxInclusiveAmount")).toBe("4140.00");
    expect(valueOf(file.xml, "cbc:AllowanceTotalAmount")).toBe("250.00");
    expect(valueOf(file.xml, "cbc:PayableAmount")).toBe("4140.00");
    expect(file.xml).not.toContain("cac:PartyName><cbc:Name>Şükrü");
  });

  test("the same document gives the same bytes, GİB's sample layout included", () => {
    const world = setup();
    const invoice = {
      ...issue(world, { time: "09:05", note: "Teşekkürler" }),
      id: "0193f2a6-7b1c-7c3e-9a4d-5e6f7a8b9c0d",
    };
    const file = valid(invoice, CONSUMER);
    expect(eInvoiceXml(invoice, options(CONSUMER)).xml).toBe(file.xml);
    const expected = readFileSync(
      new URL("./fixtures/e-invoice/earsiv-sale.xml", import.meta.url),
      "utf8"
    );
    expect(file.xml).toBe(expected);
  });

  test("an e-Fatura to a registered company: TEMELFATURA, its document discount, due day and payment", () => {
    const world = setup();
    const invoice = issue(world, {
      documentDiscount: { rate: pct(5) },
      dueDate: "2027-01-17",
      paymentMethod: "Havale",
    });
    const file = valid(invoice, COMPANY);
    expect(file.profile).toBe("TEMELFATURA");
    expect(file.xml).toContain(
      `<cbc:ID schemeID="VKN">${String(COMPANY.party?.taxNumber)}</cbc:ID>`
    );
    expect(file.xml).toContain(
      "<cbc:Name>Anadolu Lojistik Anonim Şirketi</cbc:Name>"
    );
    expect(file.xml).toContain(
      "<cbc:PaymentDueDate>2027-01-17</cbc:PaymentDueDate>"
    );
    expect(file.xml).toContain("<cbc:Note>Havale</cbc:Note>");
    expect(file.xml).toContain("<cbc:ID>FB-01</cbc:ID>");
    // Issued without a time of its own: the moment it was made final, on Istanbul's clock.
    expect(valueOf(file.xml, "cbc:IssueTime")).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(valueOf(file.xml, "cbc:TaxExclusiveAmount")).toBe(
      (invoice.totals.subtotal / 100).toFixed(2)
    );
  });

  test("a commercial invoice when the document asks for it", () => {
    const world = setup();
    const file = valid(issue(world, { scenario: "TICARIFATURA" }), COMPANY);
    expect(file.profile).toBe("TICARIFATURA");
    // A consumer's e-Arşiv invoice whatever the document's scenario says.
    expect(
      valid(issue(world, { scenario: "TICARIFATURA" }), CONSUMER).profile
    ).toBe("EARSIVFATURA");
  });

  test("a vehicle repair with VAT withholding (603, 7/10): TEVKIFAT with its withheld VAT", () => {
    const world = setup();
    const invoice = issue(world, {
      lines: [
        { ...LABOUR, withholding: { code: "603" } },
        { ...PADS, discountRates: [] },
      ],
    });
    const file = valid(invoice, COMPANY);
    expect(file.invoiceType).toBe("TEVKIFAT");
    expect(file.xml).toContain("<cbc:TaxTypeCode>603</cbc:TaxTypeCode>");
    expect(file.xml).toContain("<cbc:Percent>70</cbc:Percent>");
    // 1.200,00 × %20 = 240,00 KDV, 7/10 of it withheld.
    expect(file.xml).toContain(
      '<cac:WithholdingTaxTotal>\n\t\t<cbc:TaxAmount currencyID="TRY">168.00</cbc:TaxAmount>'
    );
    expect(valueOf(file.xml, "cbc:PayableAmount")).toBe(
      (invoice.totals.payable / 100).toFixed(2)
    );
  });

  test("a VAT exemption: ISTISNA with its reason; 351 stays a sale", () => {
    const world = setup();
    const exempt = valid(
      issue(world, {
        lines: [{ ...LABOUR, vatRate: pct(0), exemptionCode: "301" }],
      }),
      COMPANY
    );
    expect(exempt.invoiceType).toBe("ISTISNA");
    expect(exempt.xml).toContain(
      "<cbc:TaxExemptionReasonCode>301</cbc:TaxExemptionReasonCode>"
    );
    expect(exempt.xml).toContain(
      "<cbc:TaxExemptionReason>11/1-a Mal İhracatı</cbc:TaxExemptionReason>"
    );
    const other = valid(
      issue(world, {
        lines: [{ ...LABOUR, vatRate: pct(0), exemptionCode: "351" }],
      }),
      CONSUMER
    );
    expect(other.invoiceType).toBe("SATIS");
  });

  test("a return: IADE naming the invoice it gives back, never TICARIFATURA", () => {
    const world = setup();
    const invoice = issue(world);
    const draft = world.service.convert([invoice.id], "sales_return", {
      date: "2026-12-19",
    });
    const returned = world.service.finalize(draft.id, draft.version);
    const file = valid({ ...returned, scenario: "TICARIFATURA" }, COMPANY, {
      returned: [{ number: invoice.number as string, date: invoice.date }],
    });
    expect(file).toMatchObject({ profile: "TEMELFATURA", invoiceType: "IADE" });
    expect(file.xml).toContain(
      `<cbc:ID>${String(invoice.number)}</cbc:ID>\n\t\t\t<cbc:IssueDate>2026-12-18</cbc:IssueDate>\n\t\t\t<cbc:DocumentTypeCode>IADE</cbc:DocumentTypeCode>`
    );
  });

  test("a dollar invoice carries its rate", () => {
    const world = setup();
    const file = valid(
      issue(world, {
        currency: "USD",
        rate: 34_123_456 as never,
        rateDate: "2026-12-17",
        lines: [{ ...LABOUR, unitPrice: p(25.5) }],
      }),
      COMPANY
    );
    expect(file.xml).toContain(
      "<cbc:DocumentCurrencyCode>USD</cbc:DocumentCurrencyCode>"
    );
    expect(file.xml).toContain(
      "<cbc:CalculationRate>34.123456</cbc:CalculationRate>"
    );
    expect(file.xml).toContain(
      '<cbc:PriceAmount currencyID="USD">25.50</cbc:PriceAmount>'
    );
  });

  test("a sole proprietorship (TCKN) selling to a person with a trade name", () => {
    const world = setup();
    const owner = tckn("100000001");
    const file = valid(
      issue(world),
      {
        eInvoice: false,
        party: {
          name: "Öztürk Ticaret",
          taxNumber: tckn("200000002"),
          address: null,
          district: "Merkez",
          city: "Iğdır",
          phone: "0532 000 00 00",
        },
        firstName: "Ayşe",
        lastName: "Öztürk Yılmaz",
      },
      {
        supplier: {
          ...SUPPLIER,
          legalName: null,
          name: "Can Oto",
          taxNumber: owner,
          firstName: "Can",
          lastName: "Demir",
        },
      }
    );
    expect(file.xml).toContain(`<cbc:ID schemeID="VKN_TCKN">${owner}</cbc:ID>`);
    expect(file.xml).toContain("<cbc:FamilyName>Demir</cbc:FamilyName>");
    expect(file.xml).toContain("<cbc:Name>Öztürk Ticaret</cbc:Name>");
    expect(file.xml).toContain(
      "<cbc:FamilyName>Öztürk Yılmaz</cbc:FamilyName>"
    );
    expect(file.xml).toContain("<cbc:Telephone>0532 000 00 00</cbc:Telephone>");
  });

  test("text XML 1.0 does not allow is left out", () => {
    const world = setup();
    const file = valid(
      issue(world, {
        lines: [{ ...LABOUR, description: "İşçilik\u0001￾ 😀" }],
      }),
      CONSUMER
    );
    expect(file.xml).toContain("<cbc:Name>İşçilik 😀</cbc:Name>");
  });

  test("a document with issues is refused with all of them", () => {
    const world = setup();
    const invoice = issue(world);
    let caught: unknown;
    try {
      eInvoiceXml(invoice, {
        supplier: { ...SUPPLIER, district: null, taxOffice: "" },
        buyer: CONSUMER,
      });
    } catch (error) {
      caught = error;
    }
    expect(isCommercialDocumentError(caught)).toBe(true);
    expect(caught).toMatchObject({
      code: "INVALID",
      message:
        "Fatura e-belge dosyası olarak kaydedilemez: 2 sorun var. İlk sorun: Firmanın vergi dairesi eksik.",
      details: {
        reason: "E_INVOICE_INVALID",
        issues: [
          expect.objectContaining({ code: "SUPPLIER_TAX_OFFICE" }),
          expect.objectContaining({
            code: "SUPPLIER_ADDRESS",
            field: "supplier.district",
          }),
        ],
      },
    });
  });
});

describe("eInvoiceIssues", () => {
  const world = setup();
  const invoice = issue(world);
  const codes = (
    document: CommercialDocument,
    more: Partial<EInvoiceOptions> = {}
  ): string[] =>
    eInvoiceIssues(document, { ...options(CONSUMER), ...more }).map(
      (each) => `${each.code}@${each.field}`
    );

  test("none for a document that can be written", () => {
    expect(eInvoiceIssues(invoice, options(CONSUMER))).toEqual([]);
  });

  test("a draft, a cancelled or rejected invoice and a purchase say only that", () => {
    expect(codes({ ...invoice, storedStatus: "draft" })).toEqual([
      "NOT_FINAL@status",
    ]);
    expect(codes({ ...invoice, status: "cancelled" })).toEqual([
      "CANCELLED@status",
    ]);
    expect(codes({ ...invoice, status: "rejected" })).toEqual([
      "CANCELLED@status",
    ]);
    expect(codes({ ...invoice, direction: "purchase" })).toEqual([
      "NOT_SALES_INVOICE@status",
    ]);
    expect(codes({ ...invoice, role: "quote" })).toEqual([
      "NOT_SALES_INVOICE@status",
    ]);
  });

  test("what the export does not write: an internet sale, other taxes", () => {
    expect(
      codes({
        ...invoice,
        internetSale: {
          webAddress: "https://usta.example",
          paymentMethod: "KART",
          paymentDate: "2026-12-18",
          carrierName: null,
          carrierTaxNumber: null,
          shippedOn: null,
        },
        taxes: [
          ...invoice.taxes,
          {
            type: "otv",
            code: "0071",
            rate: 1000 as never,
            numerator: null,
            denominator: null,
            exemptionCode: null,
            base: 100 as never,
            amount: 10 as never,
            adjustment: 0 as never,
          },
          {
            type: "diger",
            code: "4080",
            rate: 500 as never,
            numerator: null,
            denominator: null,
            exemptionCode: null,
            base: 100 as never,
            amount: 5 as never,
            adjustment: 0 as never,
          },
          {
            type: "stopaj",
            code: "0003",
            rate: 2000 as never,
            numerator: null,
            denominator: null,
            exemptionCode: null,
            base: 100 as never,
            amount: 20 as never,
            adjustment: 0 as never,
          },
        ],
      })
    ).toEqual([
      "INTERNET_SALE@internetSale",
      "TAX_NOT_SUPPORTED@lines",
      "TAX_NOT_SUPPORTED@lines",
      "TAX_NOT_SUPPORTED@lines",
    ]);
  });

  test("a currency: more than two decimals, none, or no rate", () => {
    expect(codes({ ...invoice, currency: "KWD", rate: 1 as never })).toEqual([
      "CURRENCY_DIGITS@currency",
    ]);
    expect(codes({ ...invoice, currency: "XAU", rate: 1 as never })).toEqual([
      "CURRENCY_DIGITS@currency",
    ]);
    expect(codes({ ...invoice, currency: "EUR", rate: null })).toEqual([
      "RATE_REQUIRED@rate",
    ]);
  });

  test("the invoice type the lines make", () => {
    const vat = invoice.taxes[0] as CommercialDocument["taxes"][number];
    const withholding = {
      ...vat,
      type: "tevkifat" as const,
      code: "603",
      rate: null,
      numerator: 7,
      denominator: 10,
    };
    expect(
      codes({
        ...invoice,
        taxes: [{ ...vat, exemptionCode: "301" }, withholding],
      })
    ).toEqual(["INVOICE_TYPE_MIXED@lines"]);
    expect(
      codes({ ...invoice, taxes: [{ ...vat, exemptionCode: "701" }] })
    ).toEqual(["EXEMPTION_NOT_SUPPORTED@lines.exemptionCode"]);
    expect(codes({ ...invoice, invoiceKind: "ISTISNA" })).toEqual([
      "INVOICE_TYPE_MISMATCH@invoiceKind",
    ]);
    const issues = eInvoiceIssues(
      {
        ...invoice,
        role: "return",
        invoiceKind: "IADE",
        taxes: [vat, withholding],
      },
      options(CONSUMER, {
        returned: [{ number: "SFT2026000000001", date: "2026-12-01" }],
      })
    );
    expect(issues.map((each) => each.message)).toEqual([
      "TEVKIFATIADE tipindeki fatura e-belge dosyası olarak kaydedilmez.",
    ]);
  });

  test("a return names the invoice it gives back", () => {
    const back = { ...invoice, role: "return" as const, invoiceKind: "IADE" };
    expect(codes(back)).toEqual(["RETURNED_REQUIRED@returned"]);
    expect(
      codes(back, {
        returned: [{ number: "SFT2026000000001", date: "2026-13-01" }],
      })
    ).toEqual(["RETURNED_INVALID@returned"]);
    expect(
      codes(back, { returned: [{ number: "SFT2026-1", date: "2026-12-01" }] })
    ).toEqual(["RETURNED_INVALID@returned"]);
  });

  test("the company: tax number, name, tax office, district and province, a TCKN's owner", () => {
    expect(
      codes(invoice, {
        supplier: {
          name: " ",
          taxNumber: "1234567891",
          taxOffice: null,
          address: null,
          district: "Kadıköy",
          city: null,
        },
      })
    ).toEqual([
      "SUPPLIER_TAX_NUMBER@supplier.taxNumber",
      "SUPPLIER_NAME@supplier.name",
      "SUPPLIER_TAX_OFFICE@supplier.taxOffice",
      "SUPPLIER_ADDRESS@supplier.city",
    ]);
    const owner = { ...SUPPLIER, taxNumber: tckn("100000001") };
    expect(codes(invoice, { supplier: owner })).toEqual([
      "SUPPLIER_PERSON@supplier.firstName",
    ]);
    expect(
      codes(invoice, { supplier: { ...owner, firstName: "Can" } })
    ).toEqual(["SUPPLIER_PERSON@supplier.lastName"]);
  });

  test("the customer: name, tax number, a person's names, district and province", () => {
    expect(
      codes({ ...invoice, party: null }, { buyer: { eInvoice: false } })
    ).toEqual([
      "BUYER_NAME@buyer.name",
      "BUYER_PERSON@buyer.firstName",
      "BUYER_ADDRESS@buyer.district",
    ]);
    expect(
      codes(invoice, {
        buyer: {
          ...COMPANY,
          party: { ...COMPANY.party, name: "X", taxNumber: null },
        },
      })
    ).toEqual(["BUYER_TAX_NUMBER@buyer.taxNumber"]);
    expect(
      codes(invoice, {
        buyer: {
          ...COMPANY,
          party: { ...COMPANY.party, name: "X", taxNumber: "11111111111" },
        },
      })
    ).toEqual(["BUYER_TAX_NUMBER@buyer.taxNumber"]);
    expect(
      codes(invoice, {
        buyer: {
          ...CONSUMER,
          party: { ...CONSUMER.party, name: "X", taxNumber: "12345" },
        },
      })
    ).toEqual(["BUYER_TAX_NUMBER@buyer.taxNumber"]);
    expect(codes(invoice, { buyer: { ...CONSUMER, lastName: null } })).toEqual([
      "BUYER_PERSON@buyer.lastName",
    ]);
    expect(
      codes(invoice, {
        buyer: {
          ...CONSUMER,
          party: { ...CONSUMER.party, name: "X", city: "" },
        },
      })
    ).toEqual(["BUYER_ADDRESS@buyer.city"]);
    // The document's party when the host gives none.
    expect(
      codes(
        {
          ...invoice,
          party: {
            ...(invoice.party as NonNullable<CommercialDocument["party"]>),
            ...CONSUMER.party,
            name: "Şükrü Öztürk",
          },
        },
        { buyer: { eInvoice: false, firstName: "Şükrü", lastName: "Öztürk" } }
      )
    ).toEqual([]);
  });

  test("a customer abroad gets one issue only", () => {
    expect(
      codes(invoice, {
        buyer: {
          eInvoice: false,
          party: { name: "Hans Müller", country: "de" },
        },
      })
    ).toEqual(["BUYER_FOREIGN@buyer.country"]);
  });

  test("a line without its unit", () => {
    const line = invoice.lines[1] as CommercialDocument["lines"][number];
    const issues = eInvoiceIssues(
      {
        ...invoice,
        lines: [invoice.lines[0] as never, { ...line, unitCode: null }],
      },
      options(CONSUMER)
    );
    expect(issues).toEqual([
      {
        code: "LINE_UNIT",
        line: 2,
        field: "lines.unitCode",
        message: "2. satır: Satırın birimi yok.",
      },
    ]);
  });

  test("in the program's words", () => {
    const texts = mergeCommercialDocumentTexts({
      eInvoice: {
        SUPPLIER_TAX_OFFICE: "Ayarlar › Firma'da vergi dairesini yazın.",
      },
    });
    expect(
      eInvoiceIssues(invoice, {
        ...options(CONSUMER),
        supplier: { ...SUPPLIER, taxOffice: null },
        texts,
      }).map((each) => each.message)
    ).toEqual(["Ayarlar › Firma'da vergi dairesini yazın."]);
  });

  test("every exemption code of the code tables follows GİB's lists", () => {
    // The e-Fatura package's code lists: which codes need ISTISNA, a special base or a
    // registered export, and which GİB accepts at all.
    const codelist = readFileSync(
      new URL(
        "./fixtures/ubl-tr/schematron/UBL-TR_Codelist.xml",
        import.meta.url
      ),
      "utf8"
    );
    const list = (name: string): Set<string> =>
      new Set(
        (
          new RegExp(`name="${name}"\\s+value="',([^']*),'"`).exec(
            codelist
          )?.[1] ?? ""
        ).split(",")
      );
    const accepted = list("TaxExemptionReasonCodeType");
    const exemptions = list("istisnaTaxExemptionReasonCodeType");
    const special = list("ozelMatrahTaxExemptionReasonCodeType");
    const registered = list("ihracExemptionReasonCodeType");
    expect(accepted.size).toBeGreaterThan(100);
    const vat = invoice.taxes[0] as CommercialDocument["taxes"][number];
    for (const reason of TAX_EXEMPTION_REASONS) {
      const document = {
        ...invoice,
        taxes: [{ ...vat, exemptionCode: reason.code }],
        ...(reason.group === "special_base"
          ? {
              lines: invoice.lines.map((line) => ({
                ...line,
                exemptionCode: reason.code,
                specialVatBase: line.baseAmount,
              })),
            }
          : {}),
      };
      const refused = eInvoiceIssues(document, options(COMPANY)).length > 0;
      const vatGroup = reason.group === "full" || reason.group === "partial";
      const expected =
        !accepted.has(reason.code) || registered.has(reason.code)
          ? "refused"
          : special.has(reason.code)
            ? "OZELMATRAH"
            : exemptions.has(reason.code)
              ? vatGroup
                ? "ISTISNA"
                : "refused"
              : reason.group === "other" || reason.code === "351"
                ? "SATIS"
                : "refused";
      const actual = refused
        ? "refused"
        : eInvoiceXml(document, options(COMPANY)).invoiceType;
      expect(`${reason.code} ${actual}`).toBe(`${reason.code} ${expected}`);
    }
  });
});
