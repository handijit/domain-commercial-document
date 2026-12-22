import {
  fillText,
  formatDay,
  formatKurus,
  formatScaled,
} from "@handijitcom/app-kit";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import type { DocumentLineResult } from "@handijitcom/domain-tax";
import { toTitleTr } from "@handijitcom/tr";
import {
  findCode,
  getCurrency,
  TAX_EXEMPTION_REASONS,
  TAX_TYPES,
  UNIT_CODES,
  WITHHOLDINGS,
} from "@handijitcom/tr-codes";

import type {
  EArchivePortalField,
  EArchivePortalLine,
  EArchivePortalOptions,
  EArchivePortalSheet,
} from "../../types/e-invoice";
import type { CommercialDocument } from "../../types/model";
import { COMMERCIAL_DOCUMENT_TEXTS } from "../texts";
import { taxName } from "../breakdown";
import { lineVatBase } from "../calculate";
import { lineResultsOf, lineTaxesOf, prepare } from "./e-invoice";
import type { UblParty } from "./e-invoice";
import { invoiceFigures } from "./figures";
import type { LineFigures } from "./figures";

// GİB's free e-Arşiv portal takes no file: the user types each invoice into its form by hand.
// The sheet is that form filled from a final sales invoice, field by field in the portal's order,
// each value as it is typed there (amounts in Turkish digits without the currency), so the user
// copies them one at a time. The order and the labels follow GİB's own guide to the portal's
// invoice form ("e-Arşiv Fatura uygulamasına dâhil olmayan mükelleflerce … GİB portalinden
// düzenleme kılavuzu", Uygulama ve Veri Yönetimi Daire Başkanlığı, the form's screens):
// - Fatura Bilgileri: ETTN and Belge Numarası are the portal's own; Düzenlenme Tarihi and Saati
//   default to now; Doküman Para Birimi, Döviz - TL kur and Fatura Tipi (Satış, İade, Tevkifat,
//   İstisna, Özel Matrah, İhraç Kayıtlı) are chosen;
// - Alıcı Bilgileri: VKN/TCKN (required; "11111111111" for a final consumer who does not give his
//   TCKN), Unvan for a VKN or Adı and Soyadı for a TCKN, Vergi Dairesi, Ülke, Adres;
// - Mal Hizmet Bilgileri, a row per line: Mal/Hizmet, Miktar, Birim, Birim Fiyat, İskonto Oranı,
//   İskonto Tutarı, Mal/Hizmet Tutarı, KDV Oranı, KDV Tutarı;
// - Toplamlar, worked out by the portal (only Ödenecek Tutar may be typed, to round it: how an
//   invoice whose prices include VAT is brought to the kuruş); Not, where the guide puts the codes
//   the form has no field for (an exemption's, a special base's, a withholding's).

/** A field of the sheet. */
const field = (
  key: string,
  label: string,
  value: string
): EArchivePortalField => ({ key, label, value });

/** A unit's name the way the portal's list reads ("ADET(UNIT)" → "Adet"), or its code. */
const unitNameOf = (code: string | null): string => {
  if (code === null) return "";
  const name = findCode(UNIT_CODES, code)?.name;
  return name === undefined
    ? code
    : toTitleTr(name.replace(/\s*\(.*\)\s*$/u, "").trim());
};

/** The document's currency by its Turkish name ("Türk Lirası", "Abd Doları"), or its code. */
const currencyNameOf = (currency: string, lira: string): string => {
  if (currency === BASE_CURRENCY) return lira;
  const found = getCurrency(currency)?.nameTr ?? null;
  return found === null ? currency : toTitleTr(found);
};

/** A buyer's address on one line: the street, then "district/city". */
const addressOf = (buyer: UblParty): string =>
  [
    buyer.street ?? "",
    [buyer.district, buyer.city].filter((part) => part !== "").join("/"),
  ]
    .filter((part) => part !== "")
    .join(" ");

/**
 * A final sales invoice or return as GİB's e-Arşiv portal form (the portal takes no file): the
 * invoice's fields, the buyer's, each line's and the totals, in the form's order, every value as
 * it is typed there; and the note, with the exemption and withholding codes the form has no field
 * for. `issues` lists what keeps it from the portal as it is (the file's checks without the
 * company's, which the portal knows, and without the address's district and province, which the
 * portal takes as free text; a buyer registered as an e-Fatura user is not the portal's). The
 * portal gives the e-document its own number and ETTN: the host records them afterwards
 * (`recordEDocument`).
 */
const eArchivePortalSheet = (
  document: CommercialDocument,
  options: EArchivePortalOptions
): EArchivePortalSheet => {
  const texts = options.texts ?? COMMERCIAL_DOCUMENT_TEXTS;
  const words = texts.eArchivePortal;
  const { issues, plan } = prepare(document, options, "portal");
  if (plan === null)
    return {
      issues,
      invoice: [],
      buyer: [],
      lines: [],
      totals: [],
      note: null,
    };
  const money = (value: Kurus): string => formatKurus(value);
  const invoice: EArchivePortalField[] = [
    field("issueDate", words.issueDate, formatDay(document.date)),
    field(
      "currency",
      words.currency,
      currencyNameOf(document.currency, words.lira)
    ),
    ...(document.currency === BASE_CURRENCY || document.rate === null
      ? []
      : [
          field(
            "rate",
            words.rate,
            formatScaled(document.rate, 6, { minDecimals: 4 })
          ),
        ]),
    field("invoiceType", words.invoiceType, words.types[plan.invoiceType]),
    ...(plan.invoiceType === "IADE"
      ? plan.returned.flatMap((returned, index) => [
          field(
            `returned.${index}.number`,
            words.returnedNumber,
            returned.number
          ),
          field(
            `returned.${index}.date`,
            words.returnedDate,
            formatDay(returned.date)
          ),
        ])
      : []),
  ];
  const { buyer } = plan;
  const address = addressOf(buyer);
  const isPerson = buyer.scheme === "TCKN";
  const buyerFields: EArchivePortalField[] = [
    field("buyer.taxNumber", words.taxNumber, buyer.id),
    ...(isPerson
      ? [
          field("buyer.firstName", words.firstName, buyer.firstName),
          field("buyer.lastName", words.lastName, buyer.lastName),
        ]
      : // A buyer by VKN is named by its party's name, never by a person's.
        [field("buyer.name", words.name, buyer.name as string)]),
    ...(buyer.taxOffice === null
      ? []
      : [field("buyer.taxOffice", words.taxOffice, buyer.taxOffice)]),
    field("buyer.country", words.country, words.home),
    ...(address === "" ? [] : [field("buyer.address", words.address, address)]),
  ];
  const figures = invoiceFigures(document, plan.digits);
  const results = lineResultsOf(document);
  const lines: EArchivePortalLine[] = document.lines.map((line, index) => {
    const { price, discount } = figures.lines[index] as LineFigures;
    return {
      position: line.position,
      fields: [
        field("description", words.description, line.description),
        field("quantity", words.quantity, formatScaled(line.quantity, 4)),
        field("unit", words.unit, unitNameOf(line.unitCode)),
        field(
          "unitPrice",
          words.unitPrice,
          formatScaled(price.value, price.scale, { minDecimals: 2 })
        ),
        ...(discount === 0
          ? []
          : [field("discount", words.discount, money(discount))]),
        field("amount", words.amount, money(line.baseAmount)),
        ...(line.specialVatBase === null
          ? []
          : [
              field(
                "specialVatBase",
                words.specialVatBase,
                money(lineVatBase(line, document.pricesIncludeVat))
              ),
            ]),
        field("vatRate", words.vatRate, formatScaled(line.vatRate, 2)),
        field("vatAmount", words.vatAmount, money(line.vatAmount)),
        // "Vergi ekle" on the form: each other tax with its rate (none for a fixed amount).
        ...lineTaxesOf(line, results[index] as DocumentLineResult).flatMap(
          ({ amount, code, rate }) => {
            const name = findCode(TAX_TYPES, code)?.title ?? code;
            return [
              ...(rate === null
                ? []
                : [
                    field(
                      `tax.${code}.rate`,
                      fillText(words.taxRate, { tax: name }),
                      formatScaled(rate, 2)
                    ),
                  ]),
              field(
                `tax.${code}.amount`,
                fillText(words.taxAmount, { tax: name }),
                money(amount)
              ),
            ];
          }
        ),
      ],
    };
  });
  const { totals } = document;
  const totalFields: EArchivePortalField[] = [
    field("lineTotal", words.lineTotal, money(figures.lineTotal)),
    ...(figures.discountTotal === 0
      ? []
      : [
          field(
            "discountTotal",
            words.discountTotal,
            money(figures.discountTotal)
          ),
        ]),
    field("vatTotal", words.vatTotal, money(totals.vatTotal)),
    ...document.taxes
      .filter(({ type }) => type === "otv" || type === "diger")
      .map((tax) =>
        field(
          `taxTotal.${String(tax.code)}`,
          taxName(tax, texts),
          money(tax.amount)
        )
      ),
    field("grandTotal", words.grandTotal, money(totals.grandTotal)),
    ...(totals.withholdingTotal === 0
      ? []
      : [
          field(
            "withholdingTotal",
            words.withholdingTotal,
            money(totals.withholdingTotal)
          ),
        ]),
    field("payable", words.payable, money(totals.payable)),
  ];
  // The codes the form has no field for go in its note, as GİB's guide says.
  const codes = document.taxes.flatMap((tax) => {
    if (tax.type === "kdv" && tax.exemptionCode !== null) {
      const reason = findCode(TAX_EXEMPTION_REASONS, tax.exemptionCode);
      const values = { code: tax.exemptionCode, name: reason?.name ?? "" };
      return [
        tax.outsideVatBase === undefined
          ? fillText(words.exemption, values).trim()
          : fillText(words.specialBase, {
              ...values,
              base: money(tax.base),
              outside: money(tax.outsideVatBase),
            }),
      ];
    }
    if (tax.type === "tevkifat" && tax.code !== null)
      return [
        fillText(words.withholding, {
          code: tax.code,
          name: findCode(WITHHOLDINGS, tax.code)?.name ?? "",
          share: `${String(tax.numerator)}/${String(tax.denominator)}`,
        }),
      ];
    return [];
  });
  const note = [(document.note ?? "").trim(), ...new Set(codes)]
    .filter((part) => part !== "")
    .join("\n");
  return {
    issues,
    invoice,
    buyer: buyerFields,
    lines,
    totals: totalFields,
    note: note === "" ? null : note,
  };
};

export { eArchivePortalSheet };
