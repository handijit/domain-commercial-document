import { describe, expect, test } from "vitest";

import { MISSING, product, setup, refusal } from "../support/world";
import { q } from "../support/units";

const code = refusal;

/** The fields a refusal names. */
const fieldsOf = (run: () => unknown): string[] => {
  try {
    run();
  } catch (error) {
    return (error as { fields: { field: string }[] }).fields.map(
      (each) => each.field
    );
  }
  throw new Error("expected a refusal");
};

// What the receiver of a dispatch did not take (bookkeeping §3.3, `despatch_undelivered`; the
// e-İrsaliye's rejection or partial acceptance): the quantity goes back to its order and is not
// invoiced, the stock engine reverses it, and Teslim Edilmeyenler lists it.

describe("a dispatch line its receiver did not take", () => {
  test("goes back to its order, is not left to invoice, comes back to stock", () => {
    const { service, ali, events } = setup();
    const orderDraft = service.createDraft({
      type: "sales_order",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 10)],
    });
    const order = service.finalize(orderDraft.id, orderDraft.version);
    const dispatchDraft = service.convert([order.id], "sales_dispatch", {
      date: "2026-11-11",
    });
    const dispatch = service.finalize(dispatchDraft.id, dispatchDraft.version);
    expect(service.get(order.id)?.status).toBe("closed");
    const lineId = dispatch.lines[0]?.id as string;
    service.recordUndelivered(dispatch.id, {
      date: "2026-11-12",
      lines: [{ lineId, quantity: q(3), reason: " Hasarlı " }],
    });
    expect(events.at(-1)).toMatchObject({
      type: "commercialdocument.undelivered",
      lines: [{ lineId, quantity: q(3), reason: "Hasarlı" }],
      stock: [
        {
          lineId,
          effect: "out",
          quantity: q(3),
          release: q(3),
          serialNumbers: [],
        },
      ],
    });
    // The order delivered 7 of 10: open again, 3 left to ship.
    expect(service.get(order.id)?.status).toBe("final");
    expect(service.remaining(order.id, "sales_dispatch")[0]?.remaining).toBe(
      q(3)
    );
    expect(service.remaining(dispatch.id, "sales_invoice")[0]).toMatchObject({
      undelivered: q(3),
      remaining: q(7),
    });
    expect(
      service.uninvoicedDispatches({ asOf: "2026-11-12" })[0]?.lines[0]
        ?.remaining
    ).toBe(q(7));
    expect(service.undelivered()).toMatchObject([
      {
        documentId: dispatch.id,
        number: dispatch.number,
        date: "2026-11-11",
        accountId: ali,
        partyName: "Ali Veli",
        lineId,
        position: 1,
        description: "Vida 4x40",
        quantity: q(3),
        reason: "Hasarlı",
        recordedOn: "2026-11-12",
      },
    ]);
    const invoiceDraft = service.convert([dispatch.id], "sales_invoice", {
      date: "2026-11-12",
    });
    expect(invoiceDraft.lines[0]?.quantity).toBe(q(7));
    service.finalize(invoiceDraft.id, invoiceDraft.version);
    // Invoiced 7, not taken 3: nothing is left of the dispatch.
    expect(service.get(dispatch.id)?.status).toBe("closed");
    expect(service.uninvoicedDispatches({ asOf: "2026-11-12" })).toEqual([]);
    expect(() =>
      service.recordUndelivered(dispatch.id, {
        date: "2026-11-12",
        lines: [{ lineId, quantity: q(1), reason: "Eksik" }],
      })
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          reason: "QUANTITY_EXCEEDS_REMAINING",
        }),
        message:
          "1. satırın miktarı kaynak satırda kalan miktarı aşıyor (kalan 0).",
      })
    );
    expect(service.rebuildProgress().fixed).toBe(0);
  });

  test("a cancelled dispatch hands back only what it still moved", () => {
    const { service, ali, events } = setup();
    const orderDraft = service.createDraft({
      type: "sales_order",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 10)],
    });
    const order = service.finalize(orderDraft.id, orderDraft.version);
    const dispatchDraft = service.convert([order.id], "sales_dispatch", {
      date: "2026-11-11",
    });
    const dispatch = service.finalize(dispatchDraft.id, dispatchDraft.version);
    service.recordUndelivered(dispatch.id, {
      date: "2026-11-12",
      lines: [
        {
          lineId: dispatch.lines[0]?.id as string,
          quantity: q(2),
          reason: "Hasarlı",
        },
      ],
    });
    service.cancel(dispatch.id, { reason: "Sevk iptal", date: "2026-11-13" });
    expect(events.at(-1)).toMatchObject({
      type: "commercialdocument.cancelled",
      stock: [{ quantity: q(8), release: q(8) }],
    });
    // A cancelled dispatch is no longer listed.
    expect(service.undelivered()).toEqual([]);
    expect(service.get(order.id)?.status).toBe("final");
  });

  test("the whole line, its serial numbers with it; the parts of one answer add up", () => {
    const { service, ali, events } = setup();
    const serials = ["S1", "S2", "S3", "S4", "S5"];
    const draft = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-10",
      accountId: ali,
      lines: [
        product("vida", 5, { serialNumbers: serials }),
        product("boya", 5),
      ],
    });
    const dispatch = service.finalize(draft.id, draft.version);
    const [first, second] = dispatch.lines.map((line) => line.id) as [
      string,
      string,
    ];
    expect(() =>
      service.recordUndelivered(dispatch.id, {
        date: "2026-11-11",
        lines: [
          { lineId: second, quantity: q(2), reason: "Eksik" },
          { lineId: second, quantity: q(4), reason: "Hasarlı" },
        ],
      })
    ).toThrow(code("QUANTITY_EXCEEDS_REMAINING"));
    service.recordUndelivered(dispatch.id, {
      date: "2026-11-11",
      lines: [
        { lineId: first, quantity: q(5), reason: "Reddedildi" },
        { lineId: second, quantity: q(2), reason: "Eksik" },
        { lineId: second, quantity: q(3), reason: "Hasarlı" },
      ],
    });
    expect(events.at(-1)).toMatchObject({
      type: "commercialdocument.undelivered",
      stock: [
        { lineId: first, quantity: q(5), release: 0, serialNumbers: serials },
        { lineId: second, quantity: q(5), release: 0, serialNumbers: [] },
      ],
    });
    // Nothing is left to invoice: the dispatch is closed.
    expect(service.get(dispatch.id)?.status).toBe("closed");
    expect(service.events(dispatch.id).map((each) => each.quantity)).toEqual([
      q(5),
      q(2),
      q(3),
    ]);
  });

  test("refusals: not a dispatch, a bad day, no lines, another line, a bad quantity or reason", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 2)],
    });
    const dispatch = service.finalize(draft.id, draft.version);
    const lineId = dispatch.lines[0]?.id as string;
    expect(
      fieldsOf(() =>
        service.recordUndelivered(dispatch.id, {
          date: "2026-02-30",
          lines: [{ lineId, quantity: q(1), reason: "x" }],
        })
      )
    ).toEqual(["date"]);
    expect(
      fieldsOf(() =>
        service.recordUndelivered(dispatch.id, {
          date: "2026-11-11",
          lines: [],
        })
      )
    ).toEqual(["lines"]);
    expect(() =>
      service.recordUndelivered(dispatch.id, {
        date: "2026-11-11",
        lines: [{ lineId: MISSING, quantity: q(1), reason: "x" }],
      })
    ).toThrow(code("LINE_NOT_FOUND"));
    for (const quantity of [0, 0.5])
      expect(
        fieldsOf(() =>
          service.recordUndelivered(dispatch.id, {
            date: "2026-11-11",
            lines: [{ lineId, quantity: quantity as never, reason: "x" }],
          })
        )
      ).toEqual(["lines.0.quantity"]);
    expect(
      fieldsOf(() =>
        service.recordUndelivered(dispatch.id, {
          date: "2026-11-11",
          lines: [{ lineId, quantity: q(1), reason: "" }],
        })
      )
    ).toEqual(["lines.0.reason"]);
    const invoiceDraft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 1)],
    });
    const invoice = service.finalize(invoiceDraft.id, invoiceDraft.version);
    expect(() =>
      service.recordUndelivered(invoice.id, {
        date: "2026-11-11",
        lines: [
          {
            lineId: invoice.lines[0]?.id as string,
            quantity: q(1),
            reason: "x",
          },
        ],
      })
    ).toThrow(code("UNDELIVERED_NOT_ALLOWED"));
  });

  test("Teslim Edilmeyenler by the answer's day and the account", () => {
    const { service, ali, supplier } = setup();
    const record = (account: string, type: string, date: string) => {
      const draft = service.createDraft({
        type,
        date: "2026-11-01",
        accountId: account,
        lines: [product("vida", 4)],
      });
      const dispatch = service.finalize(draft.id, draft.version);
      service.recordUndelivered(dispatch.id, {
        date,
        lines: [
          {
            lineId: dispatch.lines[0]?.id as string,
            quantity: q(1),
            reason: date,
          },
        ],
      });
    };
    record(ali, "sales_dispatch", "2026-11-05");
    record(ali, "sales_dispatch", "2026-11-08");
    record(supplier, "purchase_dispatch", "2026-11-09");
    const reasons = (query?: Parameters<typeof service.undelivered>[0]) =>
      service.undelivered(query).map((row) => row.reason);
    expect(reasons()).toEqual(["2026-11-09", "2026-11-08", "2026-11-05"]);
    expect(reasons({ from: "2026-11-06", to: "2026-11-08" })).toEqual([
      "2026-11-08",
    ]);
    expect(reasons({ accountId: supplier })).toEqual(["2026-11-09"]);
  });
});
