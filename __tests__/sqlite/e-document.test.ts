import { DatabaseSync } from "node:sqlite";

import {
  createDataContext,
  migrateDataTables,
  migrateModule,
} from "@handijitcom/data/sqlite";
import { migratePartySchema } from "@handijitcom/domain-party/sqlite";
import { describe, expect, test } from "vitest";

import { dispatchNumberOf } from "../../lib/index";
import {
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  commercialDocumentSchemaVersion,
  createCommercialDocumentService,
  migrateCommercialDocumentSchema,
} from "../../lib/sqlite";
import { product, refusal, setup } from "../support/world";
import type { World } from "../support/world";

/** A final sales invoice of the world's customer. */
const finalInvoice = (world: World, type = "sales_invoice") => {
  const draft = world.service.createDraft({
    type,
    date: "2026-12-18",
    accountId: type.startsWith("purchase") ? world.supplier : world.ali,
    lines: [product("vida", 1)],
  });
  return world.service.finalize(draft.id, draft.version);
};

describe("recordFormNumber", () => {
  test("writes the printed form's number on a final document, and clears it", () => {
    const world = setup();
    const invoice = finalInvoice(world);
    expect(
      world.service.recordFormNumber(invoice.id, " A-004512 ").formNumber
    ).toBe("A-004512");
    expect(
      world.service.recordFormNumber(invoice.id, "").formNumber
    ).toBeNull();
    expect(
      world.service.recordFormNumber(invoice.id, null).formNumber
    ).toBeNull();
    expect(() =>
      world.service.recordFormNumber(invoice.id, "9".repeat(41))
    ).toThrow(refusal("INVALID_INPUT"));
  });

  test("a draft has none yet", () => {
    const world = setup();
    const draft = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [product("vida", 1)],
    });
    expect(() => world.service.recordFormNumber(draft.id, "1")).toThrow(
      refusal("NOT_FINAL")
    );
  });
});

describe("recordDispatchNumber", () => {
  test("keeps an e-İrsaliye's number and a printed form's apart, one at a time", () => {
    const world = setup();
    const dispatch = finalInvoice(world, "sales_dispatch");
    const record = (number: string | null) =>
      world.service.recordDispatchNumber(dispatch.id, number);
    expect(dispatchNumberOf(dispatch)).toBeNull();
    const form = record(" A-004512 ");
    expect(form).toMatchObject({
      eDocumentNumber: null,
      formNumber: "A-004512",
    });
    expect(dispatchNumberOf(form)).toBe("A-004512");
    const electronic = record("irs 2026000000001");
    expect(electronic).toMatchObject({
      eDocumentNumber: "IRS2026000000001",
      formNumber: null,
    });
    expect(dispatchNumberOf(electronic)).toBe("IRS2026000000001");
    expect(dispatchNumberOf(record(null))).toBeNull();
    expect(() => record("9".repeat(41))).toThrow(refusal("INVALID_INPUT"));
  });

  test("only goods that leave have one", () => {
    const world = setup();
    for (const type of ["purchase_dispatch", "sales_invoice"])
      expect(() =>
        world.service.recordDispatchNumber(finalInvoice(world, type).id, "1")
      ).toThrow(refusal("DISPATCH_NUMBER_NOT_ALLOWED"));
  });
});

describe("recordDeliveryDate", () => {
  test("puts a final order's delivery off and back, never before the order", () => {
    const world = setup();
    const order = finalInvoice(world, "sales_order");
    const record = (date: string | null) =>
      world.service.recordDeliveryDate(order.id, date);
    expect(record("2027-02-01").deliveryDate).toBe("2027-02-01");
    expect(world.service.get(order.id)?.deliveryDate).toBe("2027-02-01");
    expect(record(null).deliveryDate).toBe(order.deliveryDate);
    for (const day of ["2020-01-01", "yarın"])
      expect(() => record(day)).toThrow(refusal("INVALID_INPUT"));
    expect(() =>
      world.service.recordDeliveryDate(finalInvoice(world).id, "2027-02-01")
    ).toThrow(refusal("DELIVERY_DATE_NOT_ALLOWED"));
  });
});

describe("recordEDocument", () => {
  test("records the e-document's number and ETTN on a final invoice, in capitals", () => {
    const world = setup();
    const invoice = finalInvoice(world);
    expect(invoice).toMatchObject({
      eDocumentNumber: null,
      eDocumentUuid: null,
    });
    const recorded = world.service.recordEDocument(invoice.id, {
      number: " gib2026000000123 ",
      uuid: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    });
    expect(recorded).toMatchObject({
      eDocumentNumber: "GIB2026000000123",
      eDocumentUuid: "F47AC10B-58CC-4372-A567-0E02B2C3D479",
      status: invoice.status,
      number: invoice.number,
    });
    expect(recorded.version).toBe(invoice.version + 2);
    // The list's rows carry it too.
    expect(
      world.service.list({ types: ["sales_invoice"] }).rows[0]
    ).toMatchObject({ eDocumentNumber: "GIB2026000000123" });
    // The same values again change nothing; a blank one clears.
    expect(
      world.service.recordEDocument(invoice.id, {
        number: "GIB2026000000123",
        uuid: "F47AC10B-58CC-4372-A567-0E02B2C3D479",
      }).version
    ).toBe(recorded.version);
    expect(
      world.service.recordEDocument(invoice.id, { number: "", uuid: null })
    ).toMatchObject({ eDocumentNumber: null, eDocumentUuid: null });
  });

  test("a sales return takes it too", () => {
    const world = setup();
    const invoice = finalInvoice(world);
    const draft = world.service.convert([invoice.id], "sales_return", {
      date: "2026-12-19",
    });
    const back = world.service.finalize(draft.id, draft.version);
    expect(
      world.service.recordEDocument(back.id, {
        number: "SIF2026000000001",
        uuid: null,
      }).eDocumentNumber
    ).toBe("SIF2026000000001");
  });

  test("refuses a malformed number or ETTN, field by field", () => {
    const world = setup();
    const invoice = finalInvoice(world);
    expect(() =>
      world.service.recordEDocument(invoice.id, {
        number: "GIB-1",
        uuid: "not-a-uuid",
      })
    ).toThrow(
      expect.objectContaining({
        code: "INVALID",
        fields: [
          {
            field: "number",
            message:
              "e-Belge numarası ABC2026000000001 biçiminde 16 karakter olmalı.",
          },
          expect.objectContaining({ field: "uuid" }),
        ],
      })
    );
  });

  test("only on a live final sales invoice or return", () => {
    const world = setup();
    const draft = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [product("vida", 1)],
    });
    const none = { number: null, uuid: null };
    expect(() => world.service.recordEDocument(draft.id, none)).toThrow(
      refusal("NOT_FINAL")
    );
    expect(() =>
      world.service.recordEDocument(
        finalInvoice(world, "purchase_invoice").id,
        none
      )
    ).toThrow(refusal("E_DOCUMENT_NOT_ALLOWED"));
    expect(() =>
      world.service.recordEDocument(finalInvoice(world, "quote").id, none)
    ).toThrow(refusal("E_DOCUMENT_NOT_ALLOWED"));
    const cancelled = finalInvoice(world);
    world.service.cancel(cancelled.id, {
      reason: "Hatalı",
      date: "2026-12-18",
    });
    expect(() => world.service.recordEDocument(cancelled.id, none)).toThrow(
      refusal("ALREADY_CANCELLED")
    );
  });
});

describe("schema step 2", () => {
  test("a file of the first version gets the e-document columns, its rows kept", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateModule(db, {
      name: "commercialdocument",
      steps: COMMERCIAL_DOCUMENT_SCHEMA_STEPS.slice(0, 1),
    });
    expect(commercialDocumentSchemaVersion(db)).toBe(1);
    const columns = (): string[] =>
      (
        db.prepare("PRAGMA table_info(commercialdocument_document)").all() as {
          name: string;
        }[]
      ).map((column) => column.name);
    expect(columns()).not.toContain("edocument_number");
    expect(migrateCommercialDocumentSchema(db)).toEqual({ from: 1, to: 10 });
    expect(columns()).toEqual(
      expect.arrayContaining(["edocument_number", "edocument_uuid"])
    );
  });
});

describe("schema step 3", () => {
  test("a published file keeps its rows; its lines have no special base", () => {
    const world = setup();
    const invoice = finalInvoice(world);
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateModule(db, {
      name: "commercialdocument",
      steps: COMMERCIAL_DOCUMENT_SCHEMA_STEPS.slice(0, 2),
    });
    // The ledger stays behind: a movement the invoice names is not in the copy.
    db.exec("PRAGMA foreign_keys = OFF");
    // The rows of a real file, without the column the step adds.
    for (const table of [
      "party_contact",
      "party_account",
      "commercialdocument_series",
      "commercialdocument_document",
      "commercialdocument_line",
      "commercialdocument_tax",
    ]) {
      const columns = (
        db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
      ).map((column) => column.name);
      const rows = world.db
        .prepare(`SELECT ${columns.join(", ")} FROM ${table}`)
        .all() as Record<string, string | number | null>[];
      const insert = db.prepare(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
      );
      for (const row of rows)
        insert.run(...columns.map((column) => row[column] ?? null));
    }
    expect(migrateCommercialDocumentSchema(db)).toEqual({ from: 2, to: 10 });
    const read = createCommercialDocumentService(createDataContext(db)).get(
      invoice.id
    );
    expect(read?.lines[0]?.specialVatBase).toBeNull();
    // The account and its ledger are not in this copy's service: the rest is the same.
    expect({ ...read, openAmount: null }).toEqual({
      ...invoice,
      openAmount: null,
    });
  });
});
