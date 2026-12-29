import { describe, expect, test } from "vitest";

import type { DraftInput } from "../../lib/index";
import { commercialDocumentPrintData } from "../../lib/index";
import { migrateCommercialDocumentSchema } from "../../lib/sqlite";
import { setup, refusal } from "../support/world";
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

// The service engine's quote (E5): options with their own lines, lines outside the price, the decision and its reason, the discussed option, the
// accepted option's lines on the order.

/** A PVC quote of two options: shared fitting, a glazing per option. */
const pvc = (account: string, extra: Partial<DraftInput> = {}): DraftInput => ({
  type: "quote",
  date: "2026-11-10",
  accountId: account,
  options: [
    { key: "A", name: "Isıcam" },
    { key: "B", name: "Konfor" },
  ],
  lines: [
    {
      description: "Montaj",
      quantity: q(1),
      unitPrice: p(1000),
      vatRate: pct(20),
    },
    {
      description: "Pencere 120x150 (Isıcam)",
      quantity: q(2),
      unitPrice: p(500),
      vatRate: pct(20),
      option: "A",
    },
    {
      description: "Pencere 120x150 (Konfor)",
      quantity: q(2),
      unitPrice: p(750),
      vatRate: pct(20),
      option: "B",
    },
  ],
  ...extra,
});

describe("a quote's options", () => {
  test("a draft's options with their totals, the selected one's on the quote", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(pvc(ali, { selectedOption: "A" }));
    expect(draft.selectedOption).toBe("A");
    expect(draft.totals.grandTotal).toBe(tl(2400));
    expect(draft.options).toEqual([
      {
        key: "A",
        name: "Isıcam",
        discussed: false,
        selected: true,
        totals: expect.objectContaining({ grandTotal: tl(2400) }),
      },
      {
        key: "B",
        name: "Konfor",
        discussed: false,
        selected: false,
        totals: expect.objectContaining({ grandTotal: tl(3000) }),
      },
    ]);
    expect(draft.lines.map((line) => [line.option, line.lineTotal])).toEqual([
      [null, tl(1200)],
      ["A", tl(1200)],
      ["B", tl(1800)],
    ]);
    const chosen = service.updateDraft(draft.id, draft.version, {
      selectedOption: "B",
    });
    expect(chosen.totals.grandTotal).toBe(tl(3000));
    expect(
      service.list({ types: ["quote"] }).rows[0]?.options[1]?.selected
    ).toBe(true);
    const calculated = service.calculate(pvc(ali, { selectedOption: "B" }));
    expect(calculated.options.map((each) => each.totals.grandTotal)).toEqual([
      tl(2400),
      tl(3000),
    ]);
  });

  test("the shapes of options are refused field by field", () => {
    const { service, ali } = setup();
    expect(
      fieldsOf(() =>
        service.createDraft(
          pvc(ali, {
            options: [
              { key: "A", name: "Bir" },
              { key: "A", name: " " },
              { key: "çok uzun anahtar".repeat(2), name: "Üç" },
              { key: 4 as never, name: "Dört" },
              { key: "E", name: "Beş" },
            ],
            selectedOption: "Z",
            lines: [{ description: "Pencere", quantity: q(1), option: "X" }],
          })
        )
      )
    ).toEqual([
      "options",
      "options.1.key",
      "options.1.name",
      "options.2.key",
      "options.3.key",
      "selectedOption",
      "lines.0.option",
    ]);
    expect(
      fieldsOf(() =>
        service.createDraft({
          ...pvc(ali),
          type: "sales_order",
          lines: [{ description: "Pencere", quantity: q(1) }],
        })
      )
    ).toEqual(["options"]);
  });

  test("discussed on a draft in its options, on a final quote in its ledger", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(pvc(ali));
    const marked = service.markDiscussed(draft.id, "B");
    expect(marked.options.map((each) => each.discussed)).toEqual([false, true]);
    expect(() => service.markDiscussed(draft.id, "Z")).toThrow(
      code("OPTION_UNKNOWN")
    );
    const quote = service.finalize(marked.id, marked.version);
    // B was discussed before it was final: nothing more is written.
    service.markDiscussed(quote.id, "B");
    expect(service.events(quote.id)).toEqual([]);
    const both = service.markDiscussed(quote.id, "A");
    service.markDiscussed(quote.id, "A");
    expect(both.options.map((each) => each.discussed)).toEqual([true, true]);
    expect(service.events(quote.id)).toMatchObject([
      { kind: "option_discussed", option: "A" },
    ]);
    // The final quote's options keep their totals.
    expect(both.options.map((each) => each.totals.grandTotal)).toEqual([
      tl(2400),
      tl(3000),
    ]);
    service.cancel(quote.id, { reason: "Yanlış", date: "2026-11-11" });
    expect(() => service.markDiscussed(quote.id, "A")).toThrow(
      code("ALREADY_CANCELLED")
    );
  });

  test("accepted with its option: the order is the shared lines and the option's", () => {
    const { service, ali, events } = setup();
    const draft = service.createDraft(pvc(ali));
    const quote = service.finalize(draft.id, draft.version);
    expect(() => service.setOutcome(quote.id, "accepted", null, "Z")).toThrow(
      code("OPTION_UNKNOWN")
    );
    const thinking = service.setOutcome(
      quote.id,
      "considering",
      "Eşiyle konuşacak"
    );
    expect(thinking).toMatchObject({
      status: "final",
      decision: "considering",
      decisionReason: "Eşiyle konuşacak",
      outcome: null,
    });
    const accepted = service.setOutcome(quote.id, "accepted", "Uygun", "B");
    expect(accepted).toMatchObject({
      status: "closed",
      outcome: "accepted",
      decision: "accepted",
      selectedOption: "B",
    });
    // The accepted option prices the quote now (`pricedOption`).
    expect(accepted).toMatchObject({ pricedOption: "B" });
    expect(accepted.totals.grandTotal).toBe(tl(3000));
    expect(events.at(-1)).toMatchObject({
      type: "commercialdocument.decided",
      outcome: "accepted",
      option: "B",
    });
    const order = service.convert([quote.id], "sales_order", {
      date: "2026-11-11",
    });
    expect(order).toMatchObject({ options: [], selectedOption: null });
    expect(order.lines.map((line) => [line.description, line.option])).toEqual([
      ["Montaj", null],
      ["Pencere 120x150 (Konfor)", null],
    ]);
    expect(order.totals.grandTotal).toBe(tl(3000));
  });

  test("accepted without naming an option: the selected one; none selected is refused", () => {
    const { service, ali } = setup();
    const first = service.createDraft(pvc(ali, { selectedOption: "B" }));
    const quote = service.finalize(first.id, first.version);
    expect(service.setOutcome(quote.id, "accepted").selectedOption).toBe("B");
    const second = service.createDraft(pvc(ali));
    const open = service.finalize(second.id, second.version);
    expect(() => service.setOutcome(open.id, "accepted")).toThrow(
      code("OPTION_REQUIRED")
    );
    // Converted while open: the selected option's lines, else none chosen.
    expect(() =>
      service.convert([open.id], "sales_order", { date: "2026-11-11" })
    ).toThrow(code("OPTION_REQUIRED"));
    const third = service.createDraft(pvc(ali, { selectedOption: "A" }));
    const selected = service.finalize(third.id, third.version);
    const order = service.convert([selected.id], "sales_order", {
      date: "2026-11-11",
    });
    expect(order.lines.map((line) => line.description)).toEqual([
      "Montaj",
      "Pencere 120x150 (Isıcam)",
    ]);
  });

  test("lost ends a quote with its reason; a rejection may name the option talked over", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(pvc(ali));
    const quote = service.finalize(draft.id, draft.version);
    expect(service.setOutcome(quote.id, "lost", "Fiyat")).toMatchObject({
      status: "closed",
      outcome: "lost",
      decision: "lost",
      decisionReason: "Fiyat",
    });
    const other = service.createDraft(pvc(ali));
    const second = service.finalize(other.id, other.version);
    service.setOutcome(second.id, "rejected", "Profil tercihi", "A");
    expect(service.events(second.id)).toMatchObject([
      { kind: "rejected", option: "A", reason: "Profil tercihi" },
    ]);
    // A rejected quote is no document its receiver rejected: it is closed by its outcome.
    expect(service.get(second.id)).toMatchObject({
      status: "closed",
      outcome: "rejected",
      rejectedAt: null,
    });
    expect(() => service.revise(second.id)).toThrow(code("REVISION_CLOSED"));
  });

  test("a decision clicked by mistake is taken back; its event stays", () => {
    const { service, ali, events } = setup();
    const quoteOf = (extra: Partial<DraftInput> = {}) => {
      const draft = service.createDraft(pvc(ali, extra));
      return service.finalize(draft.id, draft.version);
    };
    for (const decision of ["accepted", "rejected", "lost"] as const) {
      const { id } = quoteOf();
      service.setOutcome(id, decision, null, "A");
      expect(service.setOutcome(id, "considering")).toMatchObject({
        status: "final",
        outcome: null,
        decision: "considering",
        closedBy: null,
      });
      expect(service.events(id).map(({ kind }) => kind)).toEqual([
        decision,
        "considering",
      ]);
      // Decided as before and taken back again: a decision may come twice.
      service.setOutcome(id, decision, null, "A");
      service.setOutcome(id, "considering");
      expect(events.at(-1)).toMatchObject({
        type: "commercialdocument.decided",
        outcome: "considering",
      });
      // Open again: it is decided anew.
      expect(service.setOutcome(id, "accepted", null, "B").outcome).toBe(
        "accepted"
      );
    }

    // One past its day is an expired quote again, no longer an accepted one.
    const past = quoteOf({ validUntil: "2026-11-20" });
    const listed = () =>
      service
        .list({ types: ["quote"], outcome: ["expired"], asOf: "2026-12-01" })
        .rows.map(({ id }) => id);
    service.setOutcome(past.id, "rejected");
    expect(listed()).toEqual([]);
    service.setOutcome(past.id, "considering");
    expect(listed()).toEqual([past.id]);
  });

  test("schema step 10 opens a 2.29 file: its decision stays, is taken back and made again", () => {
    const { db, service, ali } = setup();
    // The file as 2.29 left it: the index of step 9, a quote accepted.
    db.exec(`DROP INDEX commercialdocument_event_once_idx;
      CREATE UNIQUE INDEX commercialdocument_event_once_idx ON commercialdocument_event (document_id, kind)
        WHERE kind IN ('cancelled', 'superseded', 'accepted', 'rejected', 'lost', 'export_excluded');
      UPDATE commercialdocument_schema SET version = 9;`);
    const draft = service.createDraft(pvc(ali));
    const { id } = service.finalize(draft.id, draft.version);
    const accepted = service.setOutcome(id, "accepted", "Uygun", "B");
    const events = service.events(id);
    // Nor had it the columns of step 11.
    db.exec(`ALTER TABLE commercialdocument_line DROP COLUMN carried_discount;
      ALTER TABLE commercialdocument_line DROP COLUMN carried_discount_rate;
      ALTER TABLE commercialdocument_line DROP COLUMN carried_discount_from;
      ALTER TABLE commercialdocument_document DROP COLUMN drops_carried_discount;
      ALTER TABLE commercialdocument_document DROP COLUMN agreed_discount_json;`);

    expect(migrateCommercialDocumentSchema(db)).toEqual({ from: 9, to: 11 });
    expect(service.get(id)).toEqual(accepted);
    expect(service.events(id)).toEqual(events);
    service.setOutcome(id, "considering");
    expect(service.setOutcome(id, "accepted", null, "A")).toMatchObject({
      outcome: "accepted",
      selectedOption: "A",
    });
    // What may come once still does.
    const once = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name = 'commercialdocument_event_once_idx'"
      )
      .get() as { sql: string };
    expect(once.sql).toContain(
      "('cancelled', 'superseded', 'export_excluded')"
    );
  });

  test("a decision with an order or an invoice made of it stands until that is cancelled", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(pvc(ali));
    const { id } = service.finalize(draft.id, draft.version);
    service.setOutcome(id, "accepted", null, "A");
    const made = service.convert([id], "sales_order", { date: "2026-11-11" });
    const order = service.finalize(made.id, made.version);
    expect(() => service.setOutcome(id, "considering")).toThrow(
      expect.objectContaining({
        message: `Bu tekliften ${String(order.number)} numaralı satış siparişi düzenlenmiş; önce onu iptal edin, sonra kararı geri alın.`,
        code: "BLOCKED",
        details: {
          reason: "OUTCOME_IN_USE",
          documentId: order.id,
          documentType: "sales_order",
          number: order.number,
        },
      })
    );
    service.cancel(order.id, { date: "2026-11-12" });
    expect(service.setOutcome(id, "considering").status).toBe("final");
    // A newer revision has taken the quote's place: nothing to decide on the old one.
    const revision = service.revise(id);
    service.finalize(revision.id, revision.version);
    expect(() => service.setOutcome(id, "considering")).toThrow(
      code("OUTCOME_NOT_ALLOWED")
    );
  });

  test("a revision keeps the options; the comparison matches lines within their option", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(pvc(ali));
    const quote = service.finalize(draft.id, draft.version);
    const revision = service.revise(quote.id);
    expect(revision.options.map((each) => each.key)).toEqual(["A", "B"]);
    const changed = service.updateDraft(revision.id, revision.version, {
      lines: revision.lines.map((line) =>
        line.option === "B" ? { ...line, unitPrice: p(700) } : line
      ),
    });
    const comparison = service.compareRevisions(quote.id, changed.id);
    expect(comparison.lines.map((each) => [each.key, each.change])).toEqual([
      ["B|text:pencere 120x150 (konfor)", "changed"],
    ]);
  });

  test("printed with its options side by side and lines outside the price", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(
      pvc(ali, {
        lines: [
          ...pvc(ali).lines,
          {
            description: "Söküm",
            quantity: q(1),
            unitPrice: p(200),
            inclusion: "excluded",
          },
        ],
      })
    );
    const data = commercialDocumentPrintData(draft, {
      company: { name: "Han Dijit" },
    });
    expect(
      data.options.map((each) => [each.key, each.totals.grandTotal])
    ).toEqual([
      ["A", tl(2400)],
      ["B", tl(3000)],
    ]);
    expect(data.lines.map((line) => [line.option, line.excluded])).toEqual([
      [null, false],
      ["Isıcam", false],
      ["Konfor", false],
      [null, true],
    ]);
    expect(data.internetSale).toBeNull();
  });
});
