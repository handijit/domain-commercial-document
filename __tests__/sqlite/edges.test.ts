import { describe, expect, test } from "vitest";

import {
  COMMERCIAL_DOCUMENT_TEXTS,
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  defineDocumentType,
  validateDocument,
  BUILT_IN_DOCUMENT_TYPES,
} from "../../lib/index";
import type { DraftInput } from "../../lib/index";
import { migrateCommercialDocumentSchema } from "../../lib/sqlite";
import { MISSING, product, refusal, setup } from "../support/world";
import { p, pct, q } from "../support/units";

const quoteType =
  BUILT_IN_DOCUMENT_TYPES.find((each) => each.id === "quote") ?? null;

const order = (
  accountId: string,
  extra: Partial<DraftInput> = {}
): DraftInput => ({
  type: "sales_order",
  date: "2026-11-10",
  accountId,
  lines: [product("vida", 3)],
  ...extra,
});

describe("pure edges", () => {
  test("a line without a description; a quote's withholding issue does not stop it", () => {
    expect(
      validateDocument(
        {
          date: "2026-11-10",
          lines: [
            {
              quantity: q(1),
              unitPrice: p(1),
              vatRate: pct(20),
              withholding: { code: "999", numerator: 1, denominator: 10 },
            },
          ],
        },
        quoteType
      ).map((issue) => issue.code)
    ).toEqual(["LINE_DESCRIPTION_REQUIRED"]);
  });

  test("templates named from bare texts; a line's unknown option printed as its key", () => {
    const bare = { ...COMMERCIAL_DOCUMENT_TEXTS, types: {} };
    expect(commercialDocumentTemplates(bare).invoice.name).toBe(
      "sales_invoice"
    );
    const { service } = setup();
    const draft = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      options: [{ key: "a", name: "A" }],
      lines: [{ description: "x", quantity: q(1), option: "a" }],
    });
    expect(
      commercialDocumentPrintData(
        { ...draft, options: [] },
        { company: { name: "F" } }
      ).lines[0]?.option
    ).toBe("a");
  });
});

describe("a type no longer registered", () => {
  test("its documents still read, as receipts", () => {
    const world = setup();
    const extra = world.make({
      types: [
        defineDocumentType({
          id: "eski",
          label: "Eski",
          role: "order",
          convertsTo: ["sales_invoice"],
        }),
      ],
    });
    extra.series.create({
      prefix: "ESK",
      name: "Eski",
      documentType: "eski",
      isDefault: true,
    });
    const draft = extra.createDraft({
      type: "eski",
      date: "2026-11-10",
      lines: [product("vida", 1)],
    });
    const final = extra.finalize(draft.id, draft.version);
    const plain = world.make();
    expect(plain.get(final.id)?.role).toBe("receipt");
    const invoice = extra.convert([final.id], "sales_invoice", {
      date: "2026-11-11",
    });
    expect(
      plain.updateDraft(invoice.id, invoice.version, { accountId: world.ali })
        .lines
    ).toHaveLength(1);
    expect(plain.remaining(final.id, "sales_invoice")[0]?.remaining).toBeNull();
  });

  test("a manually closed source of an integrator series is named by its type's label", () => {
    const world = setup();
    const extra = world.make({
      types: [
        defineDocumentType({
          id: "paket_siparis",
          label: "Paket siparişi",
          role: "order",
          convertsTo: ["sales_invoice"],
        }),
      ],
    });
    const series = extra.series.create({
      prefix: "PSP",
      name: "P",
      documentType: "paket_siparis",
      numbering: "integrator",
    });
    const draft = extra.createDraft({
      type: "paket_siparis",
      date: "2026-11-10",
      seriesId: series.id,
      lines: [product("vida", 1)],
    });
    const final = extra.finalize(draft.id, draft.version);
    extra.close(final.id);
    expect(() =>
      extra.convert([final.id], "sales_invoice", { date: "2026-11-11" })
    ).toThrow(
      expect.objectContaining({
        message: expect.stringContaining("Paket siparişi"),
      })
    );
  });
});

describe("the chain's edges", () => {
  test("conversion refusals: nothing given, a wrong target, mixed accounts, nothing left", () => {
    const { service, ali, supplier } = setup();
    expect(() =>
      service.convert([], "sales_invoice", { date: "2026-11-11" })
    ).toThrow(refusal("NOTHING_REMAINING"));
    const a = service.createDraft(order(ali));
    const fa = service.finalize(a.id, a.version);
    expect(() =>
      service.convert([fa.id], "quote", { date: "2026-11-11" })
    ).toThrow(refusal("CONVERSION_NOT_ALLOWED"));
    const b = service.createDraft(order(supplier));
    const fb = service.finalize(b.id, b.version);
    expect(() =>
      service.convert([fa.id, fb.id], "sales_invoice", { date: "2026-11-11" })
    ).toThrow(refusal("SOURCE_MIXED"));
    const dispatch = service.convert([fa.id], "sales_dispatch", {
      date: "2026-11-11",
      seriesId: null,
      dueDate: "2026-12-01",
      note: "Not",
    });
    service.finalize(dispatch.id, dispatch.version);
    expect(() =>
      service.convert([fa.id], "sales_dispatch", { date: "2026-11-11" })
    ).toThrow(refusal("NOTHING_REMAINING"));
    expect(() =>
      service.cancel(fa.id, { reason: "x", date: "2026-11-12" })
    ).toThrow(refusal("HAS_SUCCESSORS"));
  });

  test("a draft's source line checked again at finalize: its type, what is left of it", () => {
    const { service, ali } = setup();
    const invoiceDraft = service.createDraft({
      ...order(ali),
      type: "sales_invoice",
    });
    const invoice = service.finalize(invoiceDraft.id, invoiceDraft.version);
    const source = invoice.lines[0]?.id as string;
    const quote = service.createDraft({
      type: "quote",
      date: "2026-11-11",
      lines: [product("vida", 1, { sourceLineId: source })],
    });
    expect(() => service.finalize(quote.id, quote.version)).toThrow(
      refusal("CONVERSION_NOT_ALLOWED")
    );
    const back = service.createDraft({
      type: "sales_return",
      date: "2026-11-11",
      accountId: ali,
      lines: [product("vida", 4, { sourceLineId: source })],
    });
    expect(() => service.finalize(back.id, back.version)).toThrow(
      refusal("QUANTITY_EXCEEDS_REMAINING")
    );
    expect(() =>
      service.createDraft({
        type: "sales_return",
        date: "2026-11-11",
        accountId: ali,
        currency: "USD",
        rate: 35_000_000 as never,
        lines: [product("vida", 1, { sourceLineId: source })],
      })
    ).toThrow(refusal("SOURCE_MIXED"));
    expect(() =>
      service.createDraft({
        type: "sales_return",
        date: "2026-11-11",
        accountId: ali,
        pricesIncludeVat: true,
        lines: [product("vida", 1, { sourceLineId: source })],
      })
    ).toThrow(refusal("SOURCE_MIXED"));
  });

  test("serial numbers not carried when what is left of them is not the quantity", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(
      order(ali, {
        lines: [product("vida", 3, { serialNumbers: ["A", "B", "C"] })],
      })
    );
    const final = service.finalize(draft.id, draft.version);
    const part = service.convert([final.id], "sales_dispatch", {
      date: "2026-11-11",
    });
    const one = service.updateDraft(part.id, part.version, {
      lines: [{ ...part.lines[0], quantity: q(1), serialNumbers: [] } as never],
    });
    service.finalize(one.id, one.version);
    expect(
      service.convert([final.id], "sales_dispatch", { date: "2026-11-12" })
        .lines[0]?.serialNumbers
    ).toEqual([]);
  });

  test("a revision once; uninvoiced dispatches by direction and account; progress rebuilt", () => {
    const { service, ali, supplier, db } = setup();
    const quote = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      lines: [product("vida", 1)],
    });
    const final = service.finalize(quote.id, quote.version);
    service.revise(final.id);
    expect(() => service.revise(final.id)).toThrow(refusal("REVISION_EXISTS"));
    expect(() => service.compareRevisions(MISSING, final.id)).toThrow(
      refusal("NOT_FOUND")
    );
    const dispatch = service.createDraft({
      ...order(ali, { lines: [product("vida", 2), product("boya", 1)] }),
      type: "sales_dispatch",
    });
    const sent = service.finalize(dispatch.id, dispatch.version);
    const invoice = service.convert([sent.id], "sales_invoice", {
      date: "2026-11-11",
    });
    service.finalize(
      invoice.id,
      service.updateDraft(invoice.id, invoice.version, {
        lines: [invoice.lines[0] as never],
      }).version
    );
    const purchase = service.createDraft({
      ...order(supplier),
      type: "purchase_dispatch",
    });
    service.finalize(purchase.id, purchase.version);
    const open = service.uninvoicedDispatches({
      asOf: "2026-11-20",
      direction: "sales",
      accountId: ali,
    });
    expect(
      open.map((each) => [
        each.daysOpen,
        each.lines.map((line) => line.description),
      ])
    ).toEqual([[10, ["Boya"]]]);
    expect(
      service.uninvoicedDispatches({ asOf: "2026-11-20", accountId: MISSING })
    ).toEqual([]);
    expect(service.rebuildProgress().fixed).toBe(0);
    db.prepare(
      "UPDATE commercialdocument_line_progress SET invoiced_quantity = 1"
    ).run();
    db.prepare(
      "INSERT INTO commercialdocument_line_progress (line_id, delivered_quantity) VALUES (?, 5)"
    ).run(final.lines[0]?.id as string);
    expect(service.rebuildProgress()).toEqual({ checked: 1, fixed: 2 });
    db.prepare("DELETE FROM commercialdocument_line_progress").run();
    // A zero row of a line nothing comes from is no difference.
    db.prepare(
      "INSERT INTO commercialdocument_line_progress (line_id) VALUES (?)"
    ).run(final.lines[0]?.id as string);
    expect(service.rebuildProgress()).toEqual({ checked: 1, fixed: 1 });
  });

  test("a return drafted from an order line counts only the parts that return", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(
      order(ali, {
        lines: [product("vida", 2, { discountAmount: 100 as never })],
      })
    );
    const o = service.finalize(draft.id, draft.version);
    const invoice = service.convert([o.id], "sales_invoice", {
      date: "2026-11-11",
    });
    service.finalize(invoice.id, invoice.version);
    const back = service.createDraft({
      type: "sales_return",
      date: "2026-11-12",
      accountId: ali,
      lines: [product("vida", 1, { sourceLineId: o.lines[0]?.id as string })],
    });
    expect(back.lines[0]?.discountAmount).toBe(50);
  });

  test("a quote converted to a proforma is not converted; an order closed with a line delivered", () => {
    const { service, ali } = setup();
    const quote = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("vida", 1)],
    });
    const final = service.finalize(quote.id, quote.version);
    const proforma = service.convert([final.id], "proforma", {
      date: "2026-11-11",
    });
    service.finalize(proforma.id, proforma.version);
    expect(service.get(final.id)?.outcome).toBeNull();
    const draft = service.createDraft(
      order(ali, { lines: [product("vida", 1), product("boya", 2)] })
    );
    const o = service.finalize(draft.id, draft.version);
    const d = service.convert([o.id], "sales_dispatch", { date: "2026-11-11" });
    service.finalize(
      d.id,
      service.updateDraft(d.id, d.version, { lines: [d.lines[0] as never] })
        .version
    );
    const { events } = { events: [] as unknown[] };
    void events;
    expect(service.close(o.id).status).toBe("closed");
  });
});

describe("the service's options and ports", () => {
  test("a ledger given as a function; no item sources; no partyOf", () => {
    const world = setup();
    const service = world.make({
      ledger: () => world.party.ledger,
      items: undefined,
      partyOf: undefined,
    });
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [{ description: "x", quantity: q(1) }],
    });
    expect(draft.party).toBeNull();
    expect(() => service.updateDraft(MISSING, 1, {})).toThrow(
      refusal("NOT_FOUND")
    );
  });

  test("the ledger gone at finalize and cancel; an account the ledger lost; a movement it lost", () => {
    const world = setup();
    const draft = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [product("vida", 1)],
    });
    const bare = world.make({ ledger: undefined });
    expect(() => bare.finalize(draft.id, draft.version)).toThrow(
      refusal("LEDGER_MISSING")
    );
    const lost = world.make({
      ledger: { ...world.party.ledger, account: () => null },
    });
    expect(() => lost.finalize(draft.id, draft.version)).toThrow(
      refusal("ACCOUNT_NOT_FOUND")
    );
    const final = world.service.finalize(draft.id, draft.version);
    const forgetful = world.make({
      ledger: { ...world.party.ledger, get: () => null },
    });
    expect(forgetful.get(final.id)?.openAmount).toBeNull();
    expect(
      forgetful.cancel(final.id, { reason: "x", date: "2026-11-11" }).status
    ).toBe("cancelled");
    const second = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [product("vida", 1)],
    });
    const posted = world.service.finalize(second.id, second.version);
    expect(() =>
      bare.cancel(posted.id, { reason: undefined as never, date: "2026-11-11" })
    ).toThrow(refusal("CANCEL_REASON_REQUIRED"));
    expect(() =>
      bare.cancel(posted.id, { reason: "x", date: "2026-11-11" })
    ).toThrow(refusal("LEDGER_MISSING"));
  });

  test("an unposted type: final without a movement, cancelled without a reversal", () => {
    const world = setup();
    const service = world.make({ unpostedTypes: ["sales_invoice"] });
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [product("vida", 1)],
    });
    const final = service.finalize(draft.id, draft.version);
    expect(final.movementId).toBeNull();
    expect(final.openAmount).toBeNull();
    expect(
      world.party.ledger.findBySource("commercialdocument.document", final.id)
    ).toBeNull();
    expect(
      service.cancel(final.id, { reason: "x", date: "2026-11-11" }).status
    ).toBe("cancelled");
  });

  test("a sector type without words: posted and refused under its label", () => {
    const world = setup();
    const service = world.make({
      types: [
        defineDocumentType({
          id: "hakedis",
          label: "Hakediş",
          role: "invoice",
          account: "debit",
        }),
        defineDocumentType({
          id: "tahsilat_fisi",
          label: "Tahsilat fişi",
          role: "receipt",
          numberedBy: "owner",
        }),
      ],
    });
    expect(() =>
      service.series.create({
        prefix: "TFS",
        name: "x",
        documentType: "tahsilat_fisi",
      })
    ).toThrow(
      expect.objectContaining({
        message: expect.stringContaining("Tahsilat fişi"),
      })
    );
    service.series.create({
      prefix: "HAK",
      name: "x",
      documentType: "hakedis",
      isDefault: true,
      isActive: false,
    });
    const series = service.series.list({ documentType: "hakedis" })[0] as {
      id: string;
      version: number;
    };
    const active = service.series.update(series.id, series.version, {
      isActive: true,
      isDefault: true,
      channel: "web",
      scopeId: "b1",
      eDocumentType: "efatura",
      documentType: "hakedis",
    });
    expect(active.eDocumentType).toBe("efatura");
    const draft = service.createDraft({
      type: "hakedis",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [product("montaj", 1)],
    });
    const final = service.finalize(draft.id, draft.version);
    expect(world.party.ledger.get(final.movementId as never)?.description).toBe(
      "Hakediş"
    );
  });
});

describe("a draft's other fields", () => {
  test("stored and read back: VAT-inclusive prices, a shipment without its moment, a series, a bare withholding", () => {
    const { service, ali } = setup();
    const series = service.series.list({
      documentType: "sales_invoice",
    })[0] as { id: string };
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: ali,
      pricesIncludeVat: true,
      shipment: { plate: "35 B 1000" },
      internetSale: {
        webAddress: "w",
        paymentMethod: "k",
        paymentDate: "2026-11-10",
      },
      lines: [
        product("vida", 1, {
          withholding: { code: "616" },
          warehouse: { type: "stock.warehouse", id: "d1" },
        }),
      ],
    });
    expect(draft).toMatchObject({
      pricesIncludeVat: true,
      shipment: { plate: "35 B 1000", shippedAt: null },
      internetSale: { carrierTaxNumber: null },
    });
    expect(draft.lines[0]?.withholding).toEqual({ code: "616" });
    expect(
      service.updateDraft(draft.id, draft.version, { seriesId: series.id })
        .seriesId
    ).toBe(series.id);
    const foreign = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      currency: "USD",
      lines: [{ description: "x", quantity: q(1) }],
    });
    expect(foreign.baseTotals).toBeNull();
  });

  test("an ÖTV rate above 100 % is stored (domain-tax allows it)", () => {
    const { service, ali } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: ali,
      lines: [
        product("vida", 1, {
          otv: { kind: "percent", rate: pct(220), code: "0071" },
        }),
      ],
    });
    expect(draft.lines[0]?.otv).toEqual({
      kind: "percent",
      rate: pct(220),
      code: "0071",
    });
    expect(
      service
        .finalize(draft.id, draft.version)
        .taxes.some((tax) => tax.type === "otv" && tax.rate === pct(220))
    ).toBe(true);
  });

  test("too many discounts, a bad warehouse", () => {
    const { service } = setup();
    expect(() =>
      service.createDraft({
        type: "quote",
        date: "2026-11-10",
        lines: [
          {
            description: "x",
            quantity: q(1),
            discountRates: [pct(1), pct(1), pct(1), pct(1)],
            item: { type: "Bad", id: "1" },
            warehouse: { type: "x", id: "" },
          },
        ],
      })
    ).toThrow(
      expect.objectContaining({
        fields: [
          expect.objectContaining({ field: "lines.0.discountRates" }),
          expect.objectContaining({ field: "lines.0.item" }),
          expect.objectContaining({ field: "lines.0.warehouse" }),
        ],
      })
    );
  });

  test("migrated inside the host's transaction", () => {
    const { db, data } = setup();
    expect(
      migrateCommercialDocumentSchema(db, { transaction: data.transaction })
    ).toEqual({ from: 1, to: 1 });
  });
});
