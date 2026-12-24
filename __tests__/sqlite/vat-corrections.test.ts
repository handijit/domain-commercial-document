import { describe, expect, test } from "vitest";

import type { DraftInput } from "../../lib/index";
import { p, pct, tl } from "../support/units";
import { product, refusal, setup } from "../support/world";

/** A supplier's invoice of 2 screws and 1 l of paint: 400 TL and 80 TL of VAT. */
const purchase = (
  accountId: string,
  extra: Partial<DraftInput> = {}
): DraftInput => ({
  type: "purchase_invoice",
  date: "2026-12-24",
  accountId,
  lines: [
    product("vida", 2, { unitPrice: p(150), vatRate: pct(20) }),
    product("boya", 1, { unitPrice: p(100), vatRate: pct(20) }),
  ],
  vatCorrections: [{ rate: pct(20), difference: tl(0.02), base: tl(400) }],
  ...extra,
});

/** What the lines' goods cost: the value a program puts in its stock. */
const costOf = (lines: readonly { baseAmount: number }[]): number =>
  lines.reduce((all, { baseAmount }) => all + baseAmount, 0);

describe("the supplier's VAT, a few kuruş off the one worked out", () => {
  test("the total, the supplier's account and the goods' cost agree", () => {
    const { service, supplier, balanceOf } = setup();
    const draft = service.createDraft(purchase(supplier));
    expect(draft.vatCorrections).toEqual([
      { rate: pct(20), difference: 2, base: tl(400) },
    ]);
    const invoice = service.finalize(draft.id, draft.version);
    expect(invoice.totals).toMatchObject({
      subtotal: tl(400),
      vatTotal: tl(80.02),
      grandTotal: tl(480.02),
      payable: tl(480.02),
    });
    // Owed to the kuruş of the paper; the goods cost what they did without VAT.
    expect(balanceOf(supplier)).toBe(-tl(480.02));
    expect(costOf(invoice.lines)).toBe(tl(400));
    expect(costOf(invoice.lines) + invoice.totals.vatTotal).toBe(
      invoice.totals.grandTotal
    );
    expect(service.get(invoice.id)?.vatCorrections).toEqual(
      draft.vatCorrections
    );
  });

  test("prices with VAT: the account stays, the goods cost the kuruş less", () => {
    const { service, supplier, balanceOf } = setup();
    const draft = service.createDraft(
      purchase(supplier, {
        pricesIncludeVat: true,
        vatCorrections: [
          { rate: pct(20), difference: tl(0.02), base: tl(333.33) },
        ],
      })
    );
    const invoice = service.finalize(draft.id, draft.version);
    expect(balanceOf(supplier)).toBe(-tl(400));
    expect(invoice.totals.grandTotal).toBe(tl(400));
    expect(invoice.totals.vatTotal).toBe(tl(66.69));
    expect(costOf(invoice.lines)).toBe(tl(333.31));
  });

  test("changed and taken back on the draft", () => {
    const { service, supplier } = setup();
    const draft = service.createDraft(purchase(supplier));
    // A change of another field keeps it.
    const noted = service.updateDraft(draft.id, draft.version, { note: "x" });
    expect(noted.totals.vatTotal).toBe(tl(80.02));
    const plain = service.updateDraft(draft.id, noted.version, {
      vatCorrections: [],
    });
    expect(plain.vatCorrections).toEqual([]);
    expect(plain.totals.vatTotal).toBe(tl(80));
  });

  test("dropped once its lines come to another amount", () => {
    const { service, supplier } = setup();
    const draft = service.createDraft(purchase(supplier));
    const changed = service.updateDraft(draft.id, draft.version, {
      lines: [product("vida", 2, { unitPrice: p(150), vatRate: pct(20) })],
    });
    expect(changed.vatCorrections).toEqual([]);
    expect(changed.totals.vatTotal).toBe(tl(60));
  });

  test("only on a supplier's paper, and never on what is made from it", () => {
    const { service, ali, supplier } = setup();
    for (const [type, accountId] of [
      ["sales_invoice", ali],
      ["purchase_return", supplier],
    ] as const)
      expect(() => service.createDraft(purchase(accountId, { type }))).toThrow(
        refusal("INVALID_INPUT")
      );
    const order = service.createDraft(
      purchase(supplier, { type: "purchase_order" })
    );
    const placed = service.finalize(order.id, order.version);
    expect(placed.totals.vatTotal).toBe(tl(80.02));
    const invoice = service.convert([placed.id], "purchase_invoice", {
      date: "2026-12-25",
    });
    expect(invoice.vatCorrections).toEqual([]);
    expect(invoice.totals.vatTotal).toBe(tl(80));
  });
});
