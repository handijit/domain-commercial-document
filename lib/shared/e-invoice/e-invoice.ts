import { fillText } from "@handijitcom/app-kit";
import { instantToZonedTime } from "@handijitcom/date";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2 } from "@handijitcom/decimal";
import { isDay } from "@handijitcom/domain-tax";
import type { DocumentLineResult } from "@handijitcom/domain-tax";
import { isTckn, isVkn } from "@handijitcom/tr";
import {
  findCode,
  minorUnitOf,
  TAX_EXEMPTION_REASONS,
  TAX_TYPES,
  WITHHOLDINGS,
} from "@handijitcom/tr-codes";
import type {
  TaxExemptionReason,
  TaxType,
  Withholding,
} from "@handijitcom/tr-codes";

import type {
  EInvoiceFile,
  EInvoiceIssue,
  EInvoiceIssueCode,
  EInvoiceOptions,
  EInvoiceProfile,
  EInvoiceReturned,
  EInvoiceType,
} from "../../types/e-invoice";
import type {
  CommercialDocument,
  DocumentLine,
  PartyInput,
} from "../../types/model";
import { taxName } from "../breakdown";
import { calculateCommercialDocument } from "../calculate";
import { commercialDocumentError } from "../errors";
import { isDocumentNumber } from "../numbers";
import { COMMERCIAL_DOCUMENT_TEXTS } from "../texts";
import type { CommercialDocumentTexts } from "../texts";
import { amountOf, percentOf, priceOf, quantityOf, rateOf } from "./decimals";
import { invoiceFigures } from "./figures";
import type { LineFigures } from "./figures";
import { leaf, node, optionalLeaf, xmlDocument } from "./xml-writer";
import type { XmlNode } from "./xml-writer";

// A final sales invoice as GİB's UBL-TR 1.2 invoice (UBL 2.1), an unsigned XML file the user
// uploads to his own integrator, who signs it and sends it to GİB. Sources, all read from GİB's
// files (the test fixtures vendor them):
// - the UBL-TR 1.2.1 schema package (UBL-Invoice-2.1.xsd: ext:UBLExtensions, cac:Signature,
//   cbc:UUID, cbc:LineCountNumeric, an address's district and province and a person's names are
//   required);
// - the e-Fatura package's schematron (UBL-TR_Main/Common_Schematron.xml, UBL-TR_Codelist.xml):
//   the number's pattern, the UUID, CustomizationID TR1.2, the profiles, the invoice types, two
//   decimals in the totals, a TCKN party's cac:Person, VAT exemptions, withholding codes and
//   their percentages, a return's billing reference, a foreign currency's rate;
// - "UBL-TR Ortak Elemanlar" V0.7 §2.2.37 (the totals: LineExtensionAmount is quantity × price,
//   AllowanceTotalAmount every discount, TaxExclusiveAmount the base, PayableAmount what is to
//   be paid) and §2.2.61 (TaxTotal holds the taxes calculated, WithholdingTaxTotal the withheld
//   VAT);
// - VUK Genel Tebliği 509 §IV.2.4.3: between two registered e-Fatura users the invoice is an
//   e-Fatura; e-Arşiv Kılavuzu v1.20 §6: an e-Arşiv invoice's ProfileID is EARSIVFATURA;
// - GİB's notice of 1 August 2018: on an e-Arşiv invoice, "11111111111" stands for the TCKN of a
//   final consumer who does not give it.

const NAMESPACES = {
  invoice: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
  xsi: "http://www.w3.org/2001/XMLSchema-instance",
} as const;

/**
 * The element GİB's own sample invoices hold in `ext:ExtensionContent`, which the schema
 * requires (one element of another namespace): the signer puts its signature in its place.
 */
const EXTENSION_PLACEHOLDER = node("n4:auto-generated_for_wildcard", [], {
  "xmlns:n4": "http://www.altova.com/samplexml/other-namespace",
});

/** GİB's code of VAT (KDV) in `TaxTypeCode`. */
const VAT_CODE = "0015";

/** The TCKN an e-Arşiv invoice carries for a final consumer who does not give his. */
const UNKNOWN_TCKN = "11111111111";

/** The country of a buyer whose card names none. */
const HOME_COUNTRY = "TR";

/** The time zone an issue time is read in by default. */
const DEFAULT_TIME_ZONE = "Europe/Istanbul";

/**
 * How a VAT exemption code shapes the invoice (the e-Fatura package's code lists and
 * `TaxExemptionReasonCodeCheck`): a code of the exemption list (`istisnaTaxExemptionReasonCodeType`,
 * the partial and full VAT exemptions) makes it an ISTISNA invoice; 351 ("İstisna Olmayan
 * Diğer") and 555 stay on a sale; a special base code (801–812,
 * `ozelMatrahTaxExemptionReasonCodeType`) makes it an OZELMATRAH invoice; 308 and 339 belong to
 * the investment incentive scenario and the registered export, ÖTV and accommodation codes to
 * invoice types the export does not write (null).
 */
const exemptionKindOf = (
  code: string
): "exempt" | "plain" | "special" | null => {
  if (code === "351") return "plain";
  if (code === "308" || code === "339") return null;
  const group = findCode(TAX_EXEMPTION_REASONS, code)?.group;
  if (group === "partial" || group === "full") return "exempt";
  if (group === "special_base") return "special";
  return group === "other" ? "plain" : null;
};

/** A party as the UBL invoice writes it. */
type UblParty = {
  readonly scheme: "VKN" | "TCKN";
  readonly id: string;
  /** `cac:PartyName`, or null (a TCKN party known by its person's name alone). */
  readonly name: string | null;
  readonly firstName: string;
  readonly lastName: string;
  readonly taxOffice: string | null;
  readonly street: string | null;
  readonly district: string;
  readonly city: string;
  readonly postalCode: string | null;
  readonly phone: string | null;
  readonly email: string | null;
};

/**
 * What the document is prepared for: the UBL file (`file`), or GİB's e-Arşiv portal form the user
 * fills by hand (`portal`), which knows the company already and takes the buyer's address as
 * free text.
 */
type Purpose = "file" | "portal";

/** What `prepare` takes: the file's options; the portal's need no supplier. */
type PrepareOptions = Omit<EInvoiceOptions, "supplier"> & {
  readonly supplier?: EInvoiceOptions["supplier"];
};

/** Everything the file is written from, once the document has no issue. */
type Plan = {
  readonly profile: EInvoiceProfile;
  readonly invoiceType: EInvoiceType;
  readonly digits: number;
  /** The company: null for the portal, which knows it. */
  readonly supplier: UblParty | null;
  readonly buyer: UblParty;
  readonly returned: readonly EInvoiceReturned[];
  readonly timeZone: string;
};

type Collector = (
  code: EInvoiceIssueCode,
  field: string,
  values?: Readonly<Record<string, string | number>>,
  line?: number | null
) => void;

/** A text as written, trimmed; empty when none. */
const textOf = (value: string | null | undefined): string =>
  (value ?? "").trim();

/** A trimmed text, or null when it is empty. */
const orNull = (value: string): string | null => (value === "" ? null : value);

/** A number as typed, without spaces. */
const compactOf = (value: string | null | undefined): string =>
  (value ?? "").replace(/\s+/g, "");

/** A street address on one line: its line breaks become commas. */
const streetOf = (value: string | null | undefined): string | null => {
  const street = textOf(value)
    .split(/\s*[\r\n]+\s*/)
    .filter((part) => part !== "")
    .join(", ");
  return street === "" ? null : street;
};

/** A currency's decimals, or null for a unit without them (gold, SDR). */
const digitsOf = (currency: string): number | null => {
  try {
    return minorUnitOf(currency);
  } catch {
    return null;
  }
};

/** The scenario: an e-Fatura to a registered user (a return never TICARIFATURA), else e-Arşiv. */
const profileOf = (
  document: CommercialDocument,
  eInvoice: boolean
): EInvoiceProfile => {
  if (!eInvoice) return "EARSIVFATURA";
  return document.scenario === "TICARIFATURA" && document.role !== "return"
    ? "TICARIFATURA"
    : "TEMELFATURA";
};

/**
 * The invoice type the lines make, with what keeps the export from writing it. GİB takes neither
 * withheld VAT nor an exemption on an OZELMATRAH invoice; lines with ordinary VAT may share it.
 */
const invoiceTypeOf = (
  document: CommercialDocument,
  add: Collector
): EInvoiceType => {
  const withheld = document.taxes.some((tax) => tax.type === "tevkifat");
  let exempt = false;
  for (const tax of document.taxes) {
    if (tax.type !== "kdv" || tax.exemptionCode === null) continue;
    const kind = exemptionKindOf(tax.exemptionCode);
    if (kind === null)
      add("EXEMPTION_NOT_SUPPORTED", "lines.exemptionCode", {
        code: tax.exemptionCode,
      });
    else if (kind === "exempt") exempt = true;
  }
  let special = false;
  for (const line of document.lines) {
    if (line.specialVatBase !== null) {
      special = true;
      continue;
    }
    if (line.exemptionCode === null) continue;
    // A line with VAT leaves its code out of the breakdown: its code is read here.
    const kind = exemptionKindOf(line.exemptionCode);
    if (kind === "special")
      add(
        "SPECIAL_BASE_REQUIRED",
        "lines.specialVatBase",
        { code: line.exemptionCode },
        line.position
      );
    else if (kind === null && line.vatRate > 0)
      add(
        "EXEMPTION_NOT_SUPPORTED",
        "lines.exemptionCode",
        { code: line.exemptionCode },
        line.position
      );
  }
  let type: EInvoiceType;
  if (document.role === "return") {
    type = "IADE";
    if (withheld)
      add("INVOICE_TYPE_NOT_SUPPORTED", "invoiceKind", {
        type: "TEVKIFATIADE",
      });
  } else if (withheld) {
    type = "TEVKIFAT";
    if (exempt || special) add("INVOICE_TYPE_MIXED", "lines");
  } else if (special) {
    type = "OZELMATRAH";
    if (exempt) add("INVOICE_TYPE_MIXED", "lines");
  } else type = exempt ? "ISTISNA" : "SATIS";
  if (document.invoiceKind !== null && document.invoiceKind !== type)
    add("INVOICE_TYPE_MISMATCH", "invoiceKind", {
      given: document.invoiceKind,
      expected: type,
    });
  return type;
};

/** The company issuing the invoice as the UBL supplier, with what is missing of it. */
const supplierOf = (options: EInvoiceOptions, add: Collector): UblParty => {
  const supplier = options.supplier;
  const id = compactOf(supplier.taxNumber);
  const scheme =
    id.length === 10 && isVkn(id)
      ? "VKN"
      : id.length === 11 && isTckn(id)
        ? "TCKN"
        : null;
  if (scheme === null) add("SUPPLIER_TAX_NUMBER", "supplier.taxNumber");
  const legalName = textOf(supplier.legalName);
  const name = legalName === "" ? textOf(supplier.name) : legalName;
  if (name === "" && scheme !== "TCKN") add("SUPPLIER_NAME", "supplier.name");
  const taxOffice = textOf(supplier.taxOffice);
  if (taxOffice === "") add("SUPPLIER_TAX_OFFICE", "supplier.taxOffice");
  const district = textOf(supplier.district);
  const city = textOf(supplier.city);
  if (district === "" || city === "")
    add(
      "SUPPLIER_ADDRESS",
      district === "" ? "supplier.district" : "supplier.city"
    );
  const firstName = textOf(supplier.firstName);
  const lastName = textOf(supplier.lastName);
  if (scheme === "TCKN" && (firstName === "" || lastName === ""))
    add(
      "SUPPLIER_PERSON",
      firstName === "" ? "supplier.firstName" : "supplier.lastName"
    );
  return {
    scheme: scheme ?? "VKN",
    id,
    name: name === "" ? null : name,
    firstName,
    lastName,
    taxOffice,
    street: streetOf(supplier.address),
    district,
    city,
    postalCode: orNull(textOf(supplier.postalCode)),
    phone: orNull(textOf(supplier.phone)),
    email: orNull(textOf(supplier.email)),
  };
};

/**
 * Who the invoice is issued to as the UBL customer, with what is missing of it. The portal takes
 * the address as free text: a missing district or province is the file's issue only.
 */
const buyerOf = (
  document: CommercialDocument,
  options: PrepareOptions,
  add: Collector,
  purpose: Purpose
): UblParty => {
  const { buyer } = options;
  const party: PartyInput = buyer.party ??
    document.party ?? {
      name: "",
    };
  const country = textOf(party.country).toUpperCase();
  // A buyer abroad has no VKN or TCKN and no Turkish district: one issue says it all.
  const home = country === "" || country === HOME_COUNTRY;
  if (!home) add("BUYER_FOREIGN", "buyer.country");
  const check: Collector = home ? add : () => undefined;
  const name = textOf(party.name);
  if (name === "") check("BUYER_NAME", "buyer.name");
  const typed = compactOf(party.taxNumber);
  // A final consumer's e-Arşiv invoice may stand without his TCKN; an e-Fatura never.
  const id = typed === "" && !buyer.eInvoice ? UNKNOWN_TCKN : typed;
  const scheme =
    id.length === 10 && isVkn(id)
      ? "VKN"
      : id.length === 11 &&
          (isTckn(id) || (id === UNKNOWN_TCKN && !buyer.eInvoice))
        ? "TCKN"
        : null;
  if (scheme === null) check("BUYER_TAX_NUMBER", "buyer.taxNumber");
  const firstName = textOf(buyer.firstName);
  const lastName = textOf(buyer.lastName);
  if (scheme === "TCKN" && (firstName === "" || lastName === ""))
    check(
      "BUYER_PERSON",
      firstName === "" ? "buyer.firstName" : "buyer.lastName"
    );
  const district = textOf(party.district);
  const city = textOf(party.city);
  if (purpose === "file" && (district === "" || city === ""))
    check("BUYER_ADDRESS", district === "" ? "buyer.district" : "buyer.city");
  // A person is named by cac:Person; cac:PartyName then only carries a name of its own (a trade
  // name beside the owner's).
  const personName = `${firstName} ${lastName}`;
  return {
    scheme: scheme ?? "VKN",
    id,
    name:
      scheme === "TCKN" && name.replace(/\s+/g, " ") === personName
        ? null
        : name,
    firstName,
    lastName,
    taxOffice: orNull(textOf(party.taxOffice)),
    street: streetOf(party.address),
    district,
    city,
    postalCode: orNull(textOf(party.postalCode)),
    phone: orNull(textOf(party.phone)),
    email: orNull(textOf(party.email)),
  };
};

/**
 * What stops the document from being written (or typed into the portal), and the plan to write
 * it from: every issue at once, so a user corrects them in one go. A draft, a cancelled document
 * or one that is not a sales invoice or return gives only that issue. The portal issues no
 * e-Fatura: a buyer registered as an e-Fatura user is its issue.
 */
const prepare = (
  document: CommercialDocument,
  options: PrepareOptions,
  purpose: Purpose = "file"
): { issues: EInvoiceIssue[]; plan: Plan | null } => {
  const texts: CommercialDocumentTexts =
    options.texts ?? COMMERCIAL_DOCUMENT_TEXTS;
  const issues: EInvoiceIssue[] = [];
  const add: Collector = (code, field, values = {}, line = null) => {
    const message = fillText(texts.eInvoice[code], values);
    issues.push({
      code,
      line,
      field,
      message:
        line === null
          ? message
          : fillText(texts.eInvoice.lineIssue, { line, message }),
    });
  };
  const timeZone = options.timeZone ?? DEFAULT_TIME_ZONE;
  const profile = profileOf(document, options.buyer.eInvoice);
  const gate =
    document.storedStatus !== "final"
      ? "NOT_FINAL"
      : document.status === "cancelled" || document.status === "rejected"
        ? "CANCELLED"
        : document.direction !== "sales" ||
            (document.role !== "invoice" && document.role !== "return")
          ? "NOT_SALES_INVOICE"
          : null;
  if (gate !== null) {
    add(gate, "status");
    return { issues, plan: null };
  }
  if (document.internetSale !== null) add("INTERNET_SALE", "internetSale");
  const digits = digitsOf(document.currency);
  if (digits === null || digits > 2)
    add("CURRENCY_DIGITS", "currency", { currency: document.currency });
  if (document.currency !== BASE_CURRENCY && document.rate === null)
    add("RATE_REQUIRED", "rate");
  // A tax is written by GİB's code of it; a stopaj is no part of a sales invoice.
  for (const tax of document.taxes)
    if (
      tax.type === "stopaj" ||
      ((tax.type === "otv" || tax.type === "diger") &&
        findCode(TAX_TYPES, String(tax.code)) === null)
    )
      add("TAX_NOT_SUPPORTED", "lines", { tax: taxName(tax, texts) });
  const invoiceType = invoiceTypeOf(document, add);
  const returned = options.returned ?? [];
  if (invoiceType === "IADE") {
    if (returned.length === 0) add("RETURNED_REQUIRED", "returned");
    else if (
      returned.some(
        (invoice) => !isDocumentNumber(invoice.number) || !isDay(invoice.date)
      )
    )
      add("RETURNED_INVALID", "returned");
  }
  const supplier =
    purpose === "file" ? supplierOf(options as EInvoiceOptions, add) : null;
  if (purpose === "portal" && options.buyer.eInvoice)
    add("PORTAL_EINVOICE_BUYER", "buyer.eInvoice");
  const buyer = buyerOf(document, options, add, purpose);
  for (const line of document.lines)
    if (line.unitCode === null)
      add("LINE_UNIT", "lines.unitCode", {}, line.position);
  return {
    issues,
    plan: {
      profile,
      invoiceType,
      digits: digits ?? 2,
      supplier,
      buyer,
      returned,
      timeZone,
    },
  };
};

/**
 * What stops a final sales invoice or return from being written as GİB's UBL-TR invoice, as
 * Turkish sentences (empty: `eInvoiceXml` writes it). Missing company or customer details
 * (district, province, tax office, a person's names) are named one by one.
 */
const eInvoiceIssues = (
  document: CommercialDocument,
  options: EInvoiceOptions
): EInvoiceIssue[] => prepare(document, options).issues;

/** A tax of the invoice or of one of its lines, by GİB's code. */
type InvoiceTax = {
  readonly code: string;
  /** Null for a fixed amount. */
  readonly rate: Pct2 | null;
  readonly base: Kurus;
  readonly amount: Kurus;
};

/** The document's lines as calculated: their VAT bases, their taxes and their withheld shares. */
const lineResultsOf = (
  document: CommercialDocument
): readonly DocumentLineResult[] =>
  calculateCommercialDocument({
    date: document.date,
    currency: document.currency,
    rate: document.rate,
    pricesIncludeVat: document.pricesIncludeVat,
    vatRounding: document.vatRounding,
    documentDiscount: document.documentDiscountInput,
    lines: document.lines,
  }).result.lines;

/** A line's taxes beside VAT. */
const lineTaxesOf = (
  line: DocumentLine,
  { base, otherTaxes, otv }: DocumentLineResult
): InvoiceTax[] => [
  ...(line.otv === null
    ? []
    : [
        {
          code: String(line.otv.code),
          rate: line.otv.kind === "percent" ? line.otv.rate : null,
          base,
          amount: otv,
        },
      ]),
  ...otherTaxes,
];

/** The time of issue: the document's own, else the moment it was made final in `timeZone`. */
const issueTimeOf = (document: CommercialDocument, timeZone: string): string =>
  document.time === null
    ? instantToZonedTime(Date.parse(document.finalizedAt as string), {
        timeZone,
      }).time
    : `${document.time}:00`;

/** A party's address (`cac:PostalAddress`). */
const addressNode = (party: UblParty): XmlNode =>
  node("cac:PostalAddress", [
    optionalLeaf("cbc:StreetName", party.street),
    leaf("cbc:CitySubdivisionName", party.district),
    leaf("cbc:CityName", party.city),
    optionalLeaf("cbc:PostalZone", party.postalCode),
    node("cac:Country", [leaf("cbc:Name", "Türkiye")]),
  ]);

/** A party's identification (`cac:PartyIdentification`). */
const identificationNode = (party: UblParty): XmlNode =>
  node("cac:PartyIdentification", [
    leaf("cbc:ID", party.id, { schemeID: party.scheme }),
  ]);

/** A party (`cac:Party`), in the schema's order. */
const partyNode = (party: UblParty): XmlNode =>
  node("cac:Party", [
    identificationNode(party),
    party.name === null
      ? null
      : node("cac:PartyName", [leaf("cbc:Name", party.name)]),
    addressNode(party),
    party.taxOffice === null
      ? null
      : node("cac:PartyTaxScheme", [
          node("cac:TaxScheme", [leaf("cbc:Name", party.taxOffice)]),
        ]),
    party.phone === null && party.email === null
      ? null
      : node("cac:Contact", [
          optionalLeaf("cbc:Telephone", party.phone),
          optionalLeaf("cbc:ElectronicMail", party.email),
        ]),
    party.scheme === "TCKN"
      ? node("cac:Person", [
          leaf("cbc:FirstName", party.firstName),
          leaf("cbc:FamilyName", party.lastName),
        ])
      : null,
  ]);

/**
 * A final sales invoice or return as GİB's UBL-TR 1.2 invoice: an unsigned UTF-8 XML file that
 * passes GİB's schema and schematron (the e-Fatura package's; an e-Arşiv invoice its `earchive`
 * check). The scenario follows the buyer: a registered e-Fatura user gets an e-Fatura
 * (`TEMELFATURA`, or `TICARIFATURA` when the document's scenario says so), anyone else an e-Arşiv
 * invoice. Prices that include VAT are written without it (`invoiceFigures`): the line's base and
 * VAT and every total stay the document's. The ETTN is the document's id; the same document gives the same bytes. A document with
 * issues (`eInvoiceIssues`) is refused: a `CommercialDocumentError` `INVALID`, reason
 * `E_INVOICE_INVALID`, `details.issues` listing them.
 */
const eInvoiceXml = (
  document: CommercialDocument,
  options: EInvoiceOptions
): EInvoiceFile => {
  const prepared = prepare(document, options);
  const { issues } = prepared;
  const texts = options.texts ?? COMMERCIAL_DOCUMENT_TEXTS;
  if (issues.length > 0)
    throw commercialDocumentError(
      texts,
      "E_INVOICE_INVALID",
      { count: issues.length, first: (issues[0] as EInvoiceIssue).message },
      {
        fields: issues.map((issue) => ({
          field: issue.field,
          message: issue.message,
        })),
        details: { issues },
      }
    );
  // No issue: the document is a final sales invoice, so it was planned with its company.
  const plan = prepared.plan as Plan;
  const supplier = plan.supplier as UblParty;
  const { currency } = document;
  const money = (name: string, value: number): XmlNode =>
    leaf(name, amountOf(value, plan.digits), { currencyID: currency });
  const number = document.number as string;
  const uuid = document.id.toUpperCase();
  const exemptionNodes = (code: string | null): (XmlNode | null)[] =>
    code === null
      ? [null, null]
      : [
          leaf("cbc:TaxExemptionReasonCode", code),
          leaf(
            "cbc:TaxExemptionReason",
            (findCode(TAX_EXEMPTION_REASONS, code) as TaxExemptionReason).name
          ),
        ];
  const taxSubtotal = ({
    amount,
    base,
    code,
    exemptionCode = null,
    rate,
  }: InvoiceTax & { readonly exemptionCode?: string | null }): XmlNode =>
    node("cac:TaxSubtotal", [
      money("cbc:TaxableAmount", base),
      money("cbc:TaxAmount", amount),
      // A fixed amount has no percentage.
      rate === null ? null : leaf("cbc:Percent", percentOf(rate)),
      node("cac:TaxCategory", [
        ...exemptionNodes(exemptionCode),
        node("cac:TaxScheme", [
          leaf("cbc:Name", (findCode(TAX_TYPES, code) as TaxType).shortName),
          leaf("cbc:TaxTypeCode", code),
        ]),
      ]),
    ]);
  const withholdingSubtotal = (
    vat: Kurus,
    amount: Kurus,
    code: string,
    numerator: number,
    denominator: number
  ): XmlNode =>
    node("cac:TaxSubtotal", [
      money("cbc:TaxableAmount", vat),
      money("cbc:TaxAmount", amount),
      // GİB's schematron reads the share as a whole percentage after the code (`60150`).
      leaf("cbc:Percent", String((numerator * 100) / denominator)),
      node("cac:TaxCategory", [
        node("cac:TaxScheme", [
          leaf("cbc:Name", (findCode(WITHHOLDINGS, code) as Withholding).name),
          leaf("cbc:TaxTypeCode", code),
        ]),
      ]),
    ]);
  const calculated = lineResultsOf(document);
  const figures = invoiceFigures(document, plan.digits);
  const lineNode = (line: DocumentLine, index: number): XmlNode => {
    const result = calculated[index] as DocumentLineResult;
    const others = lineTaxesOf(line, result);
    const { price, gross, discount } = figures.lines[index] as LineFigures;
    return node("cac:InvoiceLine", [
      leaf("cbc:ID", String(line.position)),
      optionalLeaf("cbc:Note", line.note),
      leaf("cbc:InvoicedQuantity", quantityOf(line.quantity), {
        unitCode: line.unitCode as string,
      }),
      money("cbc:LineExtensionAmount", line.baseAmount),
      discount === 0
        ? null
        : node("cac:AllowanceCharge", [
            leaf("cbc:ChargeIndicator", "false"),
            money("cbc:Amount", discount),
            money("cbc:BaseAmount", gross),
          ]),
      node("cac:TaxTotal", [
        money(
          "cbc:TaxAmount",
          others.reduce(
            (sum, { amount }) => sum + amount,
            line.vatAmount as number
          )
        ),
        taxSubtotal({
          code: VAT_CODE,
          base: result.vatBase,
          amount: line.vatAmount,
          rate: line.vatRate,
          exemptionCode: line.exemptionCode,
        }),
        ...others.map((tax) => taxSubtotal(tax)),
      ]),
      line.withholdingAmount === 0
        ? null
        : node("cac:WithholdingTaxTotal", [
            money("cbc:TaxAmount", line.withholdingAmount),
            withholdingSubtotal(
              line.vatAmount,
              line.withholdingAmount,
              result.withholdingCode as string,
              result.withholdingNumerator as number,
              result.withholdingDenominator as number
            ),
          ]),
      node("cac:Item", [
        leaf("cbc:Name", line.description),
        line.itemCode === null
          ? null
          : node("cac:SellersItemIdentification", [
              leaf("cbc:ID", line.itemCode),
            ]),
      ]),
      node("cac:Price", [
        leaf("cbc:PriceAmount", priceOf(price.value, price.scale), {
          currencyID: currency,
        }),
      ]),
    ]);
  };
  // No issue: what is not withheld VAT is VAT, ÖTV or a tax of GİB's list.
  const taxRows = document.taxes.filter((tax) => tax.type !== "tevkifat");
  const withholdingRows = document.taxes.filter(
    (tax) => tax.type === "tevkifat"
  );
  const { totals } = document;
  const root = node(
    "Invoice",
    [
      node("ext:UBLExtensions", [
        node("ext:UBLExtension", [
          node("ext:ExtensionContent", [EXTENSION_PLACEHOLDER]),
        ]),
      ]),
      leaf("cbc:UBLVersionID", "2.1"),
      leaf("cbc:CustomizationID", "TR1.2"),
      leaf("cbc:ProfileID", plan.profile),
      leaf("cbc:ID", number),
      leaf("cbc:CopyIndicator", "false"),
      leaf("cbc:UUID", uuid),
      leaf("cbc:IssueDate", document.date),
      leaf("cbc:IssueTime", issueTimeOf(document, plan.timeZone)),
      leaf("cbc:InvoiceTypeCode", plan.invoiceType),
      optionalLeaf("cbc:Note", document.note),
      leaf("cbc:DocumentCurrencyCode", currency),
      leaf("cbc:LineCountNumeric", String(document.lines.length)),
      ...plan.returned.map((invoice) =>
        node("cac:BillingReference", [
          node("cac:InvoiceDocumentReference", [
            leaf("cbc:ID", invoice.number),
            leaf("cbc:IssueDate", invoice.date),
            leaf("cbc:DocumentTypeCode", "IADE"),
          ]),
        ])
      ),
      node("cac:Signature", [
        leaf("cbc:ID", supplier.id, { schemeID: "VKN_TCKN" }),
        node("cac:SignatoryParty", [
          identificationNode(supplier),
          addressNode(supplier),
        ]),
        node("cac:DigitalSignatureAttachment", [
          node("cac:ExternalReference", [leaf("cbc:URI", "#Signature")]),
        ]),
      ]),
      node("cac:AccountingSupplierParty", [partyNode(supplier)]),
      node("cac:AccountingCustomerParty", [partyNode(plan.buyer)]),
      document.dueDate === null && document.paymentMethod === null
        ? null
        : node("cac:PaymentTerms", [
            optionalLeaf("cbc:Note", document.paymentMethod),
            optionalLeaf("cbc:PaymentDueDate", document.dueDate),
          ]),
      currency === BASE_CURRENCY
        ? null
        : node("cac:PricingExchangeRate", [
            leaf("cbc:SourceCurrencyCode", currency),
            leaf("cbc:TargetCurrencyCode", BASE_CURRENCY),
            leaf("cbc:CalculationRate", rateOf(document.rate as number)),
            optionalLeaf("cbc:Date", document.rateDate),
          ]),
      node("cac:TaxTotal", [
        money(
          "cbc:TaxAmount",
          totals.vatTotal + totals.otvTotal + totals.otherTaxTotal
        ),
        ...taxRows.map((tax) =>
          taxSubtotal({
            ...tax,
            code: tax.type === "kdv" ? VAT_CODE : (tax.code as string),
          })
        ),
      ]),
      withholdingRows.length === 0
        ? null
        : node("cac:WithholdingTaxTotal", [
            money("cbc:TaxAmount", totals.withholdingTotal),
            ...withholdingRows.map((tax) =>
              withholdingSubtotal(
                tax.base,
                tax.amount,
                tax.code as string,
                tax.numerator as number,
                tax.denominator as number
              )
            ),
          ]),
      node("cac:LegalMonetaryTotal", [
        money("cbc:LineExtensionAmount", figures.lineTotal),
        money("cbc:TaxExclusiveAmount", totals.subtotal),
        money("cbc:TaxInclusiveAmount", totals.grandTotal),
        figures.discountTotal === 0
          ? null
          : money("cbc:AllowanceTotalAmount", figures.discountTotal),
        money("cbc:PayableAmount", totals.payable),
      ]),
      ...document.lines.map(lineNode),
    ],
    {
      xmlns: NAMESPACES.invoice,
      "xmlns:cac": NAMESPACES.cac,
      "xmlns:cbc": NAMESPACES.cbc,
      "xmlns:ext": NAMESPACES.ext,
      "xmlns:xsi": NAMESPACES.xsi,
      "xsi:schemaLocation": `${NAMESPACES.invoice} UBL-Invoice-2.1.xsd`,
    }
  );
  return {
    xml: xmlDocument(root),
    fileName: `${number}.xml`,
    profile: plan.profile,
    invoiceType: plan.invoiceType,
    number,
    uuid,
  };
};

export type { PrepareOptions, Purpose, UblParty };
export {
  eInvoiceIssues,
  eInvoiceXml,
  lineResultsOf,
  lineTaxesOf,
  prepare,
  UNKNOWN_TCKN,
};
