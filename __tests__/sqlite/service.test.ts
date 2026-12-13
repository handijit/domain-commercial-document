import { describe, expect, test } from "vitest";

import { readNode } from "@handijitcom/data/sqlite";

import { defineDocumentType } from "../../lib/index";
import type { DraftInput } from "../../lib/index";
import {
  COMMERCIAL_DOCUMENT_MODULE,
  COMMERCIAL_DOCUMENT_SCHEMA_VERSION,
  COMMERCIAL_DOCUMENT_TABLES,
  commercialDocumentSchemaVersion,
  migrateCommercialDocumentSchema,
} from "../../lib/sqlite";
import { MISSING, product, refusal, setup } from "../support/world";
import { p, pct, q, tl } from "../support/units";

const invoice = (
  accountId: string,
  extra: Partial<DraftInput> = {}
): DraftInput => ({
  type: "sales_invoice",
  date: "2026-11-10",
  accountId,
  lines: [product("vida", 2)],
  ...extra,
});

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

describe("the module", () => {
  test("one schema step, idempotent, after party", () => {
    const { db } = setup();
    expect(commercialDocumentSchemaVersion(db)).toBe(
      COMMERCIAL_DOCUMENT_SCHEMA_VERSION
    );
    expect(migrateCommercialDocumentSchema(db)).toEqual({ from: 1, to: 1 });
    expect(COMMERCIAL_DOCUMENT_MODULE).toMatchObject({
      name: "commercialdocument",
      after: ["party"],
    });
    expect(
      Object.values(COMMERCIAL_DOCUMENT_TABLES).every((table) =>
        table.name.startsWith("commercialdocument_")
      )
    ).toBe(true);
  });
});

describe("the optimistic lock covers a draft's lines", () => {
  test("a change of the lines alone moves the version; a stale editor is refused", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(invoice(ali));
    const first = service.updateDraft(draft.id, draft.version, {
      lines: [{ ...draft.lines[0], description: "Vida (kutu)" } as never],
    });
    expect(first.version).toBe(draft.version + 1);
    expect(() =>
      service.updateDraft(draft.id, draft.version, {
        lines: [{ ...draft.lines[0], description: "Başka" } as never],
      })
    ).toThrow(refusal("VERSION_CONFLICT"));
    expect(service.get(draft.id)?.lines[0]?.description).toBe("Vida (kutu)");
    // Saving the same thing again writes nothing.
    expect(service.updateDraft(draft.id, first.version, {}).version).toBe(
      first.version
    );
  });
});

describe("drafts", () => {
  test("refusals of a draft's shape, the account, the item and the lines", () => {
    const { service, ali } = setup();
    expect(
      fieldsOf(() =>
        service.createDraft(
          invoice(ali, {
            date: "10.11.2026",
            time: "25:00",
            currency: "ABCD",
            origin: { type: "Bad", id: "x" },
            party: { name: 5 as never },
            internetSale: {
              webAddress: "w",
              paymentMethod: "k",
              paymentDate: "2026-11-10",
              carrierTaxNumber: "12345678950",
            },
          })
        )
      )
    ).toEqual(["date", "time", "currency", "origin", "party.name"]);
    expect(() => service.createDraft(invoice(MISSING))).toThrow(
      refusal("ACCOUNT_NOT_FOUND")
    );
    expect(() =>
      service.createDraft(invoice(ali, { lines: [product("yok", 1)] }))
    ).toThrow(refusal("ITEM_NOT_FOUND"));
    expect(() =>
      service.createDraft({ ...invoice(ali), type: "nope" })
    ).toThrow(refusal("TYPE_UNKNOWN"));
    const draft = service.createDraft(invoice(ali));
    expect(() =>
      service.updateDraft(draft.id, draft.version, {
        lines: [{ id: MISSING, quantity: q(1) }],
      })
    ).toThrow(refusal("LINE_NOT_FOUND"));
    const { make } = setup();
    expect(() => make({ ledger: undefined }).createDraft(invoice(ali))).toThrow(
      refusal("LEDGER_MISSING")
    );
  });

  test("a line takes what its item source knows, and keeps what it is given", () => {
    const { service, ali } = setup();
    const draft = service.createDraft(
      invoice(ali, {
        time: "09:30",
        lines: [
          product("vida", 1),
          product("vida", 1, {
            description: "Özel",
            unitPrice: p(1),
            otv: { kind: "percent", rate: pct(10), code: "0071" },
          }),
          {
            description: "Serbest",
            quantity: q(1),
            otv: { kind: "fixed", perUnit: p(2), code: "0071" },
          },
        ],
      })
    );
    expect(
      draft.lines.map((line) => [
        line.description,
        line.unitPrice,
        line.otv?.kind ?? null,
      ])
    ).toEqual([
      ["Vida 4x40", p(125.5), null],
      ["Özel", p(1), "percent"],
      ["Serbest", 0, "fixed"],
    ]);
    expect(draft).toMatchObject({ time: "09:30", party: { name: "Ali Veli" } });
  });

  test("the party follows a new account; removed and restored", () => {
    const { service, ali, supplier } = setup();
    const draft = service.createDraft(invoice(ali));
    const moved = service.updateDraft(draft.id, draft.version, {
      accountId: supplier,
    });
    expect(moved.party?.name).toBe("Tedarik AŞ");
    const kept = service.updateDraft(moved.id, moved.version, {
      accountId: ali,
      party: { name: "Kendi" },
    });
    expect(kept.party?.name).toBe("Kendi");
    service.removeDraft(kept.id, kept.version);
    expect(service.get(kept.id)).toBeNull();
    const back = service.restoreDraft(kept.id, kept.version + 1);
    expect(back.status).toBe("draft");
    const final = service.finalize(back.id, back.version);
    expect(() => service.removeDraft(final.id, final.version)).toThrow(
      refusal("NOT_DRAFT")
    );
    expect(() => service.updateDraft(final.id, final.version, {})).toThrow(
      refusal("NOT_DRAFT")
    );
  });

  test("calculated and validated without saving; a saved draft validated", () => {
    const { service, ali } = setup();
    const result = service.calculate(
      invoice(ali, { lines: [{ description: "", quantity: q(1) }] })
    );
    expect(result.issues.map((issue) => issue.code)).toContain(
      "LINE_DESCRIPTION_REQUIRED"
    );
    const draft = service.createDraft(invoice(ali));
    expect(service.validate(draft.id)).toEqual([]);
    expect(service.types().length).toBeGreaterThan(10);
  });
});

describe("approval", () => {
  test("requested, approved or sent back; required by the host before finalize", () => {
    const { make, ali } = setup();
    const service = make({
      requiresApproval: (document) => document.totals.grandTotal > tl(100),
    });
    const draft = service.createDraft(invoice(ali));
    expect(() => service.finalize(draft.id, draft.version)).toThrow(
      refusal("APPROVAL_REQUIRED")
    );
    expect(() => service.approve(draft.id, draft.version)).toThrow(
      refusal("NOT_PENDING")
    );
    const pending = service.requestApproval(draft.id, draft.version);
    expect(pending.status).toBe("pending_approval");
    expect(() => service.requestApproval(pending.id, pending.version)).toThrow(
      refusal("NOT_DRAFT")
    );
    expect(() => service.finalize(pending.id, pending.version)).toThrow(
      refusal("NOT_DRAFT")
    );
    const back = service.rejectApproval(pending.id, pending.version);
    expect(back.status).toBe("draft");
    const again = service.approve(
      service.requestApproval(back.id, back.version).id,
      back.version + 1
    );
    expect(again.status).toBe("approved");
    expect(service.finalize(again.id, again.version).status).toBe("final");
    const bad = service.createDraft(invoice(ali, { lines: [] }));
    expect(() => service.requestApproval(bad.id, bad.version)).toThrow(
      refusal("DOCUMENT_INVALID")
    );
  });
});

describe("numbers", () => {
  test("series: created on this node, changed, listed, taken over, peeked, removed", () => {
    const { service, ali, data } = setup();
    expect(() =>
      service.series.create({
        prefix: "ab",
        name: " ",
        documentType: "sales_invoice",
        numbering: "x" as never,
      })
    ).toThrow(refusal("INVALID_INPUT"));
    expect(() =>
      service.series.create({
        prefix: "SFT",
        name: "x",
        documentType: "sales_invoice",
      })
    ).toThrow(refusal("SERIES_PREFIX_TAKEN"));
    expect(() =>
      service.series.create({
        prefix: "MAK",
        name: "x",
        documentType: "receipt",
      })
    ).toThrow(refusal("SERIES_NOT_USED"));
    const second = service.series.create({
      prefix: "SF2",
      name: "İkinci",
      documentType: "sales_invoice",
      isDefault: true,
      channel: "web",
      scopeId: "s1",
      eDocumentType: "earsiv",
    });
    expect(
      service.series
        .list({ documentType: "sales_invoice" })
        .map((each) => [each.prefix, each.isDefault])
    ).toEqual([
      ["SF2", true],
      ["SFT", false],
    ]);
    expect(service.series.list().length).toBeGreaterThan(10);
    expect(service.series.get(MISSING)).toBeNull();
    expect(service.series.peekNext(second.id, 2026)).toBe("SF22026000000001");
    const doc = service.createDraft(invoice(ali));
    expect(service.finalize(doc.id, doc.version).number).toBe(
      "SF22026000000001"
    );
    expect(() =>
      service.series.update(second.id, second.version, { prefix: "SF3" })
    ).toThrow(refusal("SERIES_IN_USE"));
    expect(() =>
      service.series.update(second.id, second.version, {
        documentType: "quote",
      })
    ).toThrow(refusal("SERIES_IN_USE"));
    expect(() => service.series.remove(second.id, second.version)).toThrow(
      refusal("SERIES_IN_USE")
    );
    const renamed = service.series.update(second.id, second.version, {
      name: "Web",
      isActive: false,
      isDefault: false,
      numbering: "local",
    });
    expect(renamed).toMatchObject({
      name: "Web",
      isActive: false,
      nodeId: data.nodeId,
    });
    const inactive = service.createDraft(invoice(ali, { seriesId: second.id }));
    expect(() => service.finalize(inactive.id, inactive.version)).toThrow(
      refusal("SERIES_INACTIVE")
    );
    const quoteSeries = service.series.list({ documentType: "quote" })[0];
    expect(() =>
      service.finalize(inactive.id, inactive.version, {
        seriesId: quoteSeries?.id,
      })
    ).toThrow(refusal("SERIES_TYPE_MISMATCH"));
    expect(() =>
      service.finalize(inactive.id, inactive.version, { seriesId: MISSING })
    ).toThrow(refusal("SERIES_NOT_FOUND"));
    expect(() =>
      service.finalize(inactive.id, inactive.version, { number: "X" })
    ).toThrow(refusal("NUMBER_FROM_SERIES"));
    const spare = service.series.create({
      prefix: "SP1",
      name: "Yedek",
      documentType: "proforma",
    });
    // Already this node's: nothing changes.
    expect(service.series.takeOver(spare.id, spare.version).version).toBe(
      spare.version
    );
    service.series.remove(spare.id, spare.version);
    expect(service.series.get(spare.id)).toBeNull();
    expect(() => service.series.peekNext(spare.id, 2026)).toThrow(
      refusal("SERIES_NOT_FOUND")
    );
    expect(readNode(data.db)?.nodeId ?? data.nodeId).toBe(data.nodeId);
  });

  test("no default series here; another node's series; a node prefix", () => {
    const { service, ali, db } = setup();
    const draft = service.createDraft({
      ...invoice(ali),
      type: "purchase_order",
    });
    const series = service.series.list({
      documentType: "purchase_order",
    })[0] as { id: string; version: number };
    service.series.update(series.id, series.version, { isDefault: false });
    expect(() => service.finalize(draft.id, draft.version)).toThrow(
      refusal("SERIES_REQUIRED")
    );
    db.prepare(
      "UPDATE commercialdocument_series SET node_id = ? WHERE id = ?"
    ).run(MISSING, series.id);
    expect(() =>
      service.finalize(draft.id, draft.version, { seriesId: series.id })
    ).toThrow(refusal("SERIES_OTHER_NODE"));
    db.prepare("UPDATE data_node SET number_prefix = 'Z'").run();
    expect(() =>
      service.series.create({ prefix: "ABC", name: "x", documentType: "quote" })
    ).toThrow(refusal("NODE_PREFIX_MISMATCH"));
    expect(
      service.series.create({ prefix: "ZBC", name: "x", documentType: "quote" })
        .prefix
    ).toBe("ZBC");
  });

  test("an integrator series: final without a number, then the integrator's", () => {
    const { service, ali, events } = setup();
    const series = service.series.create({
      prefix: "EAR",
      name: "e-Arşiv",
      documentType: "sales_invoice",
      numbering: "integrator",
    });
    const draft = service.createDraft(invoice(ali, { seriesId: series.id }));
    const final = service.finalize(draft.id, draft.version);
    expect(final.number).toBeNull();
    expect(
      service.series.update(series.id, series.version, { prefix: "EAX" }).prefix
    ).toBe("EAX");
    expect(() => service.assignNumber(final.id, "EAR2026000000001")).toThrow(
      refusal("NUMBER_INVALID")
    );
    const numbered = service.assignNumber(final.id, "EAX2026000000007");
    expect(numbered.number).toBe("EAX2026000000007");
    expect(events.at(-1)?.type).toBe("commercialdocument.numbered");
    expect(() => service.assignNumber(final.id, "EAX2026000000008")).toThrow(
      refusal("NUMBER_ALREADY_ASSIGNED")
    );
    const other = service.createDraft(invoice(ali, { seriesId: series.id }));
    const second = service.finalize(other.id, other.version);
    expect(() => service.assignNumber(second.id, "EAX2026000000007")).toThrow(
      refusal("NUMBER_TAKEN")
    );
    expect(service.series.peekNext(series.id, 2026)).toBe("EAX2026000000008");
    const local = service.createDraft(invoice(ali));
    const localFinal = service.finalize(local.id, local.version);
    expect(() =>
      service.assignNumber(localFinal.id, "SFT2026000000009")
    ).toThrow(refusal("NUMBER_ALREADY_ASSIGNED"));
    const current = service.series.get(series.id) as { version: number };
    service.series.update(series.id, current.version, { numbering: "local" });
    expect(() => service.assignNumber(second.id, "EAX2026000000009")).toThrow(
      refusal("NOT_INTEGRATOR_SERIES")
    );
    expect(
      service.list({ search: "eax2026000000007" }).rows.map((row) => row.id)
    ).toEqual([final.id]);
  });

  test("a receipt takes its owner's number; a running number past nine digits is refused", () => {
    const { service, ali, data } = setup();
    const receipt = service.createDraft({
      type: "receipt",
      date: "2026-11-10",
      lines: [{ description: "Kapora", quantity: q(1), unitPrice: p(10) }],
    });
    expect(() => service.finalize(receipt.id, receipt.version)).toThrow(
      refusal("NUMBER_REQUIRED")
    );
    expect(
      service.finalize(receipt.id, receipt.version, { number: " MK-1 " }).number
    ).toBe("MK-1");
    const again = service.createDraft({
      type: "receipt",
      date: "2026-11-10",
      lines: [{ description: "x", quantity: q(1) }],
    });
    expect(() =>
      service.finalize(again.id, again.version, { number: "MK-1" })
    ).toThrow(refusal("NUMBER_TAKEN"));
    const series = service.series.list({
      documentType: "sales_invoice",
    })[0] as { id: string };
    data.db
      .prepare("UPDATE data_sequence SET value = 999999999 WHERE 1 = 0")
      .run();
    const full = service.createDraft(invoice(ali));
    data.db
      .prepare(
        "INSERT INTO commercialdocument_event (id, version, created_at, updated_at, document_id, kind, number) VALUES ('01900000-0000-7000-8000-0000000000ee', 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', ?, 'number_assigned', 'SFT2026999999999')"
      )
      .run(full.id);
    expect(() =>
      service.finalize(full.id, full.version, { seriesId: series.id })
    ).toThrow(refusal("SERIES_FULL"));
  });
});

describe("posting to the ledger", () => {
  test("a foreign document on its own account, on a lira account, refused on another currency", () => {
    const { service, party, ali } = setup();
    const contact = party.accounts.get(ali as never)?.contactId as string;
    const usd = party.accounts.ensure(contact as never, "USD").id;
    const eur = party.accounts.ensure(contact as never, "EUR").id;
    const foreign = (accountId: string) =>
      service.createDraft(
        invoice(accountId, {
          currency: "USD",
          rate: 35_000_000 as never,
          rateDate: "2026-11-10",
        })
      );
    const own = foreign(usd);
    const posted = service.finalize(own.id, own.version);
    expect(party.ledger.get(posted.movementId as never)).toMatchObject({
      amount: posted.totals.payable,
      currency: "USD",
    });
    const lira = foreign(ali);
    const inLira = service.finalize(lira.id, lira.version);
    expect(party.ledger.get(inLira.movementId as never)?.amount).toBe(
      inLira.baseTotals?.payable
    );
    const wrong = foreign(eur);
    expect(() => service.finalize(wrong.id, wrong.version)).toThrow(
      refusal("CURRENCY_MISMATCH")
    );
  });
});

describe("links, close and reopen, references", () => {
  test("a reference between two final documents, once; refusals", () => {
    const { service, ali } = setup();
    const a = service.createDraft(invoice(ali));
    const b = service.createDraft(invoice(ali));
    const fa = service.finalize(a.id, a.version);
    expect(() => service.addReference(fa.id, b.id)).toThrow(
      refusal("NOT_FINAL")
    );
    const fb = service.finalize(b.id, b.version);
    expect(() => service.addReference(fa.id, fa.id)).toThrow(
      refusal("LINK_SELF")
    );
    service.addReference(fa.id, fb.id);
    service.addReference(fa.id, fb.id);
    expect(service.links(fb.id).map((link) => link.kind)).toEqual([
      "reference",
    ]);
    expect(() => service.close(fa.id)).toThrow(refusal("NOT_CLOSABLE"));
    expect(() => service.reopen(fa.id)).toThrow(refusal("NOT_CLOSED"));
    expect(() => service.revise(fa.id)).toThrow(refusal("NOT_REVISABLE"));
    expect(() => service.setOutcome(fa.id, "accepted")).toThrow(
      refusal("OUTCOME_NOT_ALLOWED")
    );
    expect(() => service.compareRevisions(fa.id, MISSING)).toThrow(
      refusal("NOT_FOUND")
    );
    expect(() =>
      service.cancel(fa.id, { reason: " ", date: "2026-11-11" })
    ).toThrow(refusal("CANCEL_REASON_REQUIRED"));
    // A day that is no calendar day is refused before anything is written.
    expect(() =>
      service.cancel(fa.id, { reason: "x", date: "2026-02-30" })
    ).toThrow(refusal("INVALID_INPUT"));
    service.cancel(fa.id, { reason: "x", date: "2026-11-11" });
    expect(() =>
      service.cancel(fa.id, { reason: "x", date: "2026-11-11" })
    ).toThrow(refusal("ALREADY_CANCELLED"));
    expect(() => service.get(MISSING)).not.toThrow();
  });

  test("an order closed and reopened; the list filters", () => {
    const { service, ali, supplier, events } = setup();
    const order = service.createDraft({
      ...invoice(ali),
      type: "sales_order",
      origin: { type: "workorder.work_order", id: "w1" },
    });
    const final = service.finalize(order.id, order.version);
    const closed = service.close(final.id, "Vazgeçildi");
    expect(closed).toMatchObject({ status: "closed", closedBy: "manual" });
    expect(service.reopen(final.id).status).toBe("final");
    expect(events.slice(-2).map((event) => event.type)).toEqual([
      "commercialdocument.closed",
      "commercialdocument.reopened",
    ]);
    service.createDraft({ ...invoice(supplier), type: "purchase_order" });
    expect(service.list({ direction: "purchase" }).total).toBe(1);
    expect(service.list({ accountIds: [ali, supplier] }).total).toBe(2);
    expect(service.list({ accountIds: [supplier] }).total).toBe(1);
    expect(service.list({ accountIds: [] }).total).toBe(2);
    expect(service.list({ accountId: ali, accountIds: [supplier] }).total).toBe(
      0
    );
    expect(
      service.list({
        accountId: ali,
        dateFrom: "2026-11-01",
        dateTo: "2026-11-30",
      }).total
    ).toBe(1);
    expect(
      service
        .list({ origin: { type: "workorder.work_order", id: "w1" } })
        .rows.map((row) => row.id)
    ).toEqual([final.id]);
    expect(service.list({ status: ["final"] }).total).toBe(1);
    expect(
      service.list({
        status: ["draft"],
        types: ["purchase_order"],
        limit: 1,
        offset: 0,
      }).total
    ).toBe(1);
  });
});

describe("a sector's type and its own words", () => {
  test("a type added by a sector package, named in the program's texts", () => {
    const { make, ali } = setup();
    const service = make({
      types: [
        defineDocumentType({
          id: "hakedis",
          label: "Hakediş",
          role: "invoice",
          account: "debit",
        }),
      ],
      texts: { types: { hakedis: "Hakediş belgesi" } },
    });
    expect(() => make({ items: { Bad: { get: () => null } } })).toThrow(
      TypeError
    );
    const draft = service.createDraft({
      type: "hakedis",
      date: "2026-11-10",
      accountId: ali,
      lines: [product("montaj", 1)],
    });
    expect(() => service.finalize(draft.id, draft.version)).toThrow(
      refusal("SERIES_REQUIRED")
    );
    service.series.create({
      prefix: "HAK",
      name: "Hakediş",
      documentType: "hakedis",
      isDefault: true,
    });
    const final = service.finalize(draft.id, draft.version);
    expect(final.status).toBe("final");
  });
});
