import { describe, expect, test } from "vitest";

import type { LineInput } from "../../lib/index";
import { product, setup, refusal } from "../support/world";
import { p, pct, q } from "../support/units";

type Service = ReturnType<typeof setup>["service"];

const codes = (service: Service, id: string) =>
  service.validate(id).map((issue) => [issue.code, issue.line, issue.field]);

/** Finalizes a conversion of `sourceId`, its first line set to `quantity`. */
const carry = (
  service: Service,
  sourceId: string,
  type: string,
  quantity?: number
) => {
  const draft = service.convert([sourceId], type, { date: "2026-11-05" });
  if (quantity === undefined) return draft;
  const line = draft.lines[0] as (typeof draft.lines)[number];
  return service.updateDraft(draft.id, draft.version, {
    lines: [{ ...line, id: line.id, quantity: q(quantity) }],
  });
};

describe("the delivery date (stok B1)", () => {
  test("an order's and its lines', carried on, never before the document's day", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_order",
      date: "2026-11-02",
      deliveryDate: "2026-11-20",
      accountId: ali,
      lines: [
        product("vida", 5, { deliveryDate: "2026-11-10" }),
        product("boya", 1),
      ],
    });
    expect(draft.deliveryDate).toBe("2026-11-20");
    expect(draft.lines.map((line) => line.deliveryDate)).toEqual([
      "2026-11-10",
      null,
    ]);
    const early = service.updateDraft(draft.id, draft.version, {
      deliveryDate: "2026-11-01",
      lines: [
        product("vida", 5, { deliveryDate: "2026-10-30" }),
        product("boya", 1),
      ],
    });
    expect(codes(service, early.id)).toEqual([
      ["DELIVERY_BEFORE_DATE", null, "deliveryDate"],
      ["DELIVERY_BEFORE_DATE", 0, "deliveryDate"],
    ]);
    expect(() =>
      service.updateDraft(early.id, early.version, {
        deliveryDate: "20.11.2026",
        lines: [product("vida", 1, { deliveryDate: "yarın" })],
      })
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "INVALID_INPUT" }),
        fields: [
          expect.objectContaining({ field: "deliveryDate" }),
          expect.objectContaining({ field: "lines.0.deliveryDate" }),
        ],
      })
    );
    const order = service.finalize(
      draft.id,
      service.updateDraft(early.id, early.version, {
        deliveryDate: "2026-11-20",
        lines: [product("vida", 5, { deliveryDate: "2026-11-10" })],
      }).version
    );
    const dispatch = carry(service, order.id, "sales_dispatch");
    expect(dispatch.deliveryDate).toBe("2026-11-20");
    expect(dispatch.lines[0]?.deliveryDate).toBe("2026-11-10");
  });
});

describe("the lot and the serial numbers on a line (stok B3)", () => {
  test("written on the line, handed to the engine, carried on with what is left of them", () => {
    const { service, ali, events } = setup();
    const draft = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-02",
      accountId: ali,
      lines: [
        product("vida", 3, {
          lotCode: " L-2026-11 ",
          serialNumbers: ["S1", " S2", "S3"],
        }),
      ],
    });
    expect(draft.lines[0]).toMatchObject({
      lotCode: "L-2026-11",
      serialNumbers: ["S1", "S2", "S3"],
    });
    const dispatch = service.finalize(draft.id, draft.version);
    const handed = events.at(-1);
    expect(
      handed?.type === "commercialdocument.finalized" &&
        handed.stock.map((line) => [line.lotCode, line.serialNumbers])
    ).toEqual([["L-2026-11", ["S1", "S2", "S3"]]]);
    // The lot is searched like the description.
    expect(
      service.list({ search: "l-2026" }).rows.map((row) => row.id)
    ).toEqual([]);
    // Invoiced in two parts: the first carries none (two of three, the user picks)…
    const first = carry(service, dispatch.id, "sales_invoice", 2);
    expect(first.lines[0]).toMatchObject({ lotCode: "L-2026-11" });
    const picked = service.updateDraft(first.id, first.version, {
      lines: [
        {
          ...(first.lines[0] as LineInput),
          id: first.lines[0]?.id as string,
          serialNumbers: ["S1", "S3"],
        },
      ],
    });
    service.finalize(picked.id, picked.version);
    // …the second carries the one left, which is exactly its quantity.
    const second = carry(service, dispatch.id, "sales_invoice");
    expect(second.lines[0]).toMatchObject({
      quantity: q(1),
      serialNumbers: ["S2"],
    });
  });

  test("one serial number a unit, none twice, each a text", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-02",
      accountId: ali,
      lines: [
        product("vida", 2, { serialNumbers: ["A"] }),
        product("vida", 2, { serialNumbers: ["B", "B"] }),
        product("boya", 1, { serialNumbers: ["A"] }),
        product("boya", 1),
      ],
    });
    expect(codes(service, draft.id)).toEqual([
      ["SERIAL_COUNT_MISMATCH", 0, "serialNumbers"],
      ["SERIAL_DUPLICATE", 1, "serialNumbers"],
      ["SERIAL_DUPLICATE", 2, "serialNumbers"],
    ]);
    expect(() => service.finalize(draft.id, draft.version)).toThrow(
      refusal("DOCUMENT_INVALID")
    );
    expect(() =>
      service.updateDraft(draft.id, draft.version, {
        lines: [product("vida", 1, { serialNumbers: [" "] })],
      })
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "INVALID_INPUT" }),
        fields: [expect.objectContaining({ field: "lines.0.serialNumbers" })],
      })
    );
    expect(() =>
      service.updateDraft(draft.id, draft.version, {
        lines: [
          product("vida", 1, { serialNumbers: "S1" as unknown as string[] }),
        ],
      })
    ).toThrow(refusal("INVALID_INPUT"));
  });

  test("an order closed by hand releases its partly delivered rest without its serial numbers", () => {
    const { service, ali, events } = setup();
    const order = service.finalize(
      service.createDraft({
        type: "sales_order",
        date: "2026-11-02",
        accountId: ali,
        lines: [
          product("vida", 2, { serialNumbers: ["X1", "X2"] }),
          product("boya", 1, { serialNumbers: ["Y1"] }),
        ],
      }).id,
      1
    );
    const dispatch = carry(service, order.id, "sales_dispatch", 1);
    service.finalize(
      dispatch.id,
      service.updateDraft(dispatch.id, dispatch.version, {
        lines: [
          {
            ...(dispatch.lines[0] as LineInput),
            id: dispatch.lines[0]?.id as string,
            serialNumbers: ["X2"],
          },
        ],
      }).version
    );
    service.close(order.id);
    const closed = events.at(-1);
    expect(
      closed?.type === "commercialdocument.closed" &&
        closed.stock.map((line) => [line.quantity, line.serialNumbers])
    ).toEqual([
      [q(1), []],
      [q(1), ["Y1"]],
    ]);
  });
});

describe("a line's own origin (servis N6: one invoice of several records)", () => {
  test("each line names the record it bills; the list finds the invoice by any of them", () => {
    const { service, ali } = setup();
    const job = (id: string) => ({ type: "isemri.work_order", id });
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-05",
      accountId: ali,
      lines: [
        {
          description: "İş emri 1: montaj",
          quantity: q(1),
          unitPrice: p(500),
          vatRate: pct(20),
          origin: job("is-1"),
        },
        {
          description: "İş emri 2: bakım",
          quantity: q(1),
          unitPrice: p(300),
          vatRate: pct(20),
          origin: job("is-2"),
        },
      ],
    });
    expect(draft.lines.map((line) => line.origin)).toEqual([
      job("is-1"),
      job("is-2"),
    ]);
    const invoice = service.finalize(draft.id, draft.version);
    for (const id of ["is-1", "is-2"])
      expect(
        service.list({ origin: job(id) }).rows.map((row) => row.id)
      ).toEqual([invoice.id]);
    expect(service.list({ origin: job("is-3") }).total).toBe(0);
    // Its return carries each line's origin on.
    expect(
      carry(service, invoice.id, "sales_return").lines.map(
        (line) => line.origin
      )
    ).toEqual([job("is-1"), job("is-2")]);
    expect(() =>
      service.createDraft({
        type: "sales_invoice",
        date: "2026-11-05",
        lines: [
          {
            description: "x",
            quantity: q(1),
            origin: { type: "IsEmri", id: "1" },
          },
        ],
      })
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "INVALID_INPUT" }),
        fields: [expect.objectContaining({ field: "lines.0.origin" })],
      })
    );
  });
});
