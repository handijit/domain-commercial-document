import { describe, expect, test } from "vitest";

import { breakdownRows } from "../../lib/index";
import type {
  CommercialDocument,
  DocumentDiscount,
  LineInput,
} from "../../lib/index";
import { generator } from "../support/random";
import type { Rng } from "../support/random";
import { product, PRODUCTS, setup } from "../support/world";
import { pct, q } from "../support/units";

// The chain's amount discounts under random documents and random partial conversions, merges
// and returns: whatever the path, the parts never carry more discount or more base than their
// source, and once the source is used up they add up to it exactly. The VAT is each document's
// own rounding (line by line), so a total may be off by half a kuruş a line, never by a discount.

type Fixture = ReturnType<typeof setup>;

const ITEMS = ["vida", "boya", "montaj"] as const;

const totalOf = (
  documents: readonly CommercialDocument[],
  pick: (document: CommercialDocument) => number
): number => documents.reduce((sum, document) => sum + pick(document), 0);

/** What the documents' lines were given of the discount of the order as a whole. */
const carriedIn = (documents: readonly CommercialDocument[]): number =>
  totalOf(documents, ({ lines }) =>
    lines.reduce(
      (sum, { carriedDiscount }) => sum + (carriedDiscount?.amount ?? 0),
      0
    )
  );

/** The rows under the lines add up to the grand total, the discount brought along among them. */
const checkRows = (document: CommercialDocument): void => {
  const rows = breakdownRows(document);
  const total = rows.findIndex(({ kind }) => kind === "total");
  expect(
    rows.slice(0, total).reduce((sum, { amount }) => sum + amount, 0)
  ).toBe(document.totals.grandTotal);
  expect(
    rows
      .filter(({ kind }) => kind === "discount")
      .reduce((sum, { amount }) => sum - amount, 0)
  ).toBe(document.totals.discountTotal);
};

const lineCount = (documents: readonly CommercialDocument[]): number =>
  totalOf(documents, (document) => document.lines.length);

/**
 * A converted draft of `sourceIds` with a random part of each line (all of it when `whole`),
 * the lines left at nothing dropped; made final. Null when nothing is left.
 */
const convertPart = (
  fx: Fixture,
  rng: Rng,
  sourceIds: readonly string[],
  target: string,
  whole: boolean
): CommercialDocument => {
  const draft = fx.service.convert(sourceIds, target, { date: "2026-11-05" });
  if (whole) return fx.service.finalize(draft.id, draft.version);
  const parts = draft.lines.map((line) => ({
    ...line,
    quantity: q(rng.int(0, line.quantity / 10_000)),
  }));
  const kept = parts.filter((line) => line.quantity > 0);
  const changed = fx.service.updateDraft(draft.id, draft.version, {
    lines: kept.length > 0 ? kept : [draft.lines[0] as LineInput],
  });
  return fx.service.finalize(changed.id, changed.version);
};

/** Whether anything of a final document is left for a target. */
const isOpen = (fx: Fixture, id: string, target: string): boolean =>
  fx.service.remaining(id, target).some((line) => (line.remaining ?? 0) > 0);

/** One random order taken through dispatches, invoices and returns, its sums checked. */
const scenario = (seed: number): void => {
  const rng = generator(seed);
  const fx = setup();
  const lines = Array.from({ length: rng.int(1, 3) }, () => {
    const id = ITEMS[rng.int(0, ITEMS.length - 1)] as (typeof ITEMS)[number];
    const quantity = rng.int(1, 9);
    const gross = quantity * Math.round((PRODUCTS[id]?.unitPrice ?? 0) / 100);
    return product(id, quantity, {
      discountAmount: (rng.next() < 0.5
        ? rng.int(0, Math.floor(gross * 0.3))
        : 0) as never,
    });
  });
  const kind = rng.int(0, 2);
  const documentDiscount: DocumentDiscount | null =
    kind === 0
      ? { amount: rng.int(1, 5_000) as never }
      : kind === 1
        ? { rate: pct(rng.int(1, 15)) }
        : null;
  const draft = fx.service.createDraft({
    type: "sales_order",
    date: "2026-11-01",
    accountId: fx.ali,
    documentDiscount,
    lines,
  });
  const order = fx.service.finalize(draft.id, draft.version);

  // Delivered in random parts: dispatches, or invoices straight from the order.
  const dispatches: CommercialDocument[] = [];
  const invoices: CommercialDocument[] = [];
  for (let round = 0; isOpen(fx, order.id, "sales_dispatch"); round += 1) {
    const target = rng.next() < 0.6 ? "sales_dispatch" : "sales_invoice";
    const part = convertPart(fx, rng, [order.id], target, round >= 3);
    (target === "sales_dispatch" ? dispatches : invoices).push(part);
    const delivered = [...dispatches, ...invoices];
    expect(
      totalOf(delivered, (each) => each.totals.discountTotal)
    ).toBeLessThanOrEqual(order.totals.discountTotal);
    expect(
      totalOf(delivered, (each) => each.totals.subtotal)
    ).toBeLessThanOrEqual(order.totals.subtotal);
    expect(carriedIn(delivered)).toBeLessThanOrEqual(
      order.totals.documentDiscount
    );
  }
  const delivered = [...dispatches, ...invoices];
  expect(carriedIn(delivered)).toBe(order.totals.documentDiscount);
  expect(totalOf(delivered, (each) => each.totals.discountTotal)).toBe(
    order.totals.discountTotal
  );
  expect(totalOf(delivered, (each) => each.totals.subtotal)).toBe(
    order.totals.subtotal
  );

  // The dispatches invoiced in random groups, each in random parts.
  for (let round = 0; ; round += 1) {
    const open = dispatches.filter((each) =>
      isOpen(fx, each.id, "sales_invoice")
    );
    if (open.length === 0) break;
    const group = open.filter((_, n) => n === 0 || rng.next() < 0.5);
    invoices.push(
      convertPart(
        fx,
        rng,
        group.map((each) => each.id),
        "sales_invoice",
        round >= 4
      )
    );
  }
  expect(totalOf(invoices, (each) => each.totals.discountTotal)).toBe(
    order.totals.discountTotal
  );
  expect(totalOf(invoices, (each) => each.totals.subtotal)).toBe(
    order.totals.subtotal
  );
  expect(carriedIn(invoices)).toBe(order.totals.documentDiscount);
  for (const document of [order, ...dispatches, ...invoices])
    checkRows(document);
  const slack = Math.ceil((lineCount(invoices) + order.lines.length) / 2);
  const invoiced = fx.balanceOf(fx.ali);
  expect(invoiced).toBe(totalOf(invoices, (each) => each.totals.payable));
  expect(invoiced).toBeLessThanOrEqual(order.totals.payable + slack);
  expect(invoiced).toBeGreaterThanOrEqual(order.totals.payable - slack);

  // Returns: random parts of random invoices, then (most of the time) the rest of each.
  const returns: CommercialDocument[] = [];
  const returnAll = rng.next() < 0.7;
  for (const invoice of invoices) {
    const before = returns.length;
    for (let round = 0; isOpen(fx, invoice.id, "sales_return"); round += 1) {
      if (round >= 2 && !returnAll) break;
      returns.push(
        convertPart(fx, rng, [invoice.id], "sales_return", round >= 2)
      );
    }
    const own = returns.slice(before);
    const credited = totalOf(own, (each) => each.totals.discountTotal);
    const base = totalOf(own, (each) => each.totals.subtotal);
    expect(credited).toBeLessThanOrEqual(invoice.totals.discountTotal);
    expect(base).toBeLessThanOrEqual(invoice.totals.subtotal);
    if (!isOpen(fx, invoice.id, "sales_return")) {
      expect(credited).toBe(invoice.totals.discountTotal);
      expect(base).toBe(invoice.totals.subtotal);
    }
  }
  const returnSlack = Math.ceil((lineCount(returns) + lineCount(invoices)) / 2);
  const balance = fx.balanceOf(fx.ali);
  expect(balance).toBe(
    invoiced - totalOf(returns, (each) => each.totals.payable)
  );
  expect(balance).toBeGreaterThanOrEqual(-returnSlack);
  if (returnAll) expect(Math.abs(balance)).toBeLessThanOrEqual(returnSlack);
};

describe("amount discounts on the chain, at random", () => {
  test("random orders, partial dispatches, merged invoices and partial returns add up to their source", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      try {
        scenario(seed);
      } catch (error) {
        throw new Error(`seed ${String(seed)}: ${String(error)}`, {
          cause: error,
        });
      }
    }
    // 60 SQLite worlds: well under a second locally, several seconds on a shared CI runner.
  }, 60_000);
});
