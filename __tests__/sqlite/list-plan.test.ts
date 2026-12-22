import { describe, expect, test } from "vitest";

import type { DocumentQuery } from "../../lib/index";
import { generator } from "../support/random";
import { product, setup } from "../support/world";

// A list reads its page by an index however many documents the file holds, and in the order it
// has always had: newest first, the drafts of a day (no number) after its numbered documents.

const FOLIO = "x.folio";
const TYPES = ["sales_invoice", "sales_return", "quote"] as const;

/** A file with final documents, drafts and origins on documents and on lines. */
const filled = (count: number) => {
  const world = setup();
  const rng = generator(7);
  for (let n = 0; n < count; n += 1) {
    const on = rng.next();
    const origin = { type: FOLIO, id: `f${String(rng.int(1, 9))}` };
    const draft = world.service.createDraft({
      type: TYPES[rng.int(0, 2)] as string,
      date: `2026-11-0${String(rng.int(1, 6))}`,
      accountId: world.ali,
      ...(on < 0.3 ? { origin } : {}),
      lines: [product("vida", 1, on > 0.5 ? { origin } : {})],
    });
    if (rng.next() < 0.6) world.service.finalize(draft.id, draft.version);
  }
  return world;
};

/** The plans of the statements a call runs over the documents. */
const plansOf = (query: DocumentQuery): string[] => {
  // A file of its own: a connection keeps the statements it has prepared once.
  const { db, service: asking } = filled(3);
  const prepare = db.prepare.bind(db);
  const asked: string[] = [];
  db.prepare = (sql) => {
    if (sql.includes("commercialdocument_document d")) asked.push(sql);
    return prepare(sql);
  };
  asking.list(query);
  db.prepare = prepare;
  return asked.flatMap((sql) =>
    prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...Array<string>(sql.split("?").length - 1).fill("[]"))
      .map((row) => String(row["detail"]))
  );
};

const { service } = filled(60);
const all = service.list({ limit: 1000 }).rows;

describe("a list of documents", () => {
  test.each<[string, DocumentQuery]>([
    ["every type", {}],
    ["one type", { types: ["sales_invoice"] }],
    ["two types", { types: ["sales_invoice", "sales_return"] }],
    ["by day", { types: TYPES, sort: { by: "date", direction: "desc" } }],
  ])("newest first is read by an index: %s", (_name, query) => {
    const plans = plansOf({ ...query, limit: 5 });
    expect(plans.length).toBeGreaterThan(1);
    for (const plan of plans)
      expect(plan).not.toMatch(
        /SCAN d(?! USING INDEX commercialdocument_document_date_idx)/
      );
    // Every document in order of its day; only what shares a day is sorted, or the types' pages.
    if ((query.types?.length ?? 0) < 2)
      expect(plans).not.toContain("USE TEMP B-TREE FOR ORDER BY");
    else
      expect(
        plans.filter((plan) => plan.includes("document_type_idx"))
      ).toHaveLength((query.types?.length ?? 0) + 1);
  });

  test("an origin leads to its documents by the two origin indexes", () => {
    const plans = plansOf({
      types: TYPES,
      origin: { type: FOLIO, id: "f1" },
    }).join("\n");
    expect(plans).toContain("commercialdocument_document_origin_idx");
    expect(plans).toContain("commercialdocument_line_origin_idx");
    expect(plans).toContain("autoindex_commercialdocument_document_1 (id=?)");
    expect(plans).not.toMatch(/SCAN d\b|document_type_idx|document_date_idx/);
  });

  test("the order and the pages are those of the whole list", () => {
    const newest = [...all].sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        (b.number ?? "").localeCompare(a.number ?? "") ||
        b.createdAt.localeCompare(a.createdAt)
    );
    expect(all).toEqual(newest);
    const types = ["sales_invoice", "quote", "quote"];
    const both = newest.filter(({ type }) => types.includes(type));
    for (const limit of [1, 7, 1000])
      for (const offset of [0, 5, 40])
        expect(service.list({ types, limit, offset })).toEqual({
          rows: both.slice(offset, offset + limit),
          total: both.length,
        });
    // Further than the first of each type, and every row at once.
    expect(service.list({ types, limit: Infinity }).rows).toEqual(both);
    const oldest = service.list({
      types,
      sort: { by: "date", direction: "asc" },
    }).rows;
    expect(oldest.map(({ date }) => date)).toEqual(
      both.map(({ date }) => date).sort()
    );
  });

  test("an origin on the document, on a line and on both is found once", () => {
    const whole = all.map(({ id }) => service.get(id));
    const wants = (ids: readonly string[]) =>
      whole.flatMap((each) =>
        each !== null &&
        [each.origin, ...each.lines.map(({ origin }) => origin)].some(
          (origin) => origin !== null && ids.includes(origin.id)
        )
          ? [each.id]
          : []
      );
    const of = (id: string) => ({ type: FOLIO, id });
    const found = (query: DocumentQuery) =>
      service.list({ ...query, limit: 1000 });
    for (const ids of [["f1"], ["f2", "f3"], ["none"]]) {
      const { rows, total } = found({ origins: ids.map(of) });
      expect(rows.map(({ id }) => id)).toEqual(wants(ids));
      expect(total).toBe(rows.length);
    }
    expect(
      found({ origin: of("f2"), origins: [of("f2"), of("f3")] }).rows.map(
        ({ id }) => id
      )
    ).toEqual(wants(["f2"]));
  });
});
