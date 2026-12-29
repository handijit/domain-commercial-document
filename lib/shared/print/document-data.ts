import { fillText, formatKurus } from "@handijitcom/app-kit";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2, Price4, Qty4, Rate6 } from "@handijitcom/decimal";
import type { DocumentCompany } from "@handijitcom/document-theme";
import type { TaxBreakdownRow } from "@handijitcom/domain-tax";
import { formatPhone } from "@handijitcom/tr";
import { findCode, UNIT_CODES } from "@handijitcom/tr-codes";

import type {
  BaseTotals,
  CommercialDocument,
  DocumentRole,
  DocumentTotals,
  InternetSale,
  Party,
  QuoteOption,
  Shipment,
} from "../../types/model";
import { breakdownRows, isWithheld, taxName } from "../breakdown";
import type { BreakdownRow } from "../breakdown";
import { COMMERCIAL_DOCUMENT_TEXTS } from "../texts";
import type { CommercialDocumentTexts } from "../texts";

/** GİB's "İstisna Olmayan Diğer": a line without VAT that no exemption covers. */
const NO_EXEMPTION = "351";

/** A line as a template reads it (`lines[]`). */
type PrintLine = {
  /** From 1. */
  readonly number: number;
  readonly code: string | null;
  readonly name: string;
  readonly quantity: Qty4;
  /** The unit as a page writes it (`adet`, `kg`); empty for a code without a name. */
  readonly unit: string;
  /**
   * As the document's prices are, with VAT or without it, `discount` and `amount` too:
   * `quantity × unitPrice − discount` is `amount`. VAT and the discount of the whole document stand
   * in the breakdown only.
   */
  readonly unitPrice: Price4;
  readonly discountRates: readonly Pct2[];
  /** What the line's own discounts took off it; the document's is not spread over the lines. */
  readonly discount: Kurus;
  readonly vatRate: Pct2;
  readonly vat: Kurus;
  /** What the line costs before the document's discount, on the document's own price basis. */
  readonly amount: Kurus;
  readonly total: Kurus;
  readonly lotCode: string | null;
  /** The serial numbers, comma separated; null when none. */
  readonly serials: string | null;
  readonly deliveryDate: string | null;
  readonly note: string | null;
  /** The quote option's name the line belongs to, or null for a line every option shares. */
  readonly option: string | null;
  /** Listed outside the offer's price (hariç): it has no amount. */
  readonly excluded: boolean;
};

/** A row of the breakdown as a template reads it (`taxes[]`). */
type PrintTax = {
  readonly label: string;
  readonly code: string | null;
  readonly rate: Pct2 | null;
  /** A withholding's share (`4/10`), else null. */
  readonly share: string | null;
  readonly exemptionCode: string | null;
  readonly base: Kurus;
  readonly amount: Kurus;
  /** Taken off the grand total instead of being in it (VAT withholding, stopaj). */
  readonly isWithheld: boolean;
  /**
   * Only on the row of a special VAT base (özel matrah), whose label names both: its GİB code
   * (801–812; `exemptionCode` is null, it is no exemption) and what VAT is not taken on.
   */
  readonly specialBaseCode?: string;
  readonly outsideVatBase?: Kurus;
};

/** A code of GİB's list (`NIU`), as opposed to a unit in the user's own words. */
const UNIT_CODE = /^[A-Z0-9]{2,3}$/;

/** A unit's name for a page: the texts', else GİB's; a code nobody named is not printed. */
const unitNameOf = (
  code: string | null,
  texts: CommercialDocumentTexts
): string => {
  if (code === null) return "";
  return (
    texts.print.units[code] ??
    findCode(UNIT_CODES, code)?.name.toLocaleLowerCase("tr") ??
    (UNIT_CODE.test(code) ? "" : code)
  );
};

/** What a line's own discounts took off it, without what came from an earlier document's whole. */
const ownDiscountOf = (line: CommercialDocument["lines"][number]): Kurus =>
  (line.lineDiscount -
    Math.min(line.lineDiscount, line.carriedDiscount?.amount ?? 0)) as Kurus;

/**
 * What a line costs after its own discounts, on the document's own price basis. The discount of
 * a whole document, this one's or an earlier one's, is a row of the breakdown, never on the lines.
 */
const lineAmountOf = (line: CommercialDocument["lines"][number]): Kurus =>
  (line.grossAmount - ownDiscountOf(line)) as Kurus;

const isFilled = (value: string | null | undefined): boolean =>
  value !== null && value !== undefined && value.trim() !== "";

/** The record a document is about as a box names it: `{ label: "Plaka", value: "34 ABC 123" }`. */
type PrintAbout = {
  readonly label: string;
  /** Empty when the record does not say: the box is not printed. */
  readonly value: string;
};

/** The papers the reader pays the business by: an invoice, and an offer that asks for the money. */
const PAID_ROLES: readonly DocumentRole[] = [
  "invoice",
  "quote",
  "proforma",
  "order",
];

/** What the templates read (`commercialDocumentTemplates`); a program's own template too. */
type CommercialDocumentPrintData = {
  /** For the theme's letterhead (`{{> letterhead}}`): the program's own company only (ORTAK §15). */
  readonly company: DocumentCompany;
  /** For the letterhead: the type's name, and the number with a draft's or a void stamp. */
  readonly document: { readonly title: string; readonly subtitle: string };
  readonly facts: {
    readonly id: string;
    readonly type: string;
    readonly role: DocumentRole;
    readonly typeLabel: string;
    readonly number: string | null;
    readonly revisionNo: number;
    readonly date: string;
    readonly time: string | null;
    readonly dueDate: string | null;
    readonly validUntil: string | null;
    readonly deliveryDate: string | null;
    readonly deliveryTerms: string | null;
    readonly paymentMethod: string | null;
    readonly currency: string;
    /** Whether the amounts are lira (the amount in words is printed then). */
    readonly isLira: boolean;
    readonly rate: Rate6 | null;
    readonly scenario: string | null;
    readonly invoiceKind: string | null;
    readonly note: string | null;
    /** Whether withholding or stopaj leaves less to pay than the total. */
    readonly withheld: boolean;
    /** A draft's or a cancelled document's stamp; null when final. */
    readonly stamp: string | null;
    /** The recorded e-document's number and ETTN (`recordEDocument`), or null. */
    readonly eDocumentNumber: string | null;
    readonly eDocumentUuid: string | null;
    /** The number of the printed form it was written on (`recordFormNumber`), or null. */
    readonly formNumber: string | null;
    /** The other side's number of the paper: a supplier's irsaliye on a goods receipt; or null. */
    readonly externalRef: string | null;
    /** The business's own record of what came in: a dispatch of the buying side. */
    readonly isGoodsReceipt: boolean;
    /** Whether a line has a delivery day of its own: without one the column is left out. */
    readonly hasDeliveryDates: boolean;
    /** Whether a line has a code, and a discount: without one the column is left out. */
    readonly hasCodes: boolean;
    readonly hasDiscounts: boolean;
    /** Whether the party has a tax office or number: an empty box is not printed. */
    readonly hasTaxNumber: boolean;
    /** Whether the reader is to pay it to the business: its bank accounts are printed then. */
    readonly isPaidToUs: boolean;
  };
  readonly party: Party | null;
  /** The party's address in one line (address, district, city). */
  readonly partyAddress: string;
  /** What the document is for in one line ("34 TIB 45 · IE000002"), or empty. */
  readonly purpose: string;
  /** The records the document is about (a plate and a vehicle, a room), a box each. */
  readonly about: readonly PrintAbout[];
  readonly shipment: Shipment | null;
  /** An e-Arşiv invoice's internet sale fields, or null. */
  readonly internetSale: InternetSale | null;
  /** A quote's options side by side, each with its totals; empty when it has none. */
  readonly options: readonly QuoteOption[];
  readonly lines: readonly PrintLine[];
  readonly taxes: readonly PrintTax[];
  /**
   * The amounts as the totals block lists them, signed: the lines without VAT, the discount, each
   * tax, the grand total, then what is withheld and what is left to pay.
   */
  readonly breakdown: readonly BreakdownRow[];
  readonly totals: DocumentTotals;
  /** The lira totals of a foreign document; null for a lira one. */
  readonly baseTotals: BaseTotals | null;
};

/** What `commercialDocumentPrintData` takes besides the document. */
type PrintDataOptions = {
  /** The program's own company (`data_company`), for the letterhead and the footer. */
  readonly company: DocumentCompany;
  /** The program's words (`mergeCommercialDocumentTexts`); default the Turkish ones. */
  readonly texts?: CommercialDocumentTexts;
  /** What the document is for, one line in the program's words; none prints nothing. */
  readonly purpose?: string;
  /** The records the document is about, in the order of their boxes; one without a value is left out. */
  readonly about?: readonly PrintAbout[];
};

/** The part of a document's print data that changes after it is final (`live` of doc-template). */
type CommercialDocumentLiveData = {
  readonly document: Pick<CommercialDocumentPrintData["document"], "subtitle">;
  readonly facts: Pick<
    CommercialDocumentPrintData["facts"],
    "stamp" | "eDocumentNumber" | "eDocumentUuid" | "formNumber"
  >;
};

/**
 * What is born after a document is final, as it stands now: its cancellation's stamp (in the
 * letterhead's subtitle too, beside the number), the recorded e-document's number and ETTN, and
 * the printed form's number.
 * The `live` of an output whose final documents are kept as first printed
 * (`@handijitcom/doc-template`'s `createOutputs`); nothing of the document's own content.
 */
const commercialDocumentLiveData = (
  document: Pick<
    CommercialDocument,
    | "status"
    | "storedStatus"
    | "number"
    | "eDocumentNumber"
    | "eDocumentUuid"
    | "formNumber"
  >,
  { texts = COMMERCIAL_DOCUMENT_TEXTS }: Pick<PrintDataOptions, "texts"> = {}
): CommercialDocumentLiveData => {
  const stamp =
    document.status === "cancelled"
      ? texts.print.cancelled
      : document.storedStatus === "final"
        ? null
        : texts.print.draft;
  const number =
    document.number === null
      ? ""
      : fillText(texts.print.number, { number: document.number });
  return {
    document: {
      subtitle: [number, stamp ?? ""].filter((part) => part !== "").join(" · "),
    },
    facts: {
      stamp,
      eDocumentNumber: document.eDocumentNumber,
      eDocumentUuid: document.eDocumentUuid,
      formNumber: document.formNumber,
    },
  };
};

/**
 * Which paper of a document is kept, for the `frozen` of doc-template's `createOutputs`: false for
 * a draft, true for a final document as it was issued. An order whose discount was changed since has
 * a paper of its own for each discount; the ones printed before stay.
 */
const commercialDocumentPaper = ({
  documentDiscountInput: discount,
  isDiscountChanged,
  storedStatus,
}: Pick<
  CommercialDocument,
  "documentDiscountInput" | "isDiscountChanged" | "storedStatus"
>): boolean | string => {
  if (storedStatus !== "final") return false;
  if (!isDiscountChanged) return true;
  if (discount === null) return "discount-none";
  return "rate" in discount
    ? `discount-rate-${String(discount.rate)}`
    : `discount-amount-${String(discount.amount)}`;
};

/**
 * A dispatch's lines as its paper lists them: goods that differ in nothing the paper says (the same
 * product of the same lot, shipped box by box) are one row with their quantities added up. The
 * amounts, which this paper does not print, are added up too.
 */
const joinedLines = (lines: readonly PrintLine[]): PrintLine[] => {
  const rows = new Map<string, PrintLine>();
  for (const line of lines) {
    const { code, deliveryDate, excluded, lotCode, name, note, option } = line;
    const key = JSON.stringify([
      code,
      name,
      line.unit,
      line.unitPrice,
      line.vatRate,
      line.discountRates,
      lotCode,
      // Every serial number is one good: such lines stay as they are.
      line.serials === null ? null : line.number,
      deliveryDate,
      note,
      option,
      excluded,
    ]);
    const row = rows.get(key);
    rows.set(
      key,
      row === undefined
        ? { ...line, number: rows.size + 1 }
        : {
            ...row,
            quantity: (row.quantity + line.quantity) as Qty4,
            discount: (row.discount + line.discount) as Kurus,
            vat: (row.vat + line.vat) as Kurus,
            amount: (row.amount + line.amount) as Kurus,
            total: (row.total + line.total) as Kurus,
          }
    );
  }
  return [...rows.values()];
};

/**
 * A document as the data its template reads (`@handijitcom/doc-template`): plain values at the
 * data contract's scales, which the template's formats write (`money`, `quantity`, `pct`, `day`).
 * The document is read whole (`get`), its lines and breakdown included.
 */
const commercialDocumentPrintData = (
  document: CommercialDocument,
  {
    company,
    texts = COMMERCIAL_DOCUMENT_TEXTS,
    purpose = "",
    about = [],
  }: PrintDataOptions
): CommercialDocumentPrintData => {
  // A sector package's type is named in the program's texts (`mergeCommercialDocumentTexts`).
  const label = texts.types[document.type] ?? document.type;
  const titles: Readonly<Record<string, string | undefined>> =
    texts.print.titles;
  const live = commercialDocumentLiveData(document, { texts });
  const optionName = new Map(
    document.options.map((option) => [option.key, option.name])
  );
  const lines = document.lines.map((line): PrintLine => {
    return {
      number: line.position,
      code: line.itemCode,
      name: line.description,
      quantity: line.quantity,
      unit: unitNameOf(line.unitCode, texts),
      unitPrice: line.unitPrice,
      discountRates: line.discountRates,
      discount: ownDiscountOf(line),
      vatRate: line.vatRate,
      vat: line.vatAmount,
      amount: lineAmountOf(line),
      total: line.lineTotal,
      lotCode: line.lotCode,
      serials:
        line.serialNumbers.length === 0 ? null : line.serialNumbers.join(", "),
      deliveryDate: line.deliveryDate,
      note: line.note,
      option:
        line.option === null
          ? null
          : (optionName.get(line.option) ?? line.option),
      excluded: line.inclusion === "excluded",
    };
  });
  const specialBaseOf = (tax: TaxBreakdownRow): Partial<PrintTax> => {
    if (tax.outsideVatBase === undefined) return {};
    // A special base's lines always have its code.
    const code = tax.exemptionCode as string;
    return {
      label: fillText(texts.print.specialBase, {
        base: formatKurus(tax.base),
        outside: formatKurus(tax.outsideVatBase),
        code,
      }),
      exemptionCode: null,
      specialBaseCode: code,
      outsideVatBase: tax.outsideVatBase,
    };
  };
  const taxes = document.taxes.map((tax): PrintTax => ({
    label: taxName(tax, texts),
    code: tax.code,
    rate: tax.rate,
    share:
      tax.numerator === null || tax.denominator === null
        ? null
        : `${String(tax.numerator)}/${String(tax.denominator)}`,
    exemptionCode:
      tax.exemptionCode === NO_EXEMPTION ? null : tax.exemptionCode,
    base: tax.base,
    amount: tax.amount,
    isWithheld: isWithheld(tax),
    ...specialBaseOf(tax),
  }));
  const isLira = document.currency === BASE_CURRENCY;
  const party = document.party;
  return {
    company,
    document: {
      // A dispatch is not printed under the name of the tax document it does not replace.
      title: titles[document.type] ?? label,
      ...live.document,
    },
    facts: {
      id: document.id,
      type: document.type,
      role: document.role,
      typeLabel: label,
      number: document.number,
      revisionNo: document.revisionNo,
      date: document.date,
      time: document.time,
      dueDate: document.dueDate,
      validUntil: document.validUntil,
      deliveryDate: document.deliveryDate,
      deliveryTerms: document.deliveryTerms,
      paymentMethod: document.paymentMethod,
      currency: document.currency,
      isLira,
      rate: isLira ? null : document.rate,
      scenario: document.scenario,
      invoiceKind: document.invoiceKind,
      note: document.note,
      withheld: document.totals.payable !== document.totals.grandTotal,
      externalRef: document.externalRef,
      isGoodsReceipt:
        document.role === "dispatch" && document.direction === "purchase",
      hasDeliveryDates: lines.some(({ deliveryDate }) => deliveryDate !== null),
      hasCodes: lines.some(({ code }) => isFilled(code)),
      hasDiscounts: lines.some(
        ({ discount, discountRates }) =>
          discount !== 0 || discountRates.some((rate) => rate !== 0)
      ),
      hasTaxNumber:
        party !== null &&
        (isFilled(party.taxOffice) || isFilled(party.taxNumber)),
      isPaidToUs:
        document.direction === "sales" && PAID_ROLES.includes(document.role),
      ...live.facts,
    },
    purpose: purpose.trim(),
    about: about.filter(({ value }) => isFilled(value)),
    party:
      party === null
        ? null
        : { ...party, phone: formatPhone(party.phone) ?? party.phone },
    partyAddress:
      party === null
        ? ""
        : [party.address, party.district, party.city]
            .filter((part): part is string => part !== null && part !== "")
            .join(", "),
    shipment: document.shipment,
    internetSale: document.internetSale,
    options: document.options,
    lines: document.role === "dispatch" ? joinedLines(lines) : lines,
    taxes,
    breakdown: breakdownRows(document, texts),
    totals: document.totals,
    baseTotals: isLira ? null : document.baseTotals,
  };
};

/** The number of the sevk irsaliyesi a dispatch's goods left with (`recordDispatchNumber`), or null. */
const dispatchNumberOf = (
  document: Pick<CommercialDocument, "eDocumentNumber" | "formNumber">
): string | null => document.eDocumentNumber ?? document.formNumber;

export {
  dispatchNumberOf,
  commercialDocumentLiveData,
  commercialDocumentPaper,
  commercialDocumentPrintData,
  lineAmountOf,
  unitNameOf,
};
export type {
  PrintAbout,
  CommercialDocumentLiveData,
  CommercialDocumentPrintData,
  PrintDataOptions,
  PrintLine,
  PrintTax,
};
