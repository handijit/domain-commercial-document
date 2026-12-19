import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { validateInvoiceSchematron, validateInvoiceXsd } from "./support/ubl";
import type { UblIssue } from "./support/ubl";
import {
  documentElement,
  parseXml,
  stringValue,
  XmlSyntaxError,
} from "./support/ubl/xml";
import {
  compileXPath,
  createXPathEnvironment,
  effectiveBooleanValue,
  evaluateXPath,
  XPathDynamicError,
  XPathUnsupportedError,
} from "./support/ubl/xpath";

// The validators the invoice tests rely on, proven on GİB's own samples and on targeted
// mutations of them. Every XSD verdict here was cross-checked with libxml2 (xmllint) by hand.

const SAMPLES = [
  "TemelFaturaOrnegi",
  "TicariFaturaOrnegi",
  "TEVKIFAT",
  "ISTISNA-1",
  "IadeFaturasiOrnegi",
  "OZELMATRAH",
  "YTB_Satis_EArsiv",
] as const;

/** A fixed current-date(), so TimeCheck does not depend on when the suite runs. */
const TODAY = "2026-12-19";

const sample = (name: string): string =>
  readFileSync(
    new URL(`./fixtures/ubl-tr/samples/${name}.xml`, import.meta.url),
    "utf8"
  );

/** Replaces the one occurrence of a snippet: a missing or repeated one is a broken test. */
const replaceOnce = (xml: string, from: string, to: string): string => {
  const index = xml.indexOf(from);
  if (index === -1 || xml.indexOf(from, index + 1) !== -1)
    throw new Error(`expected exactly one occurrence of ${from}`);
  return xml.slice(0, index) + to + xml.slice(index + from.length);
};

/** Removes the one element that starts with `open` and ends with `close`, children and all. */
const removeOnce = (xml: string, open: string, close: string): string => {
  const start = xml.indexOf(open);
  const end = xml.indexOf(close, start);
  if (start === -1 || end === -1 || xml.indexOf(open, start + 1) !== -1)
    throw new Error(`expected exactly one ${open}`);
  return xml.slice(0, start) + xml.slice(end + close.length);
};

const located = (issues: readonly UblIssue[]): [string, string][] =>
  issues.map((issue) => [issue.rule, issue.path]);

const TEMEL = sample("TemelFaturaOrnegi");
const PAYABLE = '<cbc:PayableAmount currencyID="TRY">17.88</cbc:PayableAmount>';
const EXTENSION = "<n4:auto-generated_for_wildcard/>";
/** The seller's address up to its district; the signatory's address reads the same after it. */
const SUPPLIER_STREET =
  "<cbc:ID>1234567890</cbc:ID>\r\n\t\t\t\t" +
  "<cbc:StreetName>Papatya Caddesi Yasemin Sokak</cbc:StreetName>\r\n\t\t\t\t" +
  "<cbc:BuildingNumber>21</cbc:BuildingNumber>\r\n\t\t\t\t";

describe("parseXml", () => {
  test("should read a BOM, CRLF, a PI, a comment, CDATA, entities and namespaces", () => {
    const document = parseXml(
      '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<?style x?><!-- c -->\r\n' +
        '<a xmlns="urn:a" xmlns:p="urn:p" p:x="1&amp;&#x41;\tB">x\r\n<![CDATA[<b>]]>&lt;&#65;<p:c/></a>'
    );
    const root = documentElement(document);
    expect(document.children.map((child) => child.kind)).toEqual([
      "processing-instruction",
      "comment",
      "element",
    ]);
    expect([root.namespaceUri, root.localName, root.prefix]).toEqual([
      "urn:a",
      "a",
      "",
    ]);
    // An attribute's literal tab becomes a space; a character reference stays what it is.
    expect(
      root.attributes.map((attribute) => [
        attribute.namespaceUri,
        attribute.localName,
        attribute.value,
      ])
    ).toEqual([["urn:p", "x", "1&A B"]]);
    expect(stringValue(root)).toBe("x\n<b><A");
    expect(root.children.map((child) => child.kind)).toEqual([
      "text",
      "element",
    ]);
  });

  test.each([
    [
      "<a><b></a>",
      "end tag 'a' does not match start tag 'b' (line 1) (line 1, column 7)",
    ],
    ["<a>&nbsp;</a>", "undeclared entity '&nbsp;' (line 1, column 4)"],
    ["<p:a/>", "the prefix 'p' is not declared (line 1, column 2)"],
    ['<a x="1" x="2"/>', "attribute 'x' is repeated (line 1, column 12)"],
  ])("should refuse %s", (xml, message) => {
    expect(() => parseXml(xml)).toThrow(XmlSyntaxError);
    expect(() => parseXml(xml)).toThrow(message);
  });
});

describe("validateInvoiceXsd", () => {
  test.each(SAMPLES)("should accept GİB's sample %s", (name) => {
    expect(validateInvoiceXsd(sample(name))).toEqual([]);
  });

  test.each([
    {
      change: "without cbc:UUID",
      xml: replaceOnce(
        TEMEL,
        "<cbc:UUID>F47AC10B-58CC-4372-A567-0E02B2C3D479</cbc:UUID>",
        ""
      ),
      rule: "cvc-complex-type.2.4.a",
      path: "/Invoice/cbc:IssueDate",
      message:
        "element 'cbc:IssueDate' is not expected in 'Invoice'; expected cbc:UUID",
    },
    {
      change: "with cbc:ID before cbc:ProfileID",
      xml: replaceOnce(
        TEMEL,
        "<cbc:ProfileID>TEMELFATURA</cbc:ProfileID>\r\n\t<cbc:ID>GIB20090000000001</cbc:ID>",
        "<cbc:ID>GIB20090000000001</cbc:ID>\r\n\t<cbc:ProfileID>TEMELFATURA</cbc:ProfileID>"
      ),
      rule: "cvc-complex-type.2.4.a",
      path: "/Invoice/cbc:ID",
      message:
        "element 'cbc:ID' is not expected in 'Invoice'; expected cbc:ProfileID",
    },
    {
      change: "with the amount 1,5",
      xml: replaceOnce(
        TEMEL,
        PAYABLE,
        '<cbc:PayableAmount currencyID="TRY">1,5</cbc:PayableAmount>'
      ),
      rule: "cvc-datatype-valid.1.2.1",
      path: "/Invoice/cac:LegalMonetaryTotal/cbc:PayableAmount",
      message:
        "'1,5' is not a valid xsd:decimal value for element 'cbc:PayableAmount'",
    },
    {
      change: "with the date 2026-13-01",
      xml: replaceOnce(
        TEMEL,
        "<cbc:IssueDate>2009-01-05</cbc:IssueDate>",
        "<cbc:IssueDate>2026-13-01</cbc:IssueDate>"
      ),
      rule: "cvc-datatype-valid.1.2.1",
      path: "/Invoice/cbc:IssueDate",
      message:
        "'2026-13-01' is not a valid xsd:date value for element 'cbc:IssueDate'",
    },
    {
      change: "with an unknown element in cac:Party",
      xml: replaceOnce(
        TEMEL,
        "<cbc:WebsiteURI>http://www.aaa.com.tr/</cbc:WebsiteURI>",
        "<cbc:WebsiteURI>http://www.aaa.com.tr/</cbc:WebsiteURI><cbc:Nickname>AAA</cbc:Nickname>"
      ),
      rule: "cvc-complex-type.2.4.a",
      path: "/Invoice/cac:AccountingSupplierParty/cac:Party/cbc:Nickname",
      message:
        "element 'cbc:Nickname' is not expected in 'cac:Party'; expected one of cbc:EndpointID, cbc:IndustryClassificationCode, cac:PartyIdentification",
    },
    {
      change: "with an amount without currencyID",
      xml: replaceOnce(
        TEMEL,
        PAYABLE,
        "<cbc:PayableAmount>17.88</cbc:PayableAmount>"
      ),
      rule: "cvc-complex-type.4",
      path: "/Invoice/cac:LegalMonetaryTotal/cbc:PayableAmount",
      message:
        "element 'cbc:PayableAmount' lacks the required attribute 'currencyID'",
    },
    {
      change: "with an attribute the type does not declare",
      xml: replaceOnce(
        TEMEL,
        PAYABLE,
        '<cbc:PayableAmount currencyID="TRY" rate="1">17.88</cbc:PayableAmount>'
      ),
      rule: "cvc-complex-type.3.2.2",
      path: "/Invoice/cac:LegalMonetaryTotal/cbc:PayableAmount/@rate",
      message:
        "attribute 'rate' is not allowed on element 'cbc:PayableAmount' (type PayableAmountType)",
    },
    {
      change: "with two elements in ext:ExtensionContent",
      xml: replaceOnce(TEMEL, EXTENSION, `${EXTENSION}<n4:second/>`),
      rule: "cvc-complex-type.2.4.d",
      path: "/Invoice/ext:UBLExtensions/ext:UBLExtension/ext:ExtensionContent/n4:second",
      message:
        "element 'n4:second' is not expected in 'ext:ExtensionContent'; expected no further child element",
    },
    {
      change: "without cbc:CitySubdivisionName, which GİB made mandatory",
      xml: replaceOnce(
        TEMEL,
        `${SUPPLIER_STREET}<cbc:CitySubdivisionName>Beşiktaş</cbc:CitySubdivisionName>`,
        SUPPLIER_STREET
      ),
      rule: "cvc-complex-type.2.4.a",
      path: "/Invoice/cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cbc:CityName",
      message:
        "element 'cbc:CityName' is not expected in 'cac:PostalAddress'; expected cbc:CitySubdivisionName",
    },
  ])(
    "should reject the basic sample $change, naming the cause",
    ({ xml, rule, path, message }) => {
      expect(validateInvoiceXsd(xml)).toEqual([
        { source: "xsd", rule, path, message },
      ]);
    }
  );

  // A ds:Signature under ext:ExtensionContent's lax wildcard has a declaration, so xmldsig's
  // content models apply to it, nested optional sequences and choices included.
  const signed = (keyInfo: string): string =>
    replaceOnce(
      TEMEL,
      EXTENSION,
      '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:SignedInfo>' +
        '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>' +
        '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>' +
        '<ds:Reference URI=""><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>' +
        "<ds:DigestValue>AAAA</ds:DigestValue></ds:Reference></ds:SignedInfo>" +
        `<ds:SignatureValue>AAAA</ds:SignatureValue><ds:KeyInfo>${keyInfo}</ds:KeyInfo></ds:Signature>`
    );
  const KEY_INFO =
    "/Invoice/ext:UBLExtensions/ext:UBLExtension/ext:ExtensionContent/ds:Signature/ds:KeyInfo";

  test("should accept ds:PGPData through the second branch of its choice", () => {
    expect(
      validateInvoiceXsd(
        signed(
          "<ds:PGPData><ds:PGPKeyPacket>AAAA</ds:PGPKeyPacket></ds:PGPData>"
        )
      )
    ).toEqual([]);
  });

  test("should reject a half-filled optional (P, Q) pair in ds:DSAKeyValue", () => {
    expect(
      validateInvoiceXsd(
        signed(
          "<ds:KeyValue><ds:DSAKeyValue><ds:P>AAAA</ds:P><ds:Y>AAAA</ds:Y></ds:DSAKeyValue></ds:KeyValue>"
        )
      )
    ).toEqual([
      {
        source: "xsd",
        rule: "cvc-complex-type.2.4.a",
        path: `${KEY_INFO}/ds:KeyValue/ds:DSAKeyValue/ds:Y`,
        message:
          "element 'ds:Y' is not expected in 'ds:DSAKeyValue'; expected ds:Q",
      },
    ]);
  });

  test("should reject an optional (Seed, PgenCounter) pair cut short at the end", () => {
    expect(
      validateInvoiceXsd(
        signed(
          "<ds:KeyValue><ds:DSAKeyValue><ds:Y>AAAA</ds:Y><ds:Seed>AAAA</ds:Seed></ds:DSAKeyValue></ds:KeyValue>"
        )
      )
    ).toEqual([
      {
        source: "xsd",
        rule: "cvc-complex-type.2.4.b",
        path: `${KEY_INFO}/ds:KeyValue/ds:DSAKeyValue`,
        message:
          "element 'ds:DSAKeyValue' is incomplete; expected ds:PgenCounter",
      },
    ]);
  });

  test("should report a document that is not well-formed as one issue", () => {
    expect(validateInvoiceXsd("<Invoice><cbc:ID></Invoice>")).toEqual([
      {
        source: "xsd",
        rule: "xml-well-formed",
        path: "/",
        message: "the prefix 'cbc' is not declared (line 1, column 11)",
      },
    ]);
  });
});

describe("validateInvoiceSchematron", () => {
  // Every failure of GİB's samples, each checked against the rule and the sample by hand:
  test.each([
    {
      name: "TemelFaturaOrnegi",
      issues: [
        // cbc:ID GIB20090000000001 has 17 characters; the rule wants 3 + 20yy + 9 digits = 16.
        ["InvoiceIDCheck", "/Invoice"],
        // The buyer's TCKN 1234567890 has 10 digits; a TCKN has 11.
        [
          "PartyIdentificationTCKNVKNCheck",
          "/Invoice/cac:AccountingCustomerParty/cac:Party/cac:PartyIdentification[1]",
        ],
      ],
    },
    { name: "TicariFaturaOrnegi", issues: [] },
    {
      name: "TEVKIFAT",
      // cbc:InvoicedQuantity has no unitCode: optional in the XSD, required by GİB.
      issues: [
        [
          "InvoicedQuantityCheck",
          "/Invoice/cac:InvoiceLine/cbc:InvoicedQuantity",
        ],
      ],
    },
    {
      name: "ISTISNA-1",
      issues: [
        // A USD invoice without cac:PricingExchangeRate/cbc:CalculationRate.
        ["CurrencyCodeCheck", "/Invoice"],
        // The seller's VKN 870612534 has 9 digits; a VKN has 10.
        [
          "PartyIdentificationTCKNVKNCheck",
          "/Invoice/cac:AccountingSupplierParty/cac:Party/cac:PartyIdentification",
        ],
        // The foreign buyer's only identification is an empty cbc:ID without a schemeID: no
        // VKN or TCKN, and a schemeID ('') outside the list.
        [
          "PartyIdentificationPartyNamePersonCheck",
          "/Invoice/cac:AccountingCustomerParty/cac:Party",
        ],
        [
          "PartyIdentificationSchemeIDCheck",
          "/Invoice/cac:AccountingCustomerParty/cac:Party/cac:PartyIdentification/cbc:ID",
        ],
        // Neither line's cbc:InvoicedQuantity has a unitCode.
        [
          "InvoicedQuantityCheck",
          "/Invoice/cac:InvoiceLine[1]/cbc:InvoicedQuantity",
        ],
        [
          "InvoicedQuantityCheck",
          "/Invoice/cac:InvoiceLine[2]/cbc:InvoicedQuantity",
        ],
      ],
    },
    {
      name: "IadeFaturasiOrnegi",
      issues: [
        // An IADE invoice in the TICARIFATURA profile, which IADE may not use.
        ["InvoiceTypeCodeCheck", "/Invoice"],
        // Its cac:InvoiceDocumentReference has no cbc:DocumentTypeCode IADE.
        ["IADEInvioceCheck", "/Invoice"],
      ],
    },
    {
      name: "OZELMATRAH",
      // cbc:InvoicedQuantity has no unitCode.
      issues: [
        [
          "InvoicedQuantityCheck",
          "/Invoice/cac:InvoiceLine/cbc:InvoicedQuantity",
        ],
      ],
    },
    {
      name: "YTB_Satis_EArsiv",
      // EARSIVFATURA is an e-Arşiv profile, not one of e-Fatura's.
      issues: [["ProfileIDCheck", "/Invoice"]],
    },
  ])(
    "should report exactly the genuine failures of $name as an e-Fatura",
    ({ name, issues }) => {
      expect(
        located(
          validateInvoiceSchematron(sample(name), {
            type: "efatura",
            today: TODAY,
          })
        )
      ).toEqual(issues);
    }
  );

  test("should accept the e-Arşiv sample as an e-Arşiv invoice", () => {
    expect(
      validateInvoiceSchematron(sample("YTB_Satis_EArsiv"), {
        type: "earchive",
        today: TODAY,
      })
    ).toEqual([]);
  });

  // The basic sample with its two genuine faults fixed: one fault at a time is added below.
  const CLEAN = replaceOnce(
    replaceOnce(
      TEMEL,
      "<cbc:ID>GIB20090000000001</cbc:ID>",
      "<cbc:ID>GIB2009000000001</cbc:ID>"
    ),
    '<cbc:ID schemeID="TCKN">1234567890</cbc:ID>',
    '<cbc:ID schemeID="TCKN">12345678901</cbc:ID>'
  );

  test("should accept the basic sample once its ID and TCKN are corrected", () => {
    expect(
      validateInvoiceSchematron(CLEAN, { type: "efatura", today: TODAY })
    ).toEqual([]);
  });

  const WITHHOLDING =
    '<cac:WithholdingTaxTotal><cbc:TaxAmount currencyID="TRY">0.82</cbc:TaxAmount>' +
    '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="TRY">2.73</cbc:TaxableAmount>' +
    '<cbc:TaxAmount currencyID="TRY">0.82</cbc:TaxAmount><cbc:Percent>30</cbc:Percent>' +
    "<cac:TaxCategory><cac:TaxScheme><cbc:TaxTypeCode>601</cbc:TaxTypeCode></cac:TaxScheme>" +
    "</cac:TaxCategory></cac:TaxSubtotal></cac:WithholdingTaxTotal>";

  test.each([
    {
      change: "an ID that is not ABC2009123456789-shaped",
      xml: replaceOnce(
        CLEAN,
        "<cbc:ID>GIB2009000000001</cbc:ID>",
        "<cbc:ID>GIB-2009-0000001</cbc:ID>"
      ),
      type: "efatura",
      rule: "InvoiceIDCheck",
      path: "/Invoice",
      message:
        "Geçersiz cbc:ID elemanı değeri. cbc:ID elemanı 'ABC2009123456789' formatında olmalıdır.",
    },
    {
      change: "a UUID without hyphens",
      xml: replaceOnce(
        CLEAN,
        "F47AC10B-58CC-4372-A567-0E02B2C3D479",
        "F47AC10B58CC4372A5670E02B2C3D479"
      ),
      type: "efatura",
      rule: "UUIDCheck",
      path: "/Invoice/cbc:UUID",
      message:
        "Geçersiz cbc:UUID elemanı değeri. cbc:UUID elemanı UUID formatında olmalıdır.",
    },
    {
      change: "a payable amount with three decimals",
      xml: replaceOnce(
        CLEAN,
        PAYABLE,
        '<cbc:PayableAmount currencyID="TRY">17.880</cbc:PayableAmount>'
      ),
      type: "efatura",
      rule: "decimalCheck",
      path: "/Invoice/cac:LegalMonetaryTotal/cbc:PayableAmount",
      message:
        "Geçersiz cbc:PayableAmount elemanı değeri. cbc:PayableAmount elemanı noktadan önce en fazla 15 , noktadan sonra(kuruş) en fazla 2 haneli olmalıdır.",
    },
    {
      change: "the TEMELFATURA profile, checked as e-Arşiv",
      xml: CLEAN,
      type: "earchive",
      rule: "ProfileIDCheck",
      path: "/Invoice",
      message:
        "Geçersiz cbc:ProfileID elemanı değeri : 'TEMELFATURA'. Geçerli cbc:ProfileID değerleri için ProfileIDTypeEarchive listesine bakınız.",
    },
    {
      change: "a TCKN buyer without cac:Person",
      xml: removeOnce(CLEAN, "<cac:Person>", "</cac:Person>"),
      type: "efatura",
      rule: "PartyIdentificationPartyNamePersonCheck",
      path: "/Invoice/cac:AccountingCustomerParty/cac:Party",
      message:
        "schemeID niteliği değeri 'TCKN' olması durumunda cac:Person elemanı bulunmalıdır.",
    },
    {
      change: "an unknown unitCode",
      xml: replaceOnce(CLEAN, 'unitCode="KWH"', 'unitCode="XYZ"'),
      type: "efatura",
      rule: "GeneralUnitCodeCheck",
      path: "/Invoice/cac:InvoiceLine/cbc:InvoicedQuantity/@unitCode",
      message:
        "Geçersiz unitCode niteliği : 'XYZ'. Geçerli değerler için kod listesine bakınız.",
    },
    {
      change: "USD without cac:PricingExchangeRate",
      xml: replaceOnce(
        CLEAN,
        "<cbc:DocumentCurrencyCode>TRY</cbc:DocumentCurrencyCode>",
        "<cbc:DocumentCurrencyCode>USD</cbc:DocumentCurrencyCode>"
      ),
      type: "efatura",
      rule: "CurrencyCodeCheck",
      path: "/Invoice",
      message: "Para birimi TRY olmayan belgelerde kur bilgisi zorunludur.",
    },
    {
      change: "a withholding on a SATIS invoice",
      xml: replaceOnce(
        CLEAN,
        "<cac:LegalMonetaryTotal>",
        `${WITHHOLDING}<cac:LegalMonetaryTotal>`
      ),
      type: "efatura",
      rule: "GeneralWithholdingTaxTotalCheck",
      path: "/Invoice",
      message:
        "Uyumsuz fatura tipi: 'SATIS'. cac:WithholdingTaxTotal elamanı varken fatura tipi TEVKIFAT,YTBTEVKIFAT,IADE,YTBIADE,SGK,SARJ ve SARJANLIK olabilir.",
    },
    {
      change: "an issue date after today",
      xml: replaceOnce(
        CLEAN,
        "<cbc:IssueDate>2009-01-05</cbc:IssueDate>",
        "<cbc:IssueDate>2026-12-20</cbc:IssueDate>"
      ),
      type: "efatura",
      rule: "TimeCheck",
      path: "/Invoice/cbc:IssueDate",
      message:
        "Geçersiz cbc:IssueDate değeri : '2026-12-20' cbc:IssueDate alanı günün tarihinden ileri bir tarih olamaz",
    },
  ] as const)(
    "should fire only $rule for $change",
    ({ xml, type, rule, path, message }) => {
      // Each fault is one the XSD cannot see.
      expect(validateInvoiceXsd(xml)).toEqual([]);
      expect(validateInvoiceSchematron(xml, { type, today: TODAY })).toEqual([
        { source: "schematron", rule, path, message },
      ]);
    }
  );

  test("should accept an issue date that is today", () => {
    const xml = replaceOnce(
      CLEAN,
      "<cbc:IssueDate>2009-01-05</cbc:IssueDate>",
      "<cbc:IssueDate>2026-12-19</cbc:IssueDate>"
    );
    expect(
      validateInvoiceSchematron(xml, { type: "efatura", today: TODAY })
    ).toEqual([]);
  });

  test("should report an XPath 2.0 type error as an issue of the rule that raised it", () => {
    // Two delivery terms give concat() two items where XPath 2.0 allows one; Saxon would stop.
    const delivery =
      '<cac:Delivery><cac:DeliveryTerms><cbc:ID schemeID="INCOTERMS">CIF</cbc:ID></cac:DeliveryTerms></cac:Delivery>';
    const xml = replaceOnce(
      CLEAN,
      "<cac:PaymentTerms>",
      `${delivery}${delivery}<cac:PaymentTerms>`
    );
    expect(validateInvoiceXsd(xml)).toEqual([]);
    expect(
      validateInvoiceSchematron(xml, { type: "efatura", today: TODAY })
    ).toEqual([
      {
        source: "schematron",
        rule: "DeliveryCodeCheck",
        path: "/Invoice",
        message: expect.stringMatching(
          /^XPTY0004: a sequence of more than one item is not allowed as argument 2 of concat\(\)/
        ),
      },
    ]);
  });
});

describe("the XPath evaluator", () => {
  const NAMESPACES = new Map([["cbc", "urn:cbc"]]);
  const ROOT = documentElement(
    parseXml(
      '<r xmlns:cbc="urn:cbc"><cbc:Amount>2.50</cbc:Amount><cbc:Note>a</cbc:Note><cbc:Note>b</cbc:Note></r>'
    )
  );
  const evaluate = (source: string): boolean =>
    effectiveBooleanValue(
      evaluateXPath(
        compileXPath(source, NAMESPACES),
        ROOT,
        createXPathEnvironment({
          variable: () => [],
          currentDate: { year: 2026, month: 12, day: 19, timezone: 180 },
        })
      )
    );

  test.each([
    // A node meets a number as xs:double and a string as a string.
    ["cbc:Amount = 2.5", true],
    ["cbc:Amount = '2.5'", false],
    // XML Schema's \s is four characters; a no-break space is not one of them.
    ["matches('a b', '^a\\sb$')", false],
    ["matches('a\tb', '^a\\sb$')", true],
    // A date without a timezone is in the implicit +03:00.
    ["xs:date('2005-01-01+04:00') le xs:date('2005-01-01')", true],
    ["xs:date('2005-01-01+04:00') le xs:date('2004-12-31')", false],
    ["'2026-02-30' castable as xs:date", false],
    ["current-date() = xs:date('2026-12-19+03:00')", true],
  ])("should evaluate %s to %s", (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });

  test("should raise XPTY0004 when a function gets more items than it takes", () => {
    expect(() => evaluate("string-length(cbc:Note) = 1")).toThrow(
      XPathDynamicError
    );
  });

  test.each([
    "for $line in cbc:Note return $line",
    "if (cbc:Note) then 1 else 2",
    "upper-case(cbc:Note)",
    "cbc:Note intersect cbc:Amount",
    "element(cbc:Note)",
    "matches(cbc:Note, '\\p{Lu}')",
  ])("should refuse %s when compiling, never evaluate it loosely", (source) => {
    expect(() => compileXPath(source, NAMESPACES)).toThrow(
      XPathUnsupportedError
    );
  });
});
