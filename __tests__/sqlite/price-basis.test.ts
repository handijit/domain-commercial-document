import { DatabaseSync } from "node:sqlite";

import {
  createDataContext,
  migrateDataTables,
  migrateModule,
} from "@handijitcom/data/sqlite";
import { migratePartySchema } from "@handijitcom/domain-party/sqlite";
import { describe, expect, test } from "vitest";

import type { DraftInput, LineInput } from "../../lib/index";
import {
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  createCommercialDocumentService,
  migrateCommercialDocumentSchema,
} from "../../lib/sqlite";
import { p, pct, q } from "../support/units";
import { setup } from "../support/world";

// 2.6.0: what a line's price was worked out from, kept for the program and never read.

const BASIS = {
  rule: "rate_and_labor",
  rate: { key: "HAS-G", value: 61_250_000, at: "2026-12-22T09:15:00.000Z" },
  gram: 124_500,
};
const LINE: LineInput = {
  description: "22 ayar bilezik",
  quantity: q(2),
  unitCode: "C62",
  unitPrice: p(10_000),
  vatRate: pct(20),
  priceBasis: BASIS,
};
const draft = (accountId: string, lines: readonly LineInput[]): DraftInput => ({
  type: "sales_invoice",
  date: "2026-12-22",
  accountId,
  lines,
});

describe("a line's price basis", () => {
  test("is kept as given through a change, the final document and a return of it", () => {
    const { service, ali } = setup();
    const { priceBasis, ...plain } = LINE;
    expect(priceBasis).toBe(BASIS);
    const made = service.createDraft(
      draft(ali, [LINE, plain, { ...LINE, priceBasis: null }])
    );
    const changed = service.updateDraft(made.id, made.version, { note: "x" });
    const final = service.finalize(changed.id, changed.version);
    for (const document of [made, changed, final])
      expect(document.lines.map((line) => line.priceBasis)).toEqual([
        BASIS,
        null,
        null,
      ]);
    const back = service.convert([final.id], "sales_return", {
      date: "2026-12-23",
    });
    expect(back.lines[0]?.priceBasis).toEqual(BASIS);
  });

  test("is an object JSON keeps, else it is refused by its line", () => {
    const { service, ali } = setup();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const priceBasis of [[1], "kur", 7, new Date(0), cycle, { n: 1n }])
      expect(() =>
        service.createDraft(
          draft(ali, [{ ...LINE, priceBasis: priceBasis as never }])
        )
      ).toThrow(
        expect.objectContaining({
          fields: [
            {
              field: "lines.0.priceBasis",
              message: "Fiyat dayanağı okunamadı.",
            },
          ],
        }) as Error
      );
  });

  test("schema step 4 opens a 2.5 file: its lines have none, new ones keep theirs", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateModule(db, {
      name: "commercialdocument",
      steps: COMMERCIAL_DOCUMENT_SCHEMA_STEPS.slice(0, 3),
    });
    const at = "2026-12-01T00:00:00.000Z";
    const id = "0193a3c4-7e21-7a3b-9c4d-0000000000d1";
    db.prepare(
      `INSERT INTO commercialdocument_document (id, created_at, updated_at, type, direction, status, date, currency, external_ref, search)
       VALUES (?, ?, ?, 'quote', 'sales', 'draft', '2026-12-01', 'TRY', 'ŞB-77', 'teklif')`
    ).run(id, at, at);
    db.prepare(
      `INSERT INTO commercialdocument_line (id, created_at, updated_at, document_id, position, quantity, special_vat_base)
       VALUES ('0193a3c4-7e21-7a3b-9c4d-0000000000e1', ?, ?, ?, 1, 10000, 500)`
    ).run(at, at, id);
    expect(migrateCommercialDocumentSchema(db)).toEqual({ from: 3, to: 10 });
    const service = createCommercialDocumentService(createDataContext(db));
    const old = service.get(id)!;
    // Step 6: found by the other side's number too.
    expect(service.list({ search: "teklif sb-77" }).total).toBe(1);
    expect(old.lines[0]).toMatchObject({
      priceBasis: null,
      specialVatBase: 500,
      quantity: 10_000,
    });
    expect(
      service.updateDraft(id, old.version, { lines: [LINE] }).lines[0]
        ?.priceBasis
    ).toEqual(BASIS);
    db.close();
  });
});
