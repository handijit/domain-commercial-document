import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { migratePartySchema } from "@handijitcom/domain-party/sqlite";
import { describe, expect, test } from "vitest";

import type {
  CommercialDocument,
  DraftInput,
  LineInput,
} from "../../lib/index";
import {
  breakdownRows,
  calculateCommercialDocument,
  commercialDocumentPaper,
  commercialDocumentPrintData,
} from "../../lib/index";
import {
  COMMERCIAL_DOCUMENT_SCHEMA_SQL,
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  createCommercialDocumentService,
  migrateCommercialDocumentSchema,
} from "../../lib/sqlite";
import { product, setup } from "../support/world";
import { p, pct, q, tl } from "../support/units";

// The discount a quote, a proforma or an order gives on its whole goes on in the lines made from it,
// and is shown under them, as the source shows it. What it comes to is not changed by that.

type Fixture = ReturnType<typeof setup>;

const finalOf = (
  { service }: Fixture,
  input: Partial<DraftInput> & Pick<DraftInput, "lines" | "type">,
  accountId: string
): CommercialDocument => {
  const draft = service.createDraft({
    date: "2026-11-01",
    accountId,
    ...input,
  });
  return service.finalize(draft.id, draft.version);
};

const draftFrom = (
  { service }: Fixture,
  sources: readonly CommercialDocument[],
  type = "sales_invoice"
): CommercialDocument =>
  service.convert(
    sources.map(({ id }) => id),
    type,
    { date: "2026-11-05" }
  );

const discountsOf = (document: CommercialDocument): [string, number][] =>
  breakdownRows(document)
    .filter(({ kind }) => kind === "discount")
    .map(({ label, amount }) => [label, amount]);

const printed = (document: CommercialDocument) =>
  commercialDocumentPrintData(document, { company: { name: "Han" } });

/** The rows above the grand total add up to it, and the lines' amounts to the first row. */
const checkSums = (document: CommercialDocument): void => {
  const rows = breakdownRows(document);
  const total = rows.findIndex(({ kind }) => kind === "total");
  expect(
    rows.slice(0, total).reduce((sum, { amount }) => sum + amount, 0)
  ).toBe(rows[total]?.amount);
  // What stands under the lines is what the lines were given of it.
  const carried = document.lines.reduce(
    (sum, { carriedDiscount }) => sum + (carriedDiscount?.amount ?? 0),
    0
  );
  const lineAmounts = printed(document).lines.reduce(
    (sum, { amount }) => sum + amount,
    0
  );
  const own = document.totals.documentDiscount;
  if (!document.pricesIncludeVat)
    expect(lineAmounts - carried - own).toBe(document.totals.subtotal);
};

describe("a document's discount in what is made from it", () => {
  test("stands under the lines with its rate, through the order and the invoice", () => {
    const fx = setup();
    const quote = finalOf(
      fx,
      {
        type: "quote",
        documentDiscount: { rate: pct(10) },
        lines: [product("vida", 3), product("boya", 7)],
      },
      fx.ali
    );
    const orderDraft = draftFrom(fx, [quote], "sales_order");
    const order = fx.service.finalize(orderDraft.id, orderDraft.version);
    const invoiceDraft = draftFrom(fx, [order]);
    const invoice = fx.service.finalize(invoiceDraft.id, invoiceDraft.version);
    for (const document of [orderDraft, order, invoiceDraft, invoice]) {
      expect(document.totals).toMatchObject({
        grandTotal: quote.totals.grandTotal,
        vatTotal: quote.totals.vatTotal,
        subtotal: quote.totals.subtotal,
      });
      expect(discountsOf(document)).toEqual(discountsOf(quote));
      expect(discountsOf(document)[0]?.[0]).toBe("İskonto (%10)");
      expect(printed(document).lines.map(({ amount }) => amount)).toEqual(
        printed(quote).lines.map(({ amount }) => amount)
      );
      expect(printed(document).facts.hasDiscounts).toBe(false);
      checkSums(document);
    }
    expect(order.lines[0]?.carriedDiscount?.from).toBe("quote");
    expect(invoice.lines[0]?.carriedDiscount?.from).toBe("order");
  });

  test("the draft's changes change it: a quantity, a line taken out, a discount of the line", () => {
    const fx = setup();
    const quote = finalOf(
      fx,
      {
        type: "quote",
        documentDiscount: { amount: tl(100) },
        lines: [product("vida", 4), product("boya", 5)],
      },
      fx.ali
    );
    const draft = draftFrom(fx, [quote], "sales_order");
    expect(discountsOf(draft)).toEqual([["İskonto", -tl(100)]]);
    const [first, second] = draft.lines as unknown as [LineInput, LineInput];
    const half = fx.service.updateDraft(draft.id, draft.version, {
      lines: [{ ...first, quantity: q(2) }, second],
    });
    checkSums(half);
    const share = draft.lines[0]?.carriedDiscount?.amount as number;
    expect(half.lines[0]?.carriedDiscount?.amount).toBe(Math.floor(share / 2));
    const one = fx.service.updateDraft(draft.id, half.version, {
      lines: [first],
    });
    checkSums(one);
    expect(discountsOf(one)).toEqual([["İskonto", -share]]);
    const both = fx.service.updateDraft(draft.id, one.version, {
      lines: [{ ...first, discountRates: [pct(10)] }],
    });
    checkSums(both);
    expect(discountsOf(both)).toEqual([
      ["Satır iskontoları", -tl(50.2)],
      ["İskonto", -share],
    ]);
    // A line no longer from the quote brings nothing of it.
    const freed = fx.service.updateDraft(draft.id, both.version, {
      lines: [{ ...first, sourceLineId: null, discountAmount: tl(0) }],
    });
    expect(freed.lines[0]?.carriedDiscount).toBeNull();
    expect(discountsOf(freed)).toEqual([]);
  });

  test("beside a discount of its own it says whose it is", () => {
    const fx = setup();
    const ownOf = (sources: readonly CommercialDocument[], type: string) => {
      const draft = draftFrom(fx, sources, type);
      const own = fx.service.updateDraft(draft.id, draft.version, {
        documentDiscount: { rate: pct(5) },
      });
      checkSums(own);
      return own;
    };
    const quoteOf = (type: string, rate: number): CommercialDocument =>
      finalOf(
        fx,
        {
          type,
          documentDiscount: { rate: pct(rate) },
          lines: [product("vida", 2)],
        },
        fx.ali
      );
    const quote = quoteOf("quote", 10);
    const order = ownOf([quote], "sales_order");
    expect(discountsOf(order).map(([label]) => label)).toEqual([
      "Tekliften gelen iskonto (%10)",
      "İskonto (%5)",
    ]);
    // Two discounts together have no one rate; two kinds of source no one name.
    const final = fx.service.finalize(order.id, order.version);
    const invoice = ownOf([final], "sales_invoice");
    expect(discountsOf(invoice)[0]?.[0]).toBe("Siparişten gelen iskonto");
    const mixed = ownOf(
      [quoteOf("quote", 10), quoteOf("proforma", 10)],
      "sales_invoice"
    );
    expect(discountsOf(mixed)[0]?.[0]).toBe(
      "Önceki belgelerden gelen iskonto (%10)"
    );
    const rates = draftFrom(fx, [quoteOf("quote", 10), quoteOf("quote", 20)]);
    expect(discountsOf(rates).map(([label]) => label)).toEqual(["İskonto"]);
    checkSums(rates);
  });

  test("beside a line typed in, without a discount; a source without a name of its own", () => {
    const line = { quantity: q(1), unitPrice: p(100), vatRate: pct(20) };
    const input = {
      date: "2026-11-05",
      documentDiscount: { rate: pct(5) },
      lines: [
        {
          ...line,
          discountAmount: tl(10),
          carriedDiscount: {
            amount: tl(10),
            rate: pct(10),
            from: "receipt" as const,
          },
        },
        line,
      ],
    };
    const { totals, result } = calculateCommercialDocument(input);
    const rows = breakdownRows({ ...input, totals, taxes: result.taxes });
    expect(rows.map(({ label, amount }) => [label, amount])).toEqual([
      ["Mal / hizmet toplamı", tl(200)],
      ["Önceki belgelerden gelen iskonto (%10)", -tl(10)],
      ["İskonto (%5)", -tl(9.5)],
      ["KDV %20", tl(36.1)],
      ["Genel toplam", tl(216.6)],
    ]);
  });

  test("prices with VAT: the same total and VAT, the rows add up", () => {
    const fx = setup();
    const quote = finalOf(
      fx,
      {
        type: "quote",
        pricesIncludeVat: true,
        documentDiscount: { amount: tl(33.33) },
        lines: [product("vida", 3), product("montaj", 1)],
      },
      fx.ali
    );
    const draft = draftFrom(fx, [quote]);
    checkSums(draft);
    expect(draft.totals.grandTotal).toBe(quote.totals.grandTotal);
    expect(draft.totals.vatTotal).toBe(quote.totals.vatTotal);
    expect(discountsOf(draft)).toEqual(discountsOf(quote));
  });

  test("is left out of a draft that asks for it, and no later part takes it instead", () => {
    const fx = setup();
    const order = finalOf(
      fx,
      {
        type: "sales_order",
        documentDiscount: { amount: tl(90) },
        lines: [product("montaj", 3, { discountAmount: tl(30) })],
      },
      fx.ali
    );
    const draft = draftFrom(fx, [order]);
    expect(discountsOf(draft)).toEqual([
      ["Satır iskontoları", -tl(30)],
      ["İskonto", -tl(90)],
    ]);
    const part = fx.service.updateDraft(draft.id, draft.version, {
      dropsCarriedDiscount: true,
      lines: draft.lines.map((line) => ({ ...line, quantity: q(1) })),
    });
    expect(part.dropsCarriedDiscount).toBe(true);
    expect(discountsOf(part)).toEqual([["İskonto", -tl(10)]]);
    // Taken back while it is a draft, the discount is there again.
    const again = fx.service.updateDraft(draft.id, part.version, {
      dropsCarriedDiscount: false,
    });
    expect(discountsOf(again)).toEqual([
      ["Satır iskontoları", -tl(10)],
      ["İskonto", -tl(30)],
    ]);
    const left = fx.service.updateDraft(draft.id, again.version, {
      dropsCarriedDiscount: true,
    });
    fx.service.finalize(left.id, left.version);
    const rest = draftFrom(fx, [order]);
    expect(rest.dropsCarriedDiscount).toBe(false);
    expect(discountsOf(rest)).toEqual([
      ["Satır iskontoları", -tl(20)],
      ["İskonto", -tl(60)],
    ]);
  });
});

describe("a file of the version before", () => {
  test("its documents stay as they were printed; what is left of an order goes on", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateCommercialDocumentSchema(db);
    const fx = setup();
    const order = finalOf(
      fx,
      {
        type: "sales_order",
        documentDiscount: { amount: tl(90) },
        lines: [product("montaj", 3)],
      },
      fx.ali
    );
    const draft = draftFrom(fx, [order]);
    const part = fx.service.updateDraft(draft.id, draft.version, {
      lines: draft.lines.map((line) => ({ ...line, quantity: q(1) })),
    });
    const issued = fx.service.finalize(part.id, part.version);
    // As version 10 wrote it: the two discounts in one amount.
    fx.db.exec(
      "UPDATE commercialdocument_line SET carried_discount = 0, carried_discount_from = NULL"
    );
    const old = fx.service.get(issued.id) as CommercialDocument;
    expect(old.totals).toEqual(issued.totals);
    expect(old.lines[0]?.carriedDiscount).toBeNull();
    expect(printed(old).lines[0]?.discount).toBe(tl(30));
    const rest = draftFrom(fx, [order]);
    expect(rest.lines[0]?.carriedDiscount?.amount).toBe(tl(60));
  });

  test("step 11 adds its columns and touches no amount", () => {
    expect(COMMERCIAL_DOCUMENT_SCHEMA_STEPS).toHaveLength(11);
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    expect(COMMERCIAL_DOCUMENT_SCHEMA_STEPS[0]).toBe(
      COMMERCIAL_DOCUMENT_SCHEMA_SQL
    );
    for (const step of COMMERCIAL_DOCUMENT_SCHEMA_STEPS.slice(0, 10))
      if (typeof step === "string") db.exec(step);
      else step(db as never);
    db.exec(`INSERT INTO commercialdocument_document
        (id, version, created_at, updated_at, type, direction, status, date, currency, discount_amount, grand_total, search)
      VALUES ('01900000-0000-7000-8000-000000000001', 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z',
        'sales_order', 'sales', 'draft', '2026-11-01', 'TRY', 500, 12345, '');
      INSERT INTO commercialdocument_line
        (id, version, created_at, updated_at, document_id, position, quantity, discount_amount, search)
      VALUES ('01900000-0000-7000-8000-000000000002', 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z',
        '01900000-0000-7000-8000-000000000001', 1, 10000, 77, '')`);
    db.exec(COMMERCIAL_DOCUMENT_SCHEMA_STEPS[10] as string);
    const service = createCommercialDocumentService(createDataContext(db));
    const read = service.get(
      "01900000-0000-7000-8000-000000000001"
    ) as CommercialDocument;
    expect(read).toMatchObject({
      documentDiscountInput: { amount: 500 },
      dropsCarriedDiscount: false,
      isDiscountChanged: false,
    });
    expect(read.lines[0]).toMatchObject({
      discountAmount: 77,
      carriedDiscount: null,
    });
  });
});

describe("the discount of an approved order", () => {
  const orderOf = (
    fx: Fixture,
    more: Partial<DraftInput> = {}
  ): CommercialDocument =>
    finalOf(
      fx,
      {
        type: "sales_order",
        lines: [product("vida", 4), product("boya", 5)],
        ...more,
      },
      fx.ali
    );

  test("changes its totals and VAT; the one before undoes it", () => {
    const fx = setup();
    const order = orderOf(fx);
    const { document, before } = fx.service.setDocumentDiscount(order.id, {
      rate: pct(10),
    });
    expect(before).toBeNull();
    // As an order given the discount from the start.
    const same = orderOf(fx, { documentDiscount: { rate: pct(10) } });
    expect(document.totals).toEqual(same.totals);
    expect(document.baseTotals).toEqual(same.baseTotals);
    expect(document.taxes).toEqual(same.taxes);
    expect(document.lines.map((line) => line.allocatedDiscount)).toEqual(
      same.lines.map((line) => line.allocatedDiscount)
    );
    expect(document).toMatchObject({
      status: "final",
      number: order.number,
      isDiscountChanged: true,
      documentDiscountInput: { rate: pct(10) },
    });
    expect(discountsOf(document)).toEqual(discountsOf(same));
    // The list says it too, and is ordered by it.
    const bigger = orderOf(fx, { documentDiscount: { amount: tl(1) } });
    const { rows } = fx.service.list({
      types: ["sales_order"],
      sort: { by: "payable", direction: "desc" },
    });
    expect(rows[0]?.id).toBe(bigger.id);
    expect(rows.find(({ id }) => id === order.id)?.totals).toEqual(same.totals);
    const amount = fx.service.setDocumentDiscount(order.id, { amount: tl(50) });
    expect(amount.before).toEqual({ rate: pct(10) });
    const back = fx.service.setDocumentDiscount(order.id, before);
    expect(back.before).toEqual({ amount: tl(50) });
    expect(back.document).toEqual({
      ...order,
      version: back.document.version,
      updatedAt: back.document.updatedAt,
    });
  });

  test("goes on to the invoice made from it", () => {
    const fx = setup();
    const order = orderOf(fx, { documentDiscount: { rate: pct(20) } });
    const { document } = fx.service.setDocumentDiscount(order.id, {
      rate: pct(5),
    });
    const draft = draftFrom(fx, [document]);
    const invoice = fx.service.finalize(draft.id, draft.version);
    expect(invoice.totals.grandTotal).toBe(document.totals.grandTotal);
    expect(discountsOf(invoice)).toEqual(discountsOf(document));
    expect(discountsOf(invoice)[0]?.[0]).toBe("İskonto (%5)");
    expect(fx.balanceOf(fx.ali)).toBe(document.totals.payable);
    expect(() => fx.service.setDocumentDiscount(order.id, null)).toThrow(
      `${invoice.number as string} numaralı fatura`
    );
    expect(() => fx.service.setDocumentDiscount(order.id, null)).toThrow(
      expect.objectContaining({
        code: "BLOCKED",
        details: expect.objectContaining({
          reason: "DISCOUNT_ORDER_INVOICED",
          documentId: invoice.id,
          documentType: "sales_invoice",
          number: invoice.number,
        }) as unknown,
      }) as Error
    );
    fx.service.cancel(invoice.id);
    expect(
      fx.service.setDocumentDiscount(order.id, null).document.totals
        .discountTotal
    ).toBe(0);
  });

  test("a part shipped before keeps its own; the rest takes what is left", () => {
    const fx = setup();
    const order = finalOf(
      fx,
      {
        type: "sales_order",
        documentDiscount: { amount: tl(40) },
        lines: [product("montaj", 4)],
      },
      fx.ali
    );
    const draft = draftFrom(fx, [order], "sales_dispatch");
    const part = fx.service.updateDraft(draft.id, draft.version, {
      lines: draft.lines.map((line) => ({ ...line, quantity: q(1) })),
    });
    fx.service.finalize(part.id, part.version);
    fx.service.setDocumentDiscount(order.id, { amount: tl(100) });
    const rest = draftFrom(fx, [order], "sales_dispatch");
    expect(rest.lines[0]?.carriedDiscount?.amount).toBe(tl(90));
  });

  test("is refused where it cannot change, with the reason", () => {
    const fx = setup();
    const order = orderOf(fx);
    const reasonOf = (run: () => unknown): unknown => {
      try {
        run();
      } catch (error) {
        return (error as { details: { reason: string } }).details.reason;
      }
      return null;
    };
    const change = (id: string) => () =>
      fx.service.setDocumentDiscount(id, { amount: tl(1) });
    const quote = finalOf(
      fx,
      { type: "quote", lines: [product("vida", 1)] },
      fx.ali
    );
    expect(reasonOf(change(quote.id))).toBe("DISCOUNT_ORDER_ONLY");
    const limit = order.totals.subtotal;
    expect(
      fx.service.setDocumentDiscount(order.id, { amount: limit }).document
        .totals.grandTotal
    ).toBe(0);
    for (const discount of [
      { amount: (limit + 1) as never },
      { rate: 10_001 as never },
    ])
      expect(() => fx.service.setDocumentDiscount(order.id, discount)).toThrow(
        expect.objectContaining({
          code: "INVALID",
          details: expect.objectContaining({ limit }) as unknown,
        }) as Error
      );
    fx.service.close(order.id);
    expect(reasonOf(change(order.id))).toBe("DISCOUNT_NOT_ALLOWED");
    fx.service.reopen(order.id);
    fx.service.cancel(order.id);
    expect(reasonOf(change(order.id))).toBe("ALREADY_CANCELLED");
    const draft = fx.service.createDraft({
      type: "sales_order",
      date: "2026-11-01",
      accountId: fx.ali,
      lines: [product("vida", 1)],
    });
    expect(reasonOf(change(draft.id))).toBe("NOT_FINAL");
  });

  test("each discount has a paper of its own; the ones printed before stay", () => {
    const fx = setup();
    const draft = fx.service.createDraft({
      type: "sales_order",
      date: "2026-11-01",
      accountId: fx.ali,
      documentDiscount: { rate: pct(3) },
      lines: [product("vida", 1)],
    });
    expect(commercialDocumentPaper(draft)).toBe(false);
    const order = fx.service.finalize(draft.id, draft.version);
    expect(commercialDocumentPaper(order)).toBe(true);
    const paperOf = (
      discount: Parameters<typeof fx.service.setDocumentDiscount>[1]
    ) =>
      commercialDocumentPaper(
        fx.service.setDocumentDiscount(order.id, discount).document
      );
    expect(paperOf({ rate: pct(10) })).toBe("discount-rate-1000");
    expect(paperOf({ amount: tl(5) })).toBe("discount-amount-500");
    expect(paperOf(null)).toBe("discount-none");
    expect(paperOf({ rate: pct(3) })).toBe(true);
  });
});
