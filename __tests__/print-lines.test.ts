import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import {
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  layoutOf,
} from "../lib/index";
import type {
  CommercialDocument,
  CommercialDocumentPrintData,
  DraftInput,
  LineInput,
} from "../lib/index";
import { generator } from "./support/random";
import { p, pct, q, tl } from "./support/units";
import { setup } from "./support/world";
import type { World } from "./support/world";

// The guard of a printed page: whoever multiplies a line's quantity by its price and takes its
// discount off gets its amount, whether the document's prices include VAT or not.

const draft = (world: World, input: Partial<DraftInput>): CommercialDocument =>
  world.service.createDraft({
    type: "sales_invoice",
    date: "2026-12-18",
    accountId: world.ali,
    lines: [],
    ...input,
  });

const line = (
  quantity: number,
  price: number,
  more: Partial<LineInput> = {}
): LineInput => ({
  description: "Konaklama",
  quantity: q(quantity),
  unitCode: "C62",
  unitPrice: p(price),
  vatRate: pct(20),
  ...more,
});

const printed = (document: CommercialDocument): CommercialDocumentPrintData =>
  commercialDocumentPrintData(document, { company: { name: "Usta Oto" } });

const page = (document: CommercialDocument): string =>
  renderDocument(
    commercialDocumentTemplates()[layoutOf(document.role)].source,
    printed(document),
    { title: "Belge", stylesheet: "" }
  ).html;

test("the VAT cells are named, and nothing else of the page is", () => {
  const world = setup();
  for (const type of ["sales_invoice", "quote"] as const) {
    const html = page(
      draft(world, { type, lines: [line(1, 100), line(2, 50)] })
    );
    const cells = html.match(/<t[hd] class="[^"]*hd-vat[^"]*">[^<]*/g) ?? [];
    expect(cells.map((cell) => cell.replace(/^[^>]*>/, ""))).toEqual([
      "KDV",
      "%20",
      "%20",
    ]);
    // Drawn as any other figure of the row: the class says what the cell is.
    expect(cells.every((cell) => cell.includes('class="num hd-vat"'))).toBe(
      true
    );
  }
});

/** How far each line is from adding up, in kuruş, beyond what its rounded price may cause. */
const excess = (document: CommercialDocument): number[] =>
  printed(document).lines.map((each) => {
    const quantity = each.quantity / 10_000;
    const off = Math.abs(
      (quantity * each.unitPrice) / 100 - each.discount - each.amount
    );
    // Half a kuruş of the amount, and half a ten-thousandth of a lira for each unit.
    return Math.max(0, off - 0.5 - quantity * 0.005 - 1e-6);
  });

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

const CASES: Readonly<Record<string, Partial<DraftInput>>> = {
  plain: { lines: [line(2, 3200, { vatRate: pct(10) }), line(1, 99.9)] },
  "decimal quantities": { lines: [line(1.375, 249.9), line(0.333, 1000)] },
  "discount rates": {
    lines: [line(3, 149.9, { discountRates: [pct(10), pct(5)] })],
  },
  "discount amounts": { lines: [line(2.5, 80, { discountAmount: tl(13.37) })] },
  "a discount of the document": {
    lines: [line(2, 3200, { vatRate: pct(10) }), line(1.5, 45.45)],
    documentDiscount: { amount: tl(100) },
  },
  "every discount at once": {
    lines: [
      line(4, 12.35, { discountRates: [pct(7.5)], discountAmount: tl(1) }),
      line(0.75, 320),
    ],
    documentDiscount: { rate: pct(3) },
  },
  "a special base": {
    lines: [
      line(1, 10_000, { exemptionCode: "805", specialVatBase: tl(1000) }),
      line(2, 5000, {
        exemptionCode: "805",
        specialVatBase: tl(1500),
        discountAmount: tl(250),
      }),
    ],
  },
};

describe.each([
  ["prices with VAT", true],
  ["prices without VAT", false],
])("%s", (_name, pricesIncludeVat) => {
  test.each(Object.keys(CASES))("a printed line adds up: %s", (name) => {
    const made = draft(setup(), { ...CASES[name], pricesIncludeVat });
    expect(excess(made)).toEqual(made.lines.map(() => 0));
    // The amount is the saved one; the page's own totals follow from its lines.
    const { lines } = printed(made);
    expect(lines.map((each) => each.amount)).toEqual(
      made.lines.map((each) => each.baseAmount)
    );
  });

  test("300 random documents add up, line by line", () => {
    const world = setup();
    const { int } = generator(20_261_223);
    for (let round = 0; round < 300; round += 1) {
      const made = draft(world, {
        pricesIncludeVat,
        lines: Array.from({ length: int(1, 5) }, () =>
          line(int(1, 200_000) / 10_000, int(100, 5_000_000) / 100, {
            vatRate: pct([0, 1, 10, 20][int(0, 3)] as number),
            discountRates: int(0, 1) === 1 ? [pct(int(1, 60))] : [],
          })
        ).map((each) =>
          each.vatRate === 0 ? { ...each, exemptionCode: "301" } : each
        ),
        ...(int(0, 1) === 1 && {
          documentDiscount: { rate: pct(int(1, 30)) },
        }),
      });
      expect(excess(made)).toEqual(made.lines.map(() => 0));
    }
  });

  test.each(["quote", "sales_order"])("a %s adds up too", (type) => {
    const made = draft(setup(), {
      type,
      pricesIncludeVat,
      lines: [line(2, 3200, { vatRate: pct(10) }), line(1.25, 99.9)],
      documentDiscount: { rate: pct(5) },
    });
    expect(excess(made)).toEqual([0, 0]);
  });
});

describe("a document whose prices include VAT", () => {
  test("prints the hotel's nights without VAT, and saves what it saved", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(2, 3200, { vatRate: pct(10) })],
    });
    expect(printed(made).lines[0]).toMatchObject({
      unitPrice: p(2909.09),
      discount: 0,
      amount: tl(5818.18),
    });
    expect(page(made)).toContain("2.909,09 TL");
    expect(page(made)).not.toContain("3.200,00 TL");
    expect(made.lines[0]?.unitPrice).toBe(p(3200));
    expect(made.totals.payable).toBe(tl(6400));
  });

  test("prints the discount without VAT, beside its rate", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(1, 120, { discountRates: [pct(10)] }), line(1, 120)],
      documentDiscount: { amount: tl(22.8) },
    });
    const { lines } = printed(made);
    expect(lines.map((each) => each.unitPrice)).toEqual([p(100), p(100)]);
    expect(sum(lines.map((each) => each.discount + each.amount))).toBe(tl(200));
    const [first, second] = lines;
    expect(page(made)).toMatch(/%10 <br>\d+,\d\d TL/u);
    expect(first?.discount).toBeGreaterThan(second?.discount as number);
    expect(second?.discount).toBeGreaterThan(0);
  });

  test("a page in a unit without decimals of its own (gold) is worked out to two", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(2, 120)],
    });
    expect(printed({ ...made, currency: "XAU" }).lines[0]?.unitPrice).toBe(
      p(100)
    );
  });

  test("a line without a discount leaves its cell empty", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(1, 120)],
    });
    expect(page(made)).toContain('100,00 TL</td><td class="num"></td>');
  });

  test("a price that takes more decimals is rounded to four", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(3000, 1.99)],
    });
    expect(printed(made).lines[0]?.unitPrice).toBe(p(1.6583));
  });

  test("a line outside the offer's price has its price, without VAT", () => {
    const made = draft(setup(), {
      type: "quote",
      pricesIncludeVat: true,
      lines: [line(1, 120), line(2, 240, { inclusion: "excluded" })],
    });
    expect(printed(made).lines[1]).toMatchObject({
      unitPrice: p(200),
      discount: 0,
      amount: 0,
      excluded: true,
    });
  });

  test("the lines of an offer's options add up, whichever is chosen", () => {
    const made = draft(setup(), {
      type: "quote",
      pricesIncludeVat: true,
      options: [
        { key: "a", name: "Standart" },
        { key: "b", name: "Lüks" },
      ],
      lines: [
        line(2, 120, { option: "a", discountRates: [pct(10)] }),
        line(2, 180, { option: "b" }),
      ],
    });
    expect(excess(made)).toEqual([0, 0]);
    expect(printed(made).lines.map((each) => each.unitPrice)).toEqual([
      p(100),
      p(150),
    ]);
  });

  test("a line still without a quantity has a price", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(1, 120)],
    });
    const [first] = made.lines;
    const { lines } = printed({
      ...made,
      lines: [{ ...(first as (typeof made.lines)[number]), quantity: q(0) }],
    });
    expect(lines[0]?.unitPrice).toBe(p(100));
  });
});

describe("a document whose prices are without VAT", () => {
  test("prints the price as it is saved", () => {
    const made = draft(setup(), { lines: [line(2, 1250.4375)] });
    expect(printed(made).lines[0]?.unitPrice).toBe(p(1250.4375));
  });
});

test("an offer leaves out the columns no line fills and the party's empty boxes; an invoice keeps them (2.24)", () => {
  const world = setup();
  const labels = ["Kod", "İskonto", "Vergi dairesi / no", "Adres"];
  // A heading or a box's label; the totals' own "İskonto" row is neither.
  const shown = (html: string): string[] =>
    labels.filter(
      (label) =>
        new RegExp(`<th[^>]*>${label}</th>`).test(html) ||
        html.includes(`<span class="hd-field__label">${label}</span>`)
    );
  const cellsPerRow = (html: string): number[] =>
    [...html.matchAll(/<tr>(<t[hd][ >].*?)<\/tr>/g)]
      .slice(0, 3)
      .map(([row]) => (row.match(/<t[hd][ >]/g) ?? []).length);
  const one = (
    type: DraftInput["type"],
    lines: LineInput[],
    party: Partial<NonNullable<CommercialDocument["party"]>> = {}
  ): string => {
    const document = draft(world, { type, lines });
    return page({
      ...document,
      party: {
        ...(document.party as NonNullable<CommercialDocument["party"]>),
        taxNumber: null,
        taxOffice: "",
        address: null,
        district: null,
        city: null,
        ...party,
      },
    });
  };
  const bare = [line(1, 100), line(2, 50, { discountRates: [pct(0)] })];
  expect(shown(one("quote", bare))).toEqual([]);
  expect(cellsPerRow(one("quote", bare))).toEqual([6, 6, 6]);
  expect(shown(one("sales_invoice", bare))).toEqual(labels);
  expect(cellsPerRow(one("sales_invoice", bare))).toEqual([8, 8, 8]);

  // One line that fills a column, or one half of a box, brings it back.
  const coded = [line(1, 100), line(2, 50, { itemCode: "BLT-1" })];
  expect(shown(one("quote", coded))).toEqual(["Kod"]);
  expect(cellsPerRow(one("quote", coded))).toEqual([7, 7, 7]);
  const discounted = [line(1, 100), line(2, 50, { discountRates: [pct(10)] })];
  expect(shown(one("quote", discounted))).toEqual(["İskonto"]);
  expect(shown(one("quote", bare, { taxOffice: "Kadıköy" }))).toEqual([
    "Vergi dairesi / no",
  ]);
  expect(shown(one("quote", bare, { taxNumber: "1234567890" }))).toEqual([
    "Vergi dairesi / no",
  ]);
  expect(shown(one("quote", bare, { city: "İzmir" }))).toEqual(["Adres"]);

  const nobody = page({
    ...draft(world, { type: "quote", lines: bare }),
    party: null,
  });
  expect(shown(nobody)).toEqual([]);
});
