import { describe, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";

import { searchIndexTableSql } from "@handijitcom/data/node";
import { migrateDataTables } from "@handijitcom/data/sqlite";
import type { SqlValue } from "@handijitcom/data/sqlite";
import { migratePartySchema } from "@handijitcom/domain-party/sqlite";

import {
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  documentSearchFilter,
  migrateCommercialDocumentSchema,
} from "../../lib/sqlite";
import { product, setup } from "../support/world";

type Values = Partial<{
  number: string;
  external_ref: string;
  edocument_number: string;
}>;

const idOf = (index: number): string =>
  `01900000-0000-7000-8000-${String(index).padStart(12, "0")}`;

const reader = (db: DatabaseSync) => ({
  all: <T>(sql: string, ...params: SqlValue[]): T[] =>
    db.prepare(sql).all(...params) as T[],
});

const write = (
  db: DatabaseSync,
  index: number,
  search: string,
  { number, external_ref, edocument_number }: Values = {}
): void => {
  db.prepare(
    `INSERT INTO commercialdocument_document (id, created_at, updated_at, type, direction, status,
        date, currency, search, number, external_ref, edocument_number)
      VALUES (?, 1, 1, 'sales_invoice', 'sales', 'draft', '2026-11-10', 'TRY', ?, ?, ?, ?)`
  ).run(
    idOf(index),
    search,
    number ?? null,
    external_ref ?? null,
    edocument_number ?? null
  );
};

/** The documents (their index) a query finds. */
const find = (db: DatabaseSync, query: string): number[] => {
  const filter = documentSearchFilter(reader(db), query);
  return (
    db
      .prepare(
        `SELECT id FROM commercialdocument_document doc WHERE ${filter?.sql ?? "1"} ORDER BY id`
      )
      .all(...(filter?.params ?? [])) as { id: string }[]
  ).map(({ id }) => Number(id.slice(-12)));
};

const empty = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  migrateDataTables(db);
  migratePartySchema(db);
  return db;
};

describe("the full-text index of the documents", () => {
  test("is data's index table", () => {
    const { db } = setup();
    const plain = (sql: string): string => sql.replaceAll(/\s+/gu, " ");
    expect(
      plain(
        (
          db
            .prepare("SELECT sql FROM sqlite_schema WHERE name = ?")
            .get("commercialdocument_document_fts") as { sql: string }
        ).sql
      )
    ).toBe(plain(searchIndexTableSql("commercialdocument_document_fts")));
  });

  test("finds by the beginnings of words and by a number's running number", () => {
    const { db } = setup();
    write(db, 1, "sft2026000000123 sise ticaret", {
      number: "SFT2026000000123",
      edocument_number: "EFA2026000000777",
    });
    write(db, 2, "abc2026000000045 demir", {
      external_ref: "ABC2026000000045",
    });
    write(db, 3, "a 12 123456 sise", { number: "A-12" });
    expect(find(db, "ŞİŞE")).toEqual([1, 3]);
    expect(find(db, "tic şiş")).toEqual([1]);
    expect(find(db, "icaret")).toEqual([]);
    expect(find(db, "sft2026000000123")).toEqual([1]);
    expect(find(db, "2026000000123")).toEqual([1]);
    expect(find(db, "123")).toEqual([1, 3]);
    expect(find(db, "EFA2026000000777")).toEqual([1]);
    expect(find(db, "777")).toEqual([1]);
    expect(find(db, "45")).toEqual([2]);
    expect(find(db, " - ")).toEqual([1, 2, 3]);
  });

  test("follows every write, and leaves the connection's last rowid alone", () => {
    const { db } = setup();
    write(db, 1, "demir");
    write(db, 2, "demir");
    db.prepare(
      "UPDATE commercialdocument_document SET search = 'bakir' WHERE id = ?"
    ).run(idOf(1));
    expect(find(db, "demir")).toEqual([2]);
    expect(find(db, "bakir")).toEqual([1]);
    db.prepare(
      "UPDATE commercialdocument_document SET edocument_number = 'EFA2026000000009' WHERE id = ?"
    ).run(idOf(1));
    expect(find(db, "9")).toEqual([1]);
    db.prepare("DELETE FROM commercialdocument_document WHERE id = ?").run(
      idOf(1)
    );
    expect(find(db, "bakir")).toEqual([]);
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM commercialdocument_search_row")
        .get()
    ).toEqual({ n: 1 });
    // Inserts nothing: node:sqlite reports the last rowid again, which must still be a safe one.
    expect(() =>
      db.prepare("DELETE FROM commercialdocument_document WHERE id = ''").run()
    ).not.toThrow();
    // A key taken away first (sample data is removed table by table) leaves no words behind.
    write(db, 3, "kursun");
    db.exec(
      `DELETE FROM commercialdocument_search_row WHERE document_id = '${idOf(3)}'`
    );
    write(db, 4, "kalay");
    expect(find(db, "kursun")).toEqual([]);
    expect(find(db, "kalay")).toEqual([4]);
    db.exec("VACUUM");
    expect(find(db, "demir")).toEqual([2]);
  });

  test("a file from before it has its documents indexed", () => {
    const db = empty();
    for (const step of COMMERCIAL_DOCUMENT_SCHEMA_STEPS.slice(0, 6))
      if (typeof step === "string") db.exec(step);
      else step(db);
    write(db, 1, "sft2026000000123 demir", { number: "SFT2026000000123" });
    write(db, 2, "bakir");
    const last = COMMERCIAL_DOCUMENT_SCHEMA_STEPS[6] as string;
    db.exec(last);
    expect(find(db, "123")).toEqual([1]);
    expect(find(db, "bakir")).toEqual([2]);
  });

  test("a wide search reads the documents and finds the same", () => {
    const db = empty();
    migrateCommercialDocumentSchema(db);
    db.exec("BEGIN");
    for (let index = 1; index <= 5001; index += 1)
      write(db, index, index % 2 === 0 ? "demir ticaret" : "demir", {
        number: `SFT2026${String(index).padStart(9, "0")}`,
      });
    db.exec("COMMIT");
    expect(documentSearchFilter(reader(db), "demir")?.isNarrow).toBe(false);
    expect(documentSearchFilter(reader(db), "demir tic")?.isNarrow).toBe(true);
    expect(find(db, "Demir")).toHaveLength(5001);
    expect(find(db, "2026")).toHaveLength(5001);
    expect(find(db, "demir tic")).toHaveLength(2500);
    // Five thousand documents are written first, one by one: long on a busy computer.
  }, 60_000);

  test("the service's list is the same search", () => {
    const { ali, service } = setup();
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: ali,
      note: "Şişe teslimi",
      lines: [product("vida", 1)],
    });
    expect(service.list({ search: "sise" }).rows.map(({ id }) => id)).toEqual([
      draft.id,
    ]);
    expect(service.list({ search: "kapak" }).total).toBe(0);
    expect(service.list({ search: "." }).total).toBe(1);
  });
});
