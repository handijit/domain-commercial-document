import { describe, expect, test } from "vitest";

import type { CommercialDocument, LineInput } from "../../lib/index";
import { product, setup, refusal } from "../support/world";
import { p, pct, q, tl } from "../support/units";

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

// The bookkeeping engine's requests (§3.3, §7.3): internet sale fields, the print template,
// cost centre and project on a line, a draft held back (Tahsilat Bekleyenler) or given back to
// its preparer, a document its receiver rejected, one taken out of the accounting export, and the
// service engine's sending and follow-up.

describe("the new fields of a draft", () => {
  test("internet sale, template, cost centre and project are stored, read and carried on", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_order",
      date: "2026-11-12",
      accountId: ali,
      templateId: " earsiv-a4 ",
      internetSale: {
        webAddress: " https://magaza.example ",
        paymentMethod: "KREDIKARTI/BANKAKARTI",
        paymentDate: "2026-11-12",
        carrierName: "Kargo AŞ",
        carrierTaxNumber: "1234567890",
        shippedOn: "2026-11-13",
      },
      lines: [
        product("vida", 2, {
          costCenterId: "cc-1",
          projectId: " pr-1 ",
        }),
      ],
    });
    expect(draft).toMatchObject({
      templateId: "earsiv-a4",
      internetSale: {
        webAddress: "https://magaza.example",
        carrierTaxNumber: "1234567890",
        shippedOn: "2026-11-13",
      },
      holdReason: null,
      fixIssues: null,
      options: [],
      selectedOption: null,
      createdBy: "ayse",
      decision: null,
      sentAt: null,
      exportExcluded: false,
      rejectedAt: null,
    });
    expect(draft.lines[0]).toMatchObject({
      costCenterId: "cc-1",
      projectId: "pr-1",
      inclusion: "included",
      option: null,
    });
    const order = service.finalize(draft.id, draft.version);
    const invoice = service.convert([order.id], "sales_invoice", {
      date: "2026-11-13",
    });
    // The sale's fields go on to its invoice; its printed look does not.
    expect(invoice.templateId).toBeNull();
    expect(invoice.internetSale?.paymentMethod).toBe("KREDIKARTI/BANKAKARTI");
    expect(invoice.lines[0]).toMatchObject({
      costCenterId: "cc-1",
      projectId: "pr-1",
    });
    const bare = service.updateDraft(invoice.id, invoice.version, {
      internetSale: {
        webAddress: "https://magaza.example",
        paymentMethod: "EFT/HAVALE",
        paymentDate: "2026-11-12",
        carrierTaxNumber: "10000000146",
      },
    });
    expect(bare.internetSale).toEqual({
      webAddress: "https://magaza.example",
      paymentMethod: "EFT/HAVALE",
      paymentDate: "2026-11-12",
      carrierName: null,
      carrierTaxNumber: "10000000146",
      shippedOn: null,
    });
  });

  test("the shapes are refused field by field", () => {
    const { service, ali } = setup();
    const base = {
      type: "sales_invoice",
      date: "2026-11-12",
      accountId: ali,
    };
    expect(
      fieldsOf(() =>
        service.createDraft({
          ...base,
          templateId: "t".repeat(65),
          internetSale: {
            webAddress: " ",
            paymentMethod: "x".repeat(41),
            paymentDate: "2026-02-31",
            carrierName: "c".repeat(201),
            carrierTaxNumber: "1234567891",
            shippedOn: "13.11.2026",
          },
          options: [{ key: "A", name: "Tek" }],
          lines: [
            product("vida", 1, {
              inclusion: "excluded",
              costCenterId: "c".repeat(65),
            }),
            product("vida", 1, {
              inclusion: "maybe" as never,
              projectId: "p".repeat(65),
            }),
          ],
        })
      )
    ).toEqual([
      "internetSale.webAddress",
      "internetSale.paymentMethod",
      "internetSale.paymentDate",
      "internetSale.carrierName",
      "internetSale.carrierTaxNumber",
      "internetSale.shippedOn",
      "templateId",
      "options",
      "lines.0.inclusion",
      "lines.0.costCenterId",
      "lines.1.inclusion",
      "lines.1.projectId",
    ]);
  });
});

describe("a draft held back (Tahsilat Bekleyenler)", () => {
  test("held, listed, refused by finalize, released, each in the ledger", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-12",
      accountId: ali,
      lines: [product("montaj", 1)],
    });
    const held = service.setHold(draft.id, "payment_pending");
    expect(held.holdReason).toBe("payment_pending");
    // Holding it again for the same reason changes nothing.
    expect(service.setHold(draft.id, "payment_pending").version).toBe(
      held.version
    );
    expect(
      service.list({ holdReason: "payment_pending" }).rows.map((r) => r.id)
    ).toEqual([draft.id]);
    expect(() => service.finalize(held.id, held.version)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "DOCUMENT_HELD" }),
        message:
          "Taslak bekletiliyor (Tahsilat bekleniyor); kesinleştirmek için önce bekletmeyi kaldırın.",
      })
    );
    expect(() => service.setHold(draft.id, "unknown" as never)).toThrow(
      expect.objectContaining({
        fields: [
          { field: "holdReason", message: "Bekletme nedeni tanınmıyor." },
        ],
      })
    );
    const released = service.setHold(draft.id, null);
    expect(released.holdReason).toBeNull();
    expect(service.list({ holdReason: "payment_pending" }).total).toBe(0);
    expect(
      service.events(draft.id).map((each) => [each.kind, each.value])
    ).toEqual([
      ["held", "payment_pending"],
      ["released", null],
    ]);
    const final = service.finalize(released.id, released.version);
    expect(() => service.setHold(final.id, "payment_pending")).toThrow(
      code("NOT_DRAFT")
    );
  });
});

describe("a draft given back to its preparer", () => {
  test("needs fixing until it is saved again; an approved one goes back to a draft", () => {
    const { service, ali } = setup({
      requiresApproval: (document) => document.totals.grandTotal > tl(1000),
    });
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-12",
      accountId: ali,
      lines: [product("montaj", 1)],
    });
    const other = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-12",
      accountId: ali,
      lines: [product("montaj", 4)],
    });
    const waiting = service.requestApproval(other.id, other.version);
    const approved = service.approve(waiting.id, waiting.version);
    expect(approved.status).toBe("approved");
    const [first, second] = service.returnToPreparer(
      [draft.id, other.id, draft.id],
      [
        {
          field: "party.taxNumber",
          message: " VKN denetim basamağı tutmuyor. ",
        },
        {
          code: "UNIT_UNKNOWN",
          line: 0,
          field: "unitCode",
          message: "Birim kodu yok.",
        },
      ]
    ) as [CommercialDocument, CommercialDocument];
    expect(first).toMatchObject({
      status: "needs_fix",
      storedStatus: "draft",
      createdBy: "ayse",
      fixIssues: [
        {
          code: null,
          line: null,
          field: "party.taxNumber",
          message: "VKN denetim basamağı tutmuyor.",
        },
        {
          code: "UNIT_UNKNOWN",
          line: 0,
          field: "unitCode",
          message: "Birim kodu yok.",
        },
      ],
    });
    expect(second.status).toBe("needs_fix");
    expect(service.list({ status: ["needs_fix"] }).total).toBe(2);
    expect(service.list({ status: ["draft"] }).total).toBe(0);
    expect(service.events(draft.id)).toMatchObject([
      {
        kind: "returned_to_preparer",
        reason: "VKN denetim basamağı tutmuyor.",
        createdBy: "ayse",
        lineId: null,
        quantity: null,
        option: null,
        key: null,
        number: null,
        date: null,
      },
    ]);
    expect(() => service.finalize(first.id, first.version)).toThrow(
      code("NEEDS_FIX")
    );
    const saved = service.updateDraft(first.id, first.version, {
      note: "Düzeltildi",
    });
    expect(saved).toMatchObject({ status: "draft", fixIssues: null });
    const final = service.finalize(saved.id, saved.version);
    expect(() =>
      service.returnToPreparer([final.id], [{ field: "x", message: "y" }])
    ).toThrow(code("NOT_DRAFT"));
  });

  test("what is to be fixed is named, field and sentence", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-12",
      accountId: ali,
      lines: [product("montaj", 1)],
    });
    expect(fieldsOf(() => service.returnToPreparer([draft.id], []))).toEqual([
      "issues",
    ]);
    expect(
      fieldsOf(() =>
        service.returnToPreparer([draft.id], [{ field: " ", message: "m" }])
      )
    ).toEqual(["issues.0.field"]);
    expect(
      fieldsOf(() =>
        service.returnToPreparer(
          [draft.id],
          [{ field: "f", message: "m".repeat(501) }]
        )
      )
    ).toEqual(["issues.0.message"]);
    expect(
      fieldsOf(() => service.returnToPreparer([draft.id], [{ field: "f" }]))
    ).toEqual(["issues.0.message"]);
  });
});

describe("a document its receiver rejected (e-document commercial rejection)", () => {
  test("rejected, its posting and stock reversed, its dispatch open to invoice again", () => {
    const { service, ali, events, balanceOf } = setup();
    const dispatchDraft = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 10)],
    });
    const dispatch = service.finalize(dispatchDraft.id, dispatchDraft.version);
    const invoiceDraft = service.convert([dispatch.id], "sales_invoice", {
      date: "2026-11-11",
    });
    const invoice = service.finalize(invoiceDraft.id, invoiceDraft.version);
    expect(balanceOf(ali)).toBe(invoice.totals.payable);
    expect(service.get(dispatch.id)?.status).toBe("closed");
    expect(() =>
      service.reject(invoice.id, { reason: " ", date: "2026-11-12" })
    ).toThrow(code("REASON_REQUIRED"));
    const rejected = service.reject(invoice.id, {
      reason: "Fiyat hatalı",
      date: "2026-11-12",
    });
    expect(rejected).toMatchObject({
      status: "rejected",
      rejectReason: "Fiyat hatalı",
      openAmount: null,
      cancelledAt: null,
    });
    expect(rejected.rejectedAt).not.toBeNull();
    expect(balanceOf(ali)).toBe(0);
    expect(events.at(-1)).toMatchObject({
      type: "commercialdocument.rejected",
      reason: "Fiyat hatalı",
      // The invoice moved no stock of its own: its dispatch did.
      stock: [],
    });
    expect(service.get(dispatch.id)?.status).toBe("final");
    expect(service.uninvoicedDispatches({ asOf: "2026-11-12" })).toHaveLength(
      1
    );
    expect(service.list({ status: ["rejected"] }).total).toBe(1);
    // Taken back once: it is neither cancelled nor rejected again, nor a source.
    expect(() =>
      service.cancel(invoice.id, { reason: "x", date: "2026-11-12" })
    ).toThrow(code("ALREADY_REJECTED"));
    expect(() =>
      service.createDraft({
        type: "sales_return",
        date: "2026-11-12",
        accountId: ali,
        lines: [{ ...product("vida", 1), sourceLineId: invoice.lines[0]?.id }],
      })
    ).toThrow(code("SOURCE_NOT_FINAL"));
    // The rejected invoice does not stand in the way of its dispatch's cancellation.
    expect(
      service.cancel(dispatch.id, { reason: "Sevk iptal", date: "2026-11-12" })
        .status
    ).toBe("cancelled");
  });

  test("an invoice made of goods hands back its stock; only invoices and returns are rejected", () => {
    const { service, ali, events } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 2)],
    });
    const invoice = service.finalize(draft.id, draft.version);
    const back = service.convert([invoice.id], "sales_return", {
      date: "2026-11-11",
    });
    service.reject(invoice.id, { reason: "Ret", date: "2026-11-12" });
    expect(events.at(-1)).toMatchObject({
      type: "commercialdocument.rejected",
      stock: [{ effect: "out", quantity: q(2) }],
    });
    // A return drafted before the rejection is refused when it is to be final.
    expect(() => service.finalize(back.id, back.version)).toThrow(
      code("SOURCE_NOT_FINAL")
    );
    const orderDraft = service.createDraft({
      type: "sales_order",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 1)],
    });
    const order = service.finalize(orderDraft.id, orderDraft.version);
    expect(() =>
      service.reject(order.id, { reason: "Ret", date: "2026-11-12" })
    ).toThrow(code("REJECT_NOT_ALLOWED"));
  });
});

describe("what follows a final document", () => {
  test("taken out of the accounting export, a cancelled one too, once", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("montaj", 1)],
    });
    expect(() => service.excludeFromExport(draft.id)).toThrow(
      code("NOT_FINAL")
    );
    const invoice = service.finalize(draft.id, draft.version);
    service.cancel(invoice.id, {
      reason: "e-Arşiv iptali",
      date: "2026-11-11",
    });
    expect(
      service.excludeFromExport(invoice.id, "e-Arşiv iptali").exportExcluded
    ).toBe(true);
    service.excludeFromExport(invoice.id);
    expect(
      service
        .events(invoice.id)
        .filter((each) => each.kind === "export_excluded")
    ).toMatchObject([{ reason: "e-Arşiv iptali" }]);
  });

  test("sent and followed up once per key", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("montaj", 1)],
    });
    expect(() => service.recordSent(draft.id, { channel: "email" })).toThrow(
      code("NOT_FINAL")
    );
    const quote = service.finalize(draft.id, draft.version);
    const sent = service.recordSent(quote.id, { channel: " email " });
    expect(sent.sentAt).not.toBeNull();
    service.recordSent(quote.id, { channel: "whatsapp", date: "2026-11-11" });
    expect(
      service.events(quote.id).map((each) => [each.kind, each.value, each.date])
    ).toEqual([
      ["sent", "email", null],
      ["sent", "whatsapp", "2026-11-11"],
    ]);
    expect(
      fieldsOf(() => service.recordSent(quote.id, { channel: "" }))
    ).toEqual(["channel"]);
    expect(
      fieldsOf(() =>
        service.recordSent(quote.id, { channel: "email", date: "11.11.2026" })
      )
    ).toEqual(["date"]);
    expect(service.recordFollowUp(quote.id, "unanswered:5")).toBe(true);
    expect(service.recordFollowUp(quote.id, "unanswered:5", "again")).toBe(
      false
    );
    expect(service.recordFollowUp(quote.id, "unanswered:10", "Arandı")).toBe(
      true
    );
    expect(
      service
        .events(quote.id)
        .filter((each) => each.kind === "follow_up")
        .map((each) => [each.key, each.reason])
    ).toEqual([
      ["unanswered:5", null],
      ["unanswered:10", "Arandı"],
    ]);
    expect(
      fieldsOf(() => service.recordFollowUp(quote.id, "k".repeat(81)))
    ).toEqual(["key"]);
  });
});

describe("a line outside an offer's price", () => {
  test("listed on a quote with no amount, not carried to its order", () => {
    const { service, ali } = setup();
    const lines: LineInput[] = [
      product("vida", 4),
      {
        description: "Tadilat (müşteri yapacak)",
        quantity: q(1),
        unitPrice: p(300),
        vatRate: pct(20),
        inclusion: "excluded",
      },
    ];
    const draft = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      accountId: ali,
      lines,
    });
    expect(draft.totals.lineTotal).toBe(tl(502));
    expect(draft.lines[1]).toMatchObject({
      inclusion: "excluded",
      lineTotal: 0,
    });
    const quote = service.finalize(draft.id, draft.version);
    expect(quote.totals.grandTotal).toBe(draft.totals.grandTotal);
    const order = service.convert([quote.id], "sales_order", {
      date: "2026-11-11",
    });
    expect(order.lines.map((each) => each.description)).toEqual(["Vida 4x40"]);
  });
});
