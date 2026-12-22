import {
  asKurus,
  asPct2,
  asPrice4,
  asQty4,
  mulDiv,
  parseDecimalText,
} from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import type { OtherTaxInput, OtvInput } from "@handijitcom/domain-tax";
import { findCode, TAX_TYPES } from "@handijitcom/tr-codes";

import type {
  ReceivedInvoice,
  ReceivedInvoiceLine,
} from "../../types/e-invoice";
import type { OtherTaxTotal } from "../../types/model";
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

/** GİB's code of VAT (KDV) in `TaxTypeCode`. */
const VAT_CODE = "0015";

/** GİB's codes of the ÖTV lists. */
const OTV_CODES: readonly string[] = [
  "0071",
  "0073",
  "0074",
  "0075",
  "0076",
  "0077",
  "9077",
];

/** The taxes GİB's list has that are withheld from what is paid: stopaj, and ÖTV's (4171). */
const WITHHELD_CODES: readonly string[] = ["0003", "0011", "4171"];

/** A `cac:TaxSubtotal`: what the file says of one tax. */
type Subtotal = {
  readonly code: string;
  readonly name: string;
  /** Percent at `Pct2`; 0 when the file gives none (a fixed amount). */
  readonly rate: number;
  readonly base: number;
  readonly amount: number;
};

const subtotalsOf = (
  parent: XmlElement,
  total: "TaxTotal" | "WithholdingTaxTotal"
): Subtotal[] =>
  childrenOf(parent, total)
    .flatMap((each) => childrenOf(each, "TaxSubtotal"))
    .map((each) => ({
      code: textAt(each, "TaxCategory", "TaxScheme", "TaxTypeCode"),
      name: textAt(each, "TaxCategory", "TaxScheme", "Name"),
      rate: numberAt(each, 2, "Percent"),
      base: numberAt(each, 2, "TaxableAmount"),
      amount: numberAt(each, 2, "TaxAmount"),
    }));

/**
 * A line's ÖTV and other taxes as a draft's line takes them: by their rate when it gives the
 * file's amount, else as an amount per unit. What VAT is taken on beyond the line's amount says
 * which of them are in the VAT base.
 */
const lineTaxesOf = (
  taxes: readonly Subtotal[],
  base: number,
  quantity: number,
  vatBase: number
): Pick<ReceivedInvoiceLine, "otherTaxes" | "otv"> => {
  let otv: OtvInput | null = null;
  const otherTaxes: OtherTaxInput[] = [];
  let taxed = vatBase - base;
  for (const { amount, code, rate } of taxes) {
    if (code === VAT_CODE || WITHHELD_CODES.includes(code) || amount === 0)
      continue;
    const how =
      mulDiv(base, rate, 10_000) === amount || quantity === 0
        ? ({ kind: "percent", rate: asPct2(rate) } as const)
        : ({
            kind: "fixed",
            perUnit: asPrice4(mulDiv(amount, 1_000_000, quantity)),
          } as const);
    const inVatBase = amount <= taxed;
    if (inVatBase) taxed -= amount;
    if (otv === null && OTV_CODES.includes(code)) otv = { ...how, code };
    else otherTaxes.push({ ...how, code, inVatBase });
  }
  return { otv, otherTaxes };
};

/** A line's VAT withholding: GİB's code and its share of the VAT. */
const withholdingOf = (
  withheld: Subtotal | undefined
): ReceivedInvoiceLine["withholding"] =>
  withheld === undefined
    ? null
    : {
        code: withheld.code,
        numerator: withheld.rate / 1000,
        denominator: 10,
      };

/** What the file's taxes beside VAT come to, each under its name. */
const otherTotalsOf = (taxes: readonly Subtotal[]): OtherTaxTotal[] => {
  const found = new Map<string, number>();
  for (const { amount, code, name } of taxes) {
    if (code === VAT_CODE || amount === 0) continue;
    const title = findCode(TAX_TYPES, code)?.title ?? name;
    found.set(
      title,
      (found.get(title) ?? 0) +
        (WITHHELD_CODES.includes(code) ? -amount : amount)
    );
  }
  return [...found].map(([name, amount]) => ({
    name,
    amount: asKurus(amount),
  }));
};

const lineOf = (line: XmlElement): ReceivedInvoiceLine => {
  const item = childAt(line, "Item");
  const quantity = childAt(line, "InvoicedQuantity");
  const taxes = subtotalsOf(line, "TaxTotal");
  const vat = taxes.find(({ code }) => code === VAT_CODE);
  const amount = numberAt(line, 2, "LineExtensionAmount");
  const units = numberAt(line, 4, "InvoicedQuantity");
  return {
    name: textAt(item, "Name"),
    sellerCode: orNull(textAt(item, "SellersItemIdentification", "ID")),
    buyerCode: orNull(textAt(item, "BuyersItemIdentification", "ID")),
    manufacturerCode: orNull(
      textAt(item, "ManufacturersItemIdentification", "ID")
    ),
    gtin: orNull(textAt(item, "StandardItemIdentification", "ID")),
    quantity: asQty4(units),
    unitCode: quantity?.attributes["unitCode"] ?? null,
    unitPrice: asPrice4(numberAt(line, 4, "Price", "PriceAmount")),
    discountAmount: asKurus(
      childrenOf(line, "AllowanceCharge")
        .filter((each) => textAt(each, "ChargeIndicator") === "false")
        .reduce((sum, each) => sum + numberAt(each, 2, "Amount"), 0)
    ),
    amount: asKurus(amount),
    vatRate: asPct2(vat?.rate ?? 0),
    specialVatBase:
      vat !== undefined && vat.base > 0 && vat.base < amount
        ? asKurus(vat.base)
        : null,
    ...lineTaxesOf(taxes, amount, units, vat?.base ?? amount),
    withholding: withholdingOf(subtotalsOf(line, "WithholdingTaxTotal")[0]),
  };
};

/**
 * A received e-invoice's UBL-TR file (e-Fatura or e-Arşiv, from any integrator) as what a purchase
 * invoice is drafted from: the supplier, the number, the day, and each line with the codes an item
 * is matched by. Amounts are the file's own, prices without VAT as UBL has them; its other taxes are not in `vat`. A text that is not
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
  const taxes = subtotalsOf(root, "TaxTotal");
  const sumOf = (rows: readonly Subtotal[]): Kurus =>
    asKurus(rows.reduce((sum, { amount }) => sum + amount, 0));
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
      vat: sumOf(taxes.filter(({ code }) => code === VAT_CODE)),
      otherTaxes: otherTotalsOf(taxes),
      withholding: sumOf(subtotalsOf(root, "WithholdingTaxTotal")),
      payable: asKurus(numberAt(totals, 2, "PayableAmount")),
    },
  };
};

export { readReceivedInvoice };
