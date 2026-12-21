import { isVkn } from "@handijitcom/tr";
import { expect } from "vitest";

import { eInvoiceXml } from "../../lib/index";
import type {
  CommercialDocument,
  EInvoiceBuyer,
  EInvoiceFile,
  EInvoiceOptions,
  EInvoiceSupplier,
} from "../../lib/index";
import { validateInvoiceSchematron, validateInvoiceXsd } from "./ubl/index";

/** The first valid VKN with these nine digits. */
const vkn = (nine: string): string =>
  [..."0123456789"].map((digit) => `${nine}${digit}`).find(isVkn) as string;

/** The company issuing the invoices. */
const SUPPLIER: EInvoiceSupplier = {
  name: "Usta Oto",
  legalName: "Usta Otomotiv Servis Ticaret Limited Şirketi",
  taxNumber: vkn("123456789"),
  taxOffice: "Kadıköy",
  address: "Bağdat Caddesi No: 12\nKat 2",
  district: "Kadıköy",
  city: "İstanbul",
};

/** A final consumer who gives no TCKN: an e-Arşiv invoice. */
const PERSON: EInvoiceBuyer = {
  eInvoice: false,
  party: { name: "Şükrü Öztürk", district: "Çankaya", city: "Ankara" },
  firstName: "Şükrü",
  lastName: "Öztürk",
};

/** A registered e-Fatura user. */
const FIRM: EInvoiceBuyer = {
  eInvoice: true,
  party: {
    name: "Anadolu Lojistik Anonim Şirketi",
    taxNumber: vkn("987654321"),
    taxOffice: "Ulus",
    address: "Sanayi Cad. 44",
    district: "Altındağ",
    city: "Ankara",
  },
};

/** What GİB's schema and schematron say of a file (`TODAY` is the day it is checked on). */
const gibIssues = (file: Pick<EInvoiceFile, "xml" | "profile">): unknown[] => [
  ...validateInvoiceXsd(file.xml),
  ...validateInvoiceSchematron(file.xml, {
    type: file.profile === "EARSIVFATURA" ? "earchive" : "efatura",
    today: "2026-12-20",
  }),
];

/** The file of a document, checked against GİB's schema and schematron. */
const validFile = (
  document: CommercialDocument,
  buyer: EInvoiceBuyer = PERSON,
  more: Partial<EInvoiceOptions> = {}
): EInvoiceFile => {
  const file = eInvoiceXml(document, { supplier: SUPPLIER, buyer, ...more });
  expect(gibIssues(file)).toEqual([]);
  return file;
};

/** The texts of every element with this name, in order. */
const valuesOf = (xml: string, name: string): string[] =>
  [
    ...xml.matchAll(new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`, "g")),
  ].map((match) => match[1] as string);

export { FIRM, gibIssues, PERSON, SUPPLIER, validFile, valuesOf, vkn };
