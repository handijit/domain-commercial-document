import type { Kurus, Pct2 } from "@handijitcom/decimal";
import { describe, expect, test } from "vitest";

import { goodsPaper, goodsSums } from "../../lib/index";

const LINES = [
  {
    product: "p1",
    name: "Şampuan",
    quantity: 2_0000,
    unitPrice: 120_0000,
    vatRate: 20_00,
  },
  { product: "p2", quantity: 1_0000, unitPrice: 110_0000, vatRate: 10_00 },
];

describe("a delivery whose prices have their VAT in them", () => {
  test("comes to its total, the VAT by rate and each line's own", () => {
    expect(goodsSums(goodsPaper({ date: "2026-12-24", lines: LINES }))).toEqual(
      {
        total: 350_00,
        vat: 50_00,
        vatRates: [
          { rate: 10_00, amount: 10_00 },
          { rate: 20_00, amount: 40_00 },
        ],
        lines: [
          { base: 200_00, vat: 40_00 },
          { base: 100_00, vat: 10_00 },
        ],
      }
    );
  });

  test("takes the VAT the supplier's paper says", () => {
    const sums = goodsSums(
      goodsPaper({
        date: "2026-12-24",
        lines: LINES,
        vatCorrections: [
          {
            rate: 20_00 as Pct2,
            difference: 1 as Kurus,
            base: 200_00 as Kurus,
          },
        ],
      })
    );
    expect(sums.vatRates).toContainEqual({ rate: 20_00, amount: 40_01 });
  });

  test("names the item as the host does", () => {
    const itemOf = (itemType?: string) =>
      goodsPaper({
        date: "2026-12-24",
        lines: LINES,
        ...(itemType === undefined ? {} : { itemType }),
      }).lines[0]?.item;
    expect(itemOf()).toEqual({ type: "product.product", id: "p1" });
    expect(itemOf("product")).toEqual({ type: "product", id: "p1" });
  });

  test("leaves the other taxes out of the VAT's rates", () => {
    const paper = goodsPaper({ date: "2026-12-24", lines: LINES });
    const { vatRates } = goodsSums({
      ...paper,
      lines: paper.lines.map((line) => ({
        ...line,
        otv: { kind: "percent", rate: 10_00 as Pct2, code: "0074" },
      })),
    });
    expect(vatRates.map(({ rate }) => rate)).toEqual([10_00, 20_00]);
  });
});
