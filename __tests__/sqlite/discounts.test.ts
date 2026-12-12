import { describe, expect, test } from "vitest";

import type { CommercialDocument, DraftInput } from "../../lib/index";
import { product, setup } from "../support/world";
import { p, pct, q, tl } from "../support/units";

// The amount discounts on the chain: a line's own amount and its share of the document's carry
// on to the lines made from it in proportion to the quantity carried, the kuruş remainder on the
// part that takes the rest, so that the parts always add up to the source exactly.

type Fixture = ReturnType<typeof setup>;

const finalOf = (service: Fixture["service"], input: DraftInput) => {
  const draft = service.createDraft(input);
  return service.finalize(draft.id, draft.version);
};

/** A converted draft with its lines' quantities set, made final. */
const carry = (
  service: Fixture["service"],
  sources: readonly string[],
  target: string,
  quantities: readonly number[] | null = null,
  date = "2026-11-05"
): CommercialDocument => {
  const draft = service.convert(sources, target, { date });
  if (quantities === null) return service.finalize(draft.id, draft.version);
  const changed = service.updateDraft(draft.id, draft.version, {
    lines: draft.lines.map((line, index) => ({
      ...line,
      quantity: q(quantities[index] as number),
    })),
  });
  return service.finalize(changed.id, changed.version);
};

const discountOf = (document: CommercialDocument): number =>
  document.totals.discountTotal;

describe("amount discounts on the chain", () => {
  test("an order shipped in two parts and invoiced together keeps its line discount once", () => {
    const { service, ali, balanceOf } = setup();
    const order = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [product("vida", 10, { discountAmount: tl(100) })],
    });
    expect(order.totals.grandTotal).toBe(tl(1386));
    const first = carry(service, [order.id], "sales_dispatch", [4]);
    expect(first.lines[0]?.discountAmount).toBe(tl(40));
    const second = carry(service, [order.id], "sales_dispatch");
    expect(second.lines[0]?.discountAmount).toBe(tl(60));
    const invoice = carry(service, [first.id, second.id], "sales_invoice");
    expect(discountOf(invoice)).toBe(tl(100));
    expect(invoice.totals.grandTotal).toBe(tl(1386));
    expect(balanceOf(ali)).toBe(tl(1386));
  });

  test("an order invoiced in parts and returned in parts never credits past what was invoiced", () => {
    const { service, ali, balanceOf } = setup();
    const order = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [product("vida", 3, { discountAmount: tl(1) })],
    });
    const a = carry(service, [order.id], "sales_invoice", [1]);
    const b = carry(service, [order.id], "sales_invoice", [1]);
    const c = carry(service, [order.id], "sales_invoice");
    expect([a, b, c].map((each) => each.lines[0]?.discountAmount)).toEqual([
      33, 33, 34,
    ]);
    expect(discountOf(a) + discountOf(b) + discountOf(c)).toBe(tl(1));
    const invoiced = balanceOf(ali);
    // Each invoice returned in two parts.
    for (const invoice of [a, b, c]) {
      const back = service.convert([invoice.id], "sales_return", {
        date: "2026-11-06",
      });
      expect(back.lines[0]?.discountAmount).toBe(
        invoice.lines[0]?.discountAmount
      );
      service.finalize(back.id, back.version);
    }
    expect(balanceOf(ali)).toBe(0);
    // Each part rounds its own VAT: the parts add up to the order's payable within a kuruş each.
    expect(invoiced).toBe(
      a.totals.payable + b.totals.payable + c.totals.payable
    );
    expect(Math.abs(invoiced - order.totals.payable)).toBeLessThanOrEqual(2);
  });

  test("a document's amount discount carries on to a full return: nothing is credited twice", () => {
    const { service, ali, balanceOf } = setup();
    const invoice = finalOf(service, {
      type: "sales_invoice",
      date: "2026-11-01",
      accountId: ali,
      documentDiscount: { amount: tl(100) },
      lines: [product("vida", 10)],
    });
    expect(invoice.totals.payable).toBe(tl(1386));
    const back = carry(service, [invoice.id], "sales_return");
    expect(back.documentDiscountInput).toBeNull();
    expect(back.lines[0]?.discountAmount).toBe(tl(100));
    expect(back.totals.payable).toBe(tl(1386));
    expect(balanceOf(ali)).toBe(0);
  });

  test("a quote's document discount reaches the order and the invoice", () => {
    const { service, ali, balanceOf } = setup();
    const quote = finalOf(service, {
      type: "quote",
      date: "2026-11-01",
      accountId: ali,
      documentDiscount: { amount: tl(50) },
      lines: [product("vida", 2), product("boya", 3)],
    });
    const order = carry(service, [quote.id], "sales_order");
    expect(order.totals.payable).toBe(quote.totals.payable);
    const invoice = carry(service, [order.id], "sales_invoice");
    expect(invoice.totals.payable).toBe(quote.totals.payable);
    expect(balanceOf(ali)).toBe(quote.totals.payable);
    // An offer is not used up: a second order of part of it takes its share again.
    const again = service.convert([quote.id], "sales_order", {
      date: "2026-11-02",
    });
    const part = service.updateDraft(again.id, again.version, {
      lines: again.lines.map((line) => ({ ...line, quantity: q(1) })),
    });
    expect(part.lines.map((line) => line.discountAmount)).toEqual(
      quote.lines.map((line) =>
        Math.round(line.allocatedDiscount / line.quantity / 1e-4)
      )
    );
  });

  test("orders merged into one invoice: each line keeps its own order's discount", () => {
    const { service, ali } = setup();
    const withRate = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      documentDiscount: { rate: pct(10) },
      lines: [product("vida", 3)],
    });
    const plain = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [product("boya", 7)],
    });
    const invoice = carry(service, [withRate.id, plain.id], "sales_invoice");
    expect(invoice.totals.payable).toBe(
      withRate.totals.payable + plain.totals.payable
    );
    expect(invoice.totals.vatTotal).toBe(
      withRate.totals.vatTotal + plain.totals.vatTotal
    );
  });

  test("two lines of one draft from one source line share its discount, and a cancelled part gives its share back", () => {
    const { service, ali } = setup();
    const order = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [product("vida", 3, { discountAmount: tl(1) })],
    });
    const source = order.lines[0]?.id as string;
    const split = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-02",
      accountId: ali,
      lines: [
        product("vida", 1, { sourceLineId: source, discountAmount: tl(999) }),
        product("vida", 1, { sourceLineId: source }),
      ],
    });
    expect(split.lines.map((line) => line.discountAmount)).toEqual([33, 33]);
    const shipped = service.finalize(split.id, split.version);
    const rest = carry(service, [order.id], "sales_dispatch");
    expect(rest.lines[0]?.discountAmount).toBe(34);
    service.cancel(rest.id, { reason: "Yanlış", date: "2026-11-06" });
    service.cancel(shipped.id, { reason: "Yanlış", date: "2026-11-06" });
    const whole = carry(service, [order.id], "sales_dispatch");
    expect(whole.lines[0]?.discountAmount).toBe(tl(1));
  });

  test("a draft saved before a part was finalized takes what is left at its own finalization", () => {
    const { service, ali } = setup();
    const order = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [product("vida", 10, { discountAmount: tl(100) })],
    });
    const early = service.convert([order.id], "sales_dispatch", {
      date: "2026-11-02",
    });
    const early6 = service.updateDraft(early.id, early.version, {
      lines: [{ ...early.lines[0], quantity: q(6) } as never],
    });
    expect(early6.lines[0]?.discountAmount).toBe(tl(60));
    carry(service, [order.id], "sales_dispatch", [4]);
    // Its own share is still 60 of the 60 left for the last 6.
    const late = service.finalize(early6.id, early6.version);
    expect(late.lines[0]?.discountAmount).toBe(tl(60));
  });

  test("a part a sibling took too much from leaves nothing more to carry", () => {
    const { service, ali, db } = setup();
    const order = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [product("vida", 10, { discountAmount: tl(100) })],
    });
    const first = carry(service, [order.id], "sales_dispatch", [4]);
    // A line written before the rule: it took the whole amount for a part.
    db.prepare(
      "UPDATE commercialdocument_line SET discount_amount = ? WHERE id = ?"
    ).run(tl(100), first.lines[0]?.id as string);
    const draft = service.convert([order.id], "sales_dispatch", {
      date: "2026-11-06",
    });
    expect(draft.lines[0]?.discountAmount).toBe(0);
    // A part past what is left takes what is left, and is refused at finalization.
    const over = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-06",
      accountId: ali,
      lines: [
        product("vida", 7, { sourceLineId: order.lines[0]?.id as string }),
      ],
    });
    expect(over.lines[0]?.discountAmount).toBe(0);
  });

  test("a line without an amount discount, a zero quantity and a price-only line carry nothing", () => {
    const { service, ali } = setup();
    const order = finalOf(service, {
      type: "sales_order",
      date: "2026-11-01",
      accountId: ali,
      lines: [
        product("vida", 2, { discountRates: [pct(10)] }),
        {
          description: "Nakliye",
          quantity: q(1),
          unitPrice: p(50),
          vatRate: pct(20),
        },
      ],
    });
    const draft = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-02",
      accountId: ali,
      lines: [
        product("vida", 0, { sourceLineId: order.lines[0]?.id as string }),
        {
          description: "Nakliye",
          quantity: q(1),
          unitPrice: p(50),
          vatRate: pct(20),
          sourceLineId: order.lines[1]?.id as string,
        },
      ],
    });
    expect(draft.lines.map((line) => line.discountAmount)).toEqual([0, 0]);
  });
});
