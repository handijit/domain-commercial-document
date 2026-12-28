import { mulDiv } from "@handijitcom/decimal";
import { describe, expect, test } from "vitest";

import {
  calculateCommercialDocument,
  eArchivePortalSheet,
  eInvoiceXml,
} from "../lib/index";
import type {
  CommercialDocument,
  DocumentLine,
  DraftInput,
  LineInput,
} from "../lib/index";
import {
  gibIssues,
  PERSON,
  SUPPLIER,
  validFile,
  valuesOf,
} from "./support/parties";
import { invoiceFigures } from "../lib/shared/e-invoice/figures";
import { p, pct, q, tl } from "./support/units";
import { setup } from "./support/world";
import type { World } from "./support/world";

const issue = (
  world: World,
  draft: Partial<DraftInput>
): CommercialDocument => {
  const made = world.service.createDraft({
    type: "sales_invoice",
    date: "2026-12-18",
    accountId: world.ali,
    pricesIncludeVat: true,
    lines: [],
    ...draft,
  });
  return world.service.finalize(made.id, made.version);
};

const line = (quantity: number, price: number, rate = 20) => ({
  description: "Ürün",
  quantity: q(quantity),
  unitCode: "C62",
  unitPrice: p(price),
  vatRate: pct(rate),
});

/** A final invoice with these lines in place of its own, worked out without saving them. */
const withLines = (
  invoice: CommercialDocument,
  lines: readonly LineInput[]
): CommercialDocument => {
  const { result, totals } = calculateCommercialDocument({
    date: invoice.date,
    pricesIncludeVat: true,
    lines,
  });
  return {
    ...invoice,
    totals,
    taxes: result.taxes,
    lines: result.lines.map((each, index) => ({
      ...(invoice.lines[0] as DocumentLine),
      ...lines[index],
      position: index + 1,
      grossAmount: each.gross,
      baseAmount: each.base,
      vatAmount: each.vat,
    })) as DocumentLine[],
  };
};

/** A decimal text as kuruş; the texts here have at most two decimals. */
const kurus = (value: string | undefined): number =>
  Math.round(Number(value) * 100);

/** `quantity × price` of the file's lines, rounded to the kuruş, exactly. */
const extended = (xml: string): number[] => {
  const prices = valuesOf(xml, "cbc:PriceAmount");
  return valuesOf(xml, "cbc:InvoicedQuantity").map((quantity, index) => {
    const digits = (text: string): [bigint, number] => {
      const [whole = "", part = ""] = text.split(".");
      return [BigInt(whole + part), part.length];
    };
    const [a, x] = digits(quantity);
    const [b, y] = digits(prices[index] as string);
    const unit = 10n ** BigInt(x + y);
    return Number((a * b * 100n * 2n + unit) / (unit * 2n));
  });
};

describe("a line's figures without VAT", () => {
  const figuresOf = (change: Partial<DocumentLine>) => {
    const invoice = issue(setup(), { lines: [line(2, 120)] });
    return invoiceFigures(
      {
        ...invoice,
        lines: [
          {
            ...(invoice.lines[0] as DocumentLine),
            baseAmount: tl(0),
            ...change,
          },
        ],
      },
      2
    ).lines[0];
  };

  test("a line still without a quantity, or outside the price, has its price all the same", () => {
    const alone = { price: { value: 10_000, scale: 2 }, gross: 0, discount: 0 };
    expect(figuresOf({ quantity: q(0) })).toEqual(alone);
    expect(figuresOf({ inclusion: "excluded" })).toEqual(alone);
  });
});

describe("the file of an invoice whose prices include VAT", () => {
  test("states the document's base, VAT and totals, with a price without VAT", () => {
    const world = setup();
    const invoice = issue(world, { lines: [line(2, 120), line(3, 10)] });
    const { xml } = validFile(invoice);
    expect(valuesOf(xml, "cbc:PriceAmount")).toEqual(["100.00", "8.333"]);
    expect(valuesOf(xml, "cbc:LineExtensionAmount")).toEqual([
      "225.00",
      "200.00",
      "25.00",
    ]);
    expect(valuesOf(xml, "cbc:TaxExclusiveAmount")).toEqual(["225.00"]);
    expect(valuesOf(xml, "cbc:TaxInclusiveAmount")).toEqual(["270.00"]);
    expect(valuesOf(xml, "cbc:PayableAmount")).toEqual(["270.00"]);
    expect(xml).not.toContain("AllowanceTotalAmount");
  });

  test("states its discounts without VAT too", () => {
    const world = setup();
    const invoice = issue(world, {
      documentDiscount: { amount: tl(12) },
      lines: [
        { ...line(2, 120), discountRates: [pct(10)] },
        { ...line(1, 60), discountAmount: tl(60) },
      ],
    });
    const { xml } = validFile(invoice);
    // 240,00 less 24,00 and 12,00 is 204,00 with VAT: 200,00 − 30,00 = 170,00 without.
    expect(valuesOf(xml, "cbc:BaseAmount")).toEqual(["200.00", "50.00"]);
    expect(valuesOf(xml, "cbc:AllowanceTotalAmount")).toEqual(["80.00"]);
    expect(valuesOf(xml, "cbc:TaxExclusiveAmount")).toEqual(["170.00"]);
    expect(valuesOf(xml, "cbc:PayableAmount")).toEqual(["204.00"]);
  });

  test("every kuruş from 0,01 to 200,00 at %1, %10 and %20: price × quantity is the line to the kuruş, the VAT at most one from its rate", () => {
    const plain = issue(setup(), { lines: [line(1, 1)] });
    let prices = 0;
    let vat = 0;
    let off = 0;
    let total = 0;
    for (const rate of [1, 10, 20])
      for (const quantity of [1, 3, 7.25]) {
        // One document of many lines instead of a document each: the lines are worked out alone.
        const lines = Array.from({ length: 20_000 }, (_, n) =>
          line(quantity, (n + 1) / 100, rate)
        );
        const invoice = withLines(plain, lines);
        const { xml } = eInvoiceXml(invoice, {
          supplier: SUPPLIER,
          buyer: PERSON,
        });
        const amounts = valuesOf(xml, "cbc:LineExtensionAmount").slice(1);
        const taxes = valuesOf(xml, "cbc:TaxAmount");
        const products = extended(xml);
        lines.forEach((_, n) => {
          const base = kurus(amounts[n]);
          // Two of the header (total, subtotal), then two a line.
          const lineVat = kurus(taxes[2 + n * 2]);
          prices = Math.max(prices, Math.abs((products[n] as number) - base));
          const gap = Math.abs(lineVat - mulDiv(base, rate, 100));
          vat = Math.max(vat, gap);
          off += gap === 0 ? 0 : 1;
          total += 1;
        });
        expect(kurus(valuesOf(xml, "cbc:TaxInclusiveAmount")[0])).toBe(
          invoice.totals.grandTotal
        );
      }
    expect({ prices, vat, off, total }).toEqual({
      prices: 0,
      vat: 1,
      off: 22_713,
      total: 180_000,
    });
  }, 120_000);

  test("a line whose VAT is a kuruş from its rate passes GİB's schematron, which compares no amounts", () => {
    const world = setup();
    // 0,15 TL holds 0,03 of VAT; %20 of the 0,12 left is 0,02.
    const file = validFile(issue(world, { lines: [line(1, 0.15)] }));
    expect(valuesOf(file.xml, "cbc:TaxableAmount")[0]).toBe("0.12");
    expect(valuesOf(file.xml, "cbc:TaxAmount")[0]).toBe("0.03");
    // Even figures that are plainly wrong pass: no tolerance is at stake there.
    const wrong = file.xml
      .replaceAll(/(<cbc:TaxAmount [^>]*>)0\.03/g, "$15.00")
      .replace(/(<cbc:PriceAmount [^>]*>)[^<]*/, "$1999.99");
    expect(wrong).not.toBe(file.xml);
    expect(gibIssues({ xml: wrong, profile: file.profile })).toEqual([]);
    // The rule it does have on the totals: at most two decimals.
    expect(
      gibIssues({
        xml: file.xml.replace(/(<cbc:PayableAmount [^>]*>)0\.15/, "$10.151"),
        profile: file.profile,
      })
    ).not.toEqual([]);
  });

  test("the portal's form has the same figures", () => {
    const world = setup();
    const sheet = eArchivePortalSheet(
      issue(world, {
        lines: [{ ...line(3, 10), discountRates: [pct(10)] }, line(7, 1)],
      }),
      { buyer: PERSON }
    );
    expect(sheet.issues).toEqual([]);
    const values = sheet.lines.map((each) =>
      Object.fromEntries(each.fields.map((field) => [field.key, field.value]))
    );
    expect(values[0]).toMatchObject({
      unitPrice: "8,333",
      discount: "2,50",
      amount: "22,50",
      vatAmount: "4,50",
    });
    expect(values[1]).toMatchObject({ amount: "5,83", vatAmount: "1,17" });
    expect(
      Object.fromEntries(sheet.totals.map((field) => [field.key, field.value]))
    ).toMatchObject({ lineTotal: "30,83", payable: "34,00" });
  });
});
