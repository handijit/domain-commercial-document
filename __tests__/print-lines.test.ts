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

test("a line has no VAT cell: VAT is in the totals only", () => {
  const world = setup();
  for (const type of ["sales_invoice", "quote", "proforma"] as const)
    for (const pricesIncludeVat of [true, false]) {
      const html = page(
        draft(world, {
          type,
          pricesIncludeVat,
          lines: [line(1, 100), line(2, 50)],
        })
      );
      expect(html).not.toContain("hd-vat");
      expect(html).not.toContain(">KDV</th>");
      expect(html).toContain("<td>KDV %20</td>");
      // The lines of prices with VAT come to more than the total without it, which says so.
      expect(html.includes("Mal / hizmet toplamı (KDV hariç)")).toBe(
        pricesIncludeVat
      );
    }
});

test("a unit is printed by its name, never by a code", () => {
  const units = ["MTR", "C62", "NIU", "XQZ", "takım", null].map(
    (unitCode) =>
      printed(
        draft(setup(), { lines: [line(1, 1, { unitCode: unitCode as never })] })
      ).lines[0]?.unit
  );
  expect(units).toEqual(["m", "adet", expect.any(String), "", "takım", ""]);
  expect(units[2]).not.toMatch(/^[A-Z0-9]+$/);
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
      made.lines.map((each) =>
        // The document's own discount is a row of the breakdown.
        pricesIncludeVat
          ? each.grossAmount - each.lineDiscount
          : each.baseAmount + each.allocatedDiscount
      )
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
  test("prints the hotel's nights as they were agreed, and saves what it saved", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(2, 3200, { vatRate: pct(10) })],
    });
    expect(printed(made).lines[0]).toMatchObject({
      unitPrice: p(3200),
      discount: 0,
      amount: tl(6400),
    });
    expect(page(made)).toContain("3.200,00 TL");
    expect(page(made)).not.toContain("2.909,09 TL");
    expect(made.totals.payable).toBe(tl(6400));
  });

  test("its lines come to what is paid and the discount of the whole", () => {
    const made = draft(setup(), {
      pricesIncludeVat: true,
      lines: [line(1, 120, { discountRates: [pct(10)] }), line(1, 120)],
      documentDiscount: { amount: tl(22.8) },
    });
    const { lines } = printed(made);
    expect(lines.map((each) => each.unitPrice)).toEqual([p(120), p(120)]);
    expect(sum(lines.map((each) => each.amount))).toBe(
      made.totals.payable + tl(22.8)
    );
    expect(page(made)).toMatch(/%10 <br>\d+,\d\d TL/u);
  });

  test("a line outside the offer's price has its price and no amount", () => {
    const made = draft(setup(), {
      type: "quote",
      pricesIncludeVat: true,
      lines: [line(1, 120), line(2, 240, { inclusion: "excluded" })],
    });
    expect(printed(made).lines[1]).toMatchObject({
      unitPrice: p(240),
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
  });
});

describe("a document whose prices are without VAT", () => {
  test("prints the price as it is saved", () => {
    const made = draft(setup(), { lines: [line(2, 1250.4375)] });
    expect(printed(made).lines[0]?.unitPrice).toBe(p(1250.4375));
  });
});

test("the columns no line fills are left out; and so are the party's empty boxes, on every paper", () => {
  const world = setup();
  const labels = ["Kod", "İskonto", "Telefon", "Vergi dairesi / no", "Adres"];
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
        phone: null,
        ...party,
      },
    });
  };
  const bare = [line(1, 100), line(2, 50, { discountRates: [pct(0)] })];
  expect(shown(one("quote", bare))).toEqual([]);
  expect(cellsPerRow(one("quote", bare))).toEqual([5, 5, 5]);
  for (const type of ["sales_invoice", "sales_return"] as const) {
    expect(shown(one(type, bare))).toEqual([]);
    expect(cellsPerRow(one(type, bare))).toEqual([5, 5, 5]);
  }

  // One line that fills a column, or one half of a box, brings it back.
  const coded = [line(1, 100), line(2, 50, { itemCode: "BLT-1" })];
  expect(shown(one("quote", coded))).toEqual(["Kod"]);
  expect(cellsPerRow(one("quote", coded))).toEqual([6, 6, 6]);
  const discounted = [line(1, 100), line(2, 50, { discountRates: [pct(10)] })];
  expect(shown(one("quote", discounted))).toEqual(["İskonto"]);
  expect(shown(one("sales_invoice", coded))).toEqual(["Kod"]);
  expect(cellsPerRow(one("sales_invoice", coded))).toEqual([6, 6, 6]);
  expect(shown(one("sales_invoice", discounted))).toEqual(["İskonto"]);
  expect(cellsPerRow(one("sales_invoice", discounted))).toEqual([6, 6, 6]);
  expect(shown(one("quote", bare, { taxOffice: "Kadıköy" }))).toEqual([
    "Vergi dairesi / no",
  ]);
  expect(shown(one("quote", bare, { taxNumber: "1234567890" }))).toEqual([
    "Vergi dairesi / no",
  ]);
  expect(shown(one("quote", bare, { city: "İzmir" }))).toEqual(["Adres"]);
  expect(
    shown(one("sales_invoice", bare, { phone: "0532 111 22 33" }))
  ).toEqual(["Telefon"]);
  // The card keeps "+90532…"; a paper is read by a person. A foreign number stays as it was typed.
  const stored = one("sales_invoice", bare, { phone: "+905321112233" });
  expect(stored).toContain("0532 111 22 33");
  expect(stored).not.toContain("+905321112233");
  expect(one("sales_invoice", bare, { phone: "+4917612345678" })).toContain(
    "+4917612345678"
  );

  const nobody = page({
    ...draft(world, { type: "quote", lines: bare }),
    party: null,
  });
  expect(shown(nobody)).toEqual([]);
});

// Guard: a discount of the whole document was spread over the lines, whose amounts nobody could
// recognise as the prices agreed on.
describe("the discount of the whole document", () => {
  const discounts = (
    input: Partial<DraftInput>
  ): readonly (readonly [string, number])[] =>
    printed(draft(setup(), input))
      .breakdown.filter(({ kind }) => kind !== "tax")
      .map(({ label, amount }) => [label, amount]);

  test("is a row of the totals, with its rate when it was given as one", () => {
    const lines = [line(1, 100), line(2, 50)];
    const world = setup();
    const made = draft(world, {
      lines,
      documentDiscount: { rate: pct(10) },
    });
    expect(printed(made).lines.map(({ amount }) => amount)).toEqual([
      10_000, 10_000,
    ]);
    const html = page(made);
    expect(html).not.toContain(">İskonto</th>");
    expect(html).toContain("<td>İskonto (%10)</td><td>-20,00 TL</td>");
    expect(discounts({ lines, documentDiscount: { amount: tl(15) } })).toEqual([
      ["Mal / hizmet toplamı", 20_000],
      ["İskonto", -1500],
      ["Genel toplam", 22_200],
    ]);
  });

  test("of prices with VAT is off the total without it", () => {
    expect(
      discounts({
        pricesIncludeVat: true,
        lines: [line(1, 120)],
        documentDiscount: { rate: pct(10) },
      })
    ).toEqual([
      ["Mal / hizmet toplamı (KDV hariç)", 10_000],
      ["İskonto (%10)", -1000],
      ["Genel toplam", 10_800],
    ]);
  });

  test("stands apart from what the lines have of their own", () => {
    expect(
      discounts({
        lines: [line(1, 100, { discountRates: [pct(10)] })],
        documentDiscount: { amount: tl(5) },
      })
    ).toEqual([
      ["Mal / hizmet toplamı", 10_000],
      ["Satır iskontoları", -1000],
      ["İskonto", -500],
      ["Genel toplam", 10_200],
    ]);
  });
});

describe("what a printed document is about", () => {
  test("is a box each, and one without a value is left out", () => {
    const made = draft(setup(), { lines: [line(1, 1)] });
    const data = commercialDocumentPrintData(made, {
      company: { name: "Usta Oto" },
      purpose: "Bakım · IE000002",
      about: [
        { label: "Plaka", value: "34 ABC 123" },
        { label: "Araç", value: " " },
      ],
    });
    expect(data.about).toEqual([{ label: "Plaka", value: "34 ABC 123" }]);
    expect(printed(made).about).toEqual([]);
    const { html } = renderDocument(
      commercialDocumentTemplates().invoice.source,
      data,
      { title: "Belge", stylesheet: "" }
    );
    expect(html).toContain('<span class="hd-field__label">Plaka</span>');
    expect(html).toContain("34 ABC 123");
    expect(html).not.toContain("Araç");
    expect(html).toContain("Ne için");
    expect(html).toContain("Bakım · IE000002");
    expect(page(made)).not.toContain("Ne için");
  });
});

test("only a paper the business is paid by has its bank accounts", () => {
  const world = setup();
  const iban = "TR33 0006 1005 1978 6457 8413 26";
  const withBank = (type: DraftInput["type"]): boolean => {
    const made = draft(world, { type, lines: [line(1, 1)] });
    return renderDocument(
      commercialDocumentTemplates()[layoutOf(made.role)].source,
      commercialDocumentPrintData(made, {
        company: {
          name: "Usta Oto",
          bankAccounts: [{ bank: "Ziraat", iban, holder: "Usta Oto" }],
        } as never,
      }),
      { title: "Belge", stylesheet: "" }
    ).html.includes("8413");
  };
  for (const type of ["sales_invoice", "quote", "proforma", "sales_order"])
    expect([type, withBank(type as never)]).toEqual([type, true]);
  for (const type of [
    "sales_return",
    "sales_dispatch",
    "purchase_invoice",
    "purchase_order",
    "receipt",
  ])
    expect([type, withBank(type as never)]).toEqual([type, false]);
});
