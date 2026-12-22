import { describe, expect, test } from "vitest";

import {
  eArchivePortalSheet,
  readReceivedInvoice,
  otherTaxesOf,
} from "../lib/index";
import type { DraftInput } from "../lib/index";
import { PERSON, validFile } from "./support/parties";
import { p, pct, q, tl } from "./support/units";
import { setup } from "./support/world";

// Taxes beside VAT on an e-document: GİB takes them by their code in the same TaxTotal, and the
// accommodation tax on a plain SATIS invoice (its notice of 2022-12-28).

const issue = (draft: Partial<DraftInput>) => {
  const { ali, service } = setup();
  const made = service.createDraft({
    type: "sales_invoice",
    date: "2026-12-18",
    accountId: ali,
    lines: [],
    ...draft,
  });
  return service.finalize(made.id, made.version);
};

/** Two nights, breakfast included, at prices with VAT and the accommodation tax beside it. */
const STAY = issue({
  pricesIncludeVat: true,
  documentDiscount: { rate: pct(10) },
  lines: [
    {
      description: "Konaklama",
      quantity: q(2),
      unitCode: "DAY",
      unitPrice: p(4_400),
      vatRate: pct(10),
      otherTaxes: [{ kind: "percent", rate: pct(2), code: "0059" }],
    },
    {
      description: "Minibar",
      quantity: q(1),
      unitCode: "C62",
      unitPrice: p(240),
      vatRate: pct(20),
    },
  ],
});

const TRADE = issue({
  lines: [
    {
      description: "Klima",
      quantity: q(3),
      unitCode: "C62",
      unitPrice: p(1000),
      vatRate: pct(20),
      otv: { kind: "percent", rate: pct(20), code: "0074" },
      otherTaxes: [
        { kind: "fixed", perUnit: p(12.5), code: "8004", inVatBase: true },
      ],
    },
  ],
});

describe("an e-invoice with taxes beside VAT", () => {
  test("a stay is a SATIS invoice GİB's schema and schematron take, its tax under 0059", () => {
    const { invoiceType, xml } = validFile(STAY);
    expect(invoiceType).toBe("SATIS");
    const root = xml.slice(0, xml.indexOf("<cac:InvoiceLine>"));
    expect(root).toContain("<cbc:TaxTypeCode>0059</cbc:TaxTypeCode>");
    const read = readReceivedInvoice(xml);
    expect(read.totals).toEqual({
      base: STAY.totals.subtotal,
      vat: STAY.totals.vatTotal,
      otherTaxes: STAY.otherTaxes,
      withholding: 0,
      payable: STAY.totals.payable,
    });
    expect(otherTaxesOf(STAY.taxes)).toEqual([
      { name: "Konaklama vergisi", amount: tl(144) },
    ]);
  });

  test("ÖTV and a fixed amount are in the VAT base, and the line reads back as it was", () => {
    const { xml } = validFile(TRADE);
    const [line] = readReceivedInvoice(xml).lines;
    expect(line).toMatchObject({
      otv: { kind: "percent", rate: pct(20), code: "0074" },
      otherTaxes: [
        { kind: "fixed", perUnit: p(12.5), code: "8004", inVatBase: true },
      ],
    });
  });

  test("the portal's sheet has each of them on its line and in the totals", () => {
    const stay = eArchivePortalSheet(STAY, { buyer: PERSON });
    expect(stay.issues).toEqual([]);
    expect(stay.lines[0]?.fields.slice(-2)).toMatchObject([
      { key: "tax.0059.rate", value: "2" },
      { key: "tax.0059.amount", value: "144,00" },
    ]);
    expect(stay.totals.map(({ label }) => label)).toContain(
      "Konaklama vergisi"
    );
    const trade = eArchivePortalSheet(TRADE, { buyer: PERSON });
    const labels = trade.lines[0]?.fields.map(({ label }) => label) ?? [];
    expect(labels.slice(-3)).toEqual([
      "ÖTV (IV sayılı liste) oranı (%)",
      "ÖTV (IV sayılı liste) tutarı",
      "TRT payı tutarı",
    ]);
  });

  test("an ÖTV per unit is written without a rate; a tax GİB has no code of stops the file", () => {
    const line = {
      description: "Akaryakıt",
      quantity: q(10),
      unitCode: "LTR",
      unitPrice: p(20),
      vatRate: pct(20),
      otv: { kind: "fixed", perUnit: p(5.25), code: "0071" },
    } as const;
    const { xml } = validFile(issue({ lines: [line] }));
    expect(readReceivedInvoice(xml).lines[0]?.otv).toEqual(line.otv);
    const own = issue({
      lines: [
        {
          ...line,
          otherTaxes: [{ kind: "percent", rate: pct(1), code: "fon" }],
        },
      ],
    });
    const { issues, lines } = eArchivePortalSheet(own, { buyer: PERSON });
    expect(issues.map(({ message }) => message)).toEqual([
      "Diğer vergi içeren fatura e-belge dosyası olarak kaydedilmez.",
    ]);
    expect(lines[0]?.fields.at(-1)?.label).toBe("fon tutarı");
  });
});
