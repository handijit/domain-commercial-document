import { describe, expect, test } from "vitest";

import type { CommercialDocumentEvent } from "../../lib/index";
import { product, setup, refusal } from "../support/world";
import { q } from "../support/units";

type Service = ReturnType<typeof setup>["service"];

/**
 * What a stock engine holds reserved per order line, from the events alone: the reading the
 * hook's contract asks of it. A `reserve` line reserves on `commercialdocument.finalized` and
 * `commercialdocument.reopened`, is given back on `commercialdocument.cancelled` and released on `commercialdocument.closed`; a
 * delivery's `release` comes off its source line on `commercialdocument.finalized` and goes back on
 * `commercialdocument.cancelled`.
 */
const reservedBy = (
  events: readonly CommercialDocumentEvent[]
): Map<string, number> => {
  const held = new Map<string, number>();
  const add = (lineId: string, quantity: number): void => {
    held.set(lineId, (held.get(lineId) ?? 0) + quantity);
  };
  for (const event of events) {
    if (!("stock" in event)) continue;
    const sign =
      event.type === "commercialdocument.finalized" ||
      event.type === "commercialdocument.reopened"
        ? 1
        : -1;
    for (const line of event.stock) {
      if (line.effect === "reserve") add(line.lineId, sign * line.quantity);
      if (line.sourceLineId !== null && line.release > 0)
        add(line.sourceLineId, -sign * line.release);
    }
  }
  return held;
};

const finalOrder = (service: Service, account: string, quantity = 10) =>
  service.finalize(
    service.createDraft({
      type: "sales_order",
      date: "2026-11-02",
      accountId: account,
      lines: [product("vida", quantity), product("montaj", 1)],
    }).id,
    1
  );

/** Finalizes a conversion of `sourceId`, its first line set to `quantity`. */
const deliver = (
  service: Service,
  sourceId: string,
  quantity: number,
  type = "sales_dispatch"
) => {
  const draft = service.convert([sourceId], type, { date: "2026-11-03" });
  const line = draft.lines[0] as (typeof draft.lines)[number];
  return service.finalize(
    draft.id,
    service.updateDraft(draft.id, draft.version, {
      lines: [{ ...line, id: line.id, quantity: q(quantity) }],
    }).version
  );
};

describe("an order closed by hand", () => {
  test("is no source any more: neither converted nor carried on by a draft made before", () => {
    const { service, ali } = setup();
    const order = finalOrder(service, ali);
    const early = service.convert([order.id], "sales_dispatch", {
      date: "2026-11-03",
    });
    service.close(order.id, "Kalanı gönderilmeyecek");
    for (const type of ["sales_dispatch", "sales_invoice"])
      expect(() =>
        service.convert([order.id], type, { date: "2026-11-03" })
      ).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ reason: "SOURCE_CLOSED" }),
          message: expect.stringContaining("SSP2026000000001"),
        })
      );
    expect(() => service.finalize(early.id, early.version)).toThrow(
      refusal("SOURCE_CLOSED")
    );
    // Opened again, it is a source again.
    service.reopen(order.id);
    expect(service.finalize(early.id, early.version).status).toBe("final");
  });

  test("the reservation is released once: close, cancel, reopen and a delivery cancelled after the close", () => {
    const { service, ali, events } = setup();
    const order = finalOrder(service, ali);
    const line = order.lines[0]?.id as string;
    expect(reservedBy(events).get(line)).toBe(q(10));
    const dispatch = deliver(service, order.id, 4);
    expect(reservedBy(events).get(line)).toBe(q(6));
    service.close(order.id);
    expect(reservedBy(events).get(line)).toBe(0);
    // The delivery cancelled while the order is closed: its 4 are not reserved again.
    service.cancel(dispatch.id, { reason: "Hatalı", date: "2026-11-04" });
    const undone = events.at(-1);
    expect(
      undone?.type === "commercialdocument.cancelled" &&
        undone.stock.map((each) => [each.effect, each.release])
    ).toEqual([["out", 0]]);
    expect(reservedBy(events).get(line)).toBe(0);
    // Opened again: the whole undelivered rest is reserved again.
    service.reopen(order.id);
    const reopened = events.at(-1);
    expect(
      reopened?.type === "commercialdocument.reopened" &&
        reopened.stock.map((each) => [each.effect, each.lineId, each.quantity])
    ).toEqual([["reserve", line, q(10)]]);
    expect(reservedBy(events).get(line)).toBe(q(10));
    // Closed and cancelled: the close released it all, the cancellation gives back nothing.
    service.close(order.id);
    service.cancel(order.id, { reason: "Vazgeçildi", date: "2026-11-05" });
    const cancelled = events.at(-1);
    expect(
      cancelled?.type === "commercialdocument.cancelled" && cancelled.stock
    ).toEqual([]);
    expect(reservedBy(events).get(line)).toBe(0);
  });

  test("an open order cancelled gives back what it still holds; a delivery cancelled gives its release back", () => {
    const { service, ali, events } = setup();
    const order = finalOrder(service, ali, 5);
    const line = order.lines[0]?.id as string;
    const invoice = deliver(service, order.id, 2, "sales_invoice");
    const handed = events.at(-1);
    expect(
      handed?.type === "commercialdocument.finalized" &&
        handed.stock.map((each) => [each.effect, each.quantity, each.release])
    ).toEqual([["out", q(2), q(2)]]);
    expect(reservedBy(events).get(line)).toBe(q(3));
    service.cancel(invoice.id, { reason: "Hatalı", date: "2026-11-04" });
    expect(reservedBy(events).get(line)).toBe(q(5));
    service.cancel(order.id, { reason: "Vazgeçildi", date: "2026-11-04" });
    const cancelled = events.at(-1);
    expect(
      cancelled?.type === "commercialdocument.cancelled" &&
        cancelled.stock.map((each) => [each.effect, each.quantity])
    ).toEqual([["reserve", q(5)]]);
    expect(reservedBy(events).get(line)).toBe(0);
  });

  test("a delivery from a purchase order or an invoice line releases nothing", () => {
    const { service, ali, supplier, events } = setup();
    const purchase = service.finalize(
      service.createDraft({
        type: "purchase_order",
        date: "2026-11-02",
        accountId: supplier,
        lines: [product("boya", 3)],
      }).id,
      1
    );
    deliver(service, purchase.id, 3, "purchase_dispatch");
    const received = events.at(-1);
    expect(
      received?.type === "commercialdocument.finalized" &&
        received.stock.map((each) => [each.effect, each.release])
    ).toEqual([["in", 0]]);
    const sale = service.finalize(
      service.createDraft({
        type: "sales_invoice",
        date: "2026-11-02",
        accountId: ali,
        lines: [product("vida", 2)],
      }).id,
      1
    );
    deliver(service, sale.id, 1, "sales_return");
    const back = events.at(-1);
    expect(
      back?.type === "commercialdocument.finalized" &&
        back.stock.map((each) => [each.effect, each.release])
    ).toEqual([["in", 0]]);
  });
});

describe("a quote no longer current", () => {
  test("superseded by a revision or rejected, it is converted into nothing", () => {
    const { service, ali } = setup();
    const quote = service.finalize(
      service.createDraft({
        type: "quote",
        date: "2026-11-01",
        accountId: ali,
        lines: [product("vida", 10)],
      }).id,
      1
    );
    const early = service.convert([quote.id], "sales_order", {
      date: "2026-11-02",
    });
    const revision = service.revise(quote.id);
    const current = service.finalize(revision.id, revision.version);
    for (const type of ["sales_order", "sales_invoice", "proforma"])
      expect(() =>
        service.convert([quote.id], type, { date: "2026-11-02" })
      ).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ reason: "QUOTE_NOT_CURRENT" }),
          message: expect.stringContaining("Yeni sürümü var"),
        })
      );
    expect(() => service.finalize(early.id, early.version)).toThrow(
      refusal("QUOTE_NOT_CURRENT")
    );
    // The current revision converts; once rejected, it does not.
    const fromCurrent = service.convert([current.id], "sales_order", {
      date: "2026-11-02",
    });
    service.setOutcome(current.id, "rejected", "Pahalı");
    expect(() =>
      service.convert([current.id], "sales_order", { date: "2026-11-02" })
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "QUOTE_NOT_CURRENT" }),
        message: expect.stringContaining("Reddedildi"),
      })
    );
    expect(() => service.finalize(fromCurrent.id, fromCurrent.version)).toThrow(
      refusal("QUOTE_NOT_CURRENT")
    );
  });

  test("an accepted or converted quote still converts; one closed by hand does not", () => {
    const { service, ali } = setup();
    const quote = service.finalize(
      service.createDraft({
        type: "quote",
        date: "2026-11-01",
        accountId: ali,
        lines: [product("vida", 1)],
      }).id,
      1
    );
    service.setOutcome(quote.id, "accepted");
    const order = service.convert([quote.id], "sales_order", {
      date: "2026-11-02",
    });
    service.finalize(order.id, order.version);
    expect(service.get(quote.id)?.outcome).toBe("accepted");
    expect(
      service.convert([quote.id], "proforma", { date: "2026-11-02" }).type
    ).toBe("proforma");
    const other = service.finalize(
      service.createDraft({
        type: "quote",
        date: "2026-11-01",
        accountId: ali,
        lines: [product("vida", 1)],
      }).id,
      1
    );
    service.close(other.id);
    expect(() =>
      service.convert([other.id], "sales_order", { date: "2026-11-02" })
    ).toThrow(refusal("SOURCE_CLOSED"));
  });
});

describe("the integrator's number", () => {
  test("is searched and sorted on like a series' own", () => {
    const { service, ali } = setup();
    const series = service.series.create({
      prefix: "NIL",
      name: "e-Fatura",
      documentType: "sales_invoice",
      numbering: "integrator",
    });
    const make = (date: string) =>
      service.finalize(
        service.createDraft({
          type: "sales_invoice",
          date,
          seriesId: series.id,
          accountId: ali,
          lines: [product("vida", 1)],
        }).id,
        1
      );
    const first = make("2026-11-05");
    const second = make("2026-11-05");
    const third = make("2026-11-05");
    service.assignNumber(first.id, "NIL2026000000123");
    service.assignNumber(second.id, "NIL2026000000124");
    const ids = (query: Parameters<Service["list"]>[0]) =>
      service.list(query).rows.map((row) => row.id);
    expect(ids({ search: "NIL2026000000123" })).toEqual([first.id]);
    expect(ids({ search: "nil2026000000124" })).toEqual([second.id]);
    expect(ids({ search: "NIL2026" })).toEqual([second.id, first.id]);
    // The same day: the higher number first; one still without a number last.
    expect(ids({ types: ["sales_invoice"] })).toEqual([
      second.id,
      first.id,
      third.id,
    ]);
    // An e-İrsaliye series: the uninvoiced dispatches in their numbers' order.
    const dispatches = service.series.create({
      prefix: "NIR",
      name: "e-İrsaliye",
      documentType: "sales_dispatch",
      numbering: "integrator",
    });
    const dispatch = (number: string) => {
      const final = service.finalize(
        service.createDraft({
          type: "sales_dispatch",
          date: "2026-11-06",
          seriesId: dispatches.id,
          accountId: ali,
          lines: [product("vida", 1)],
        }).id,
        1
      );
      service.assignNumber(final.id, number);
      return final.id;
    };
    const later = dispatch("NIR2026000000009");
    const earlier = dispatch("NIR2026000000002");
    expect(
      service
        .uninvoicedDispatches({ asOf: "2026-11-12" })
        .map((each) => [each.documentId, each.number])
    ).toEqual([
      [earlier, "NIR2026000000002"],
      [later, "NIR2026000000009"],
    ]);
  });
});
