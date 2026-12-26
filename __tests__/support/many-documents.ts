import type { World } from "./world";

/** The tables of a document, in the order their rows refer to each other. */
const TABLES = [
  "party_movement",
  "party_open_item",
  "commercialdocument_document",
  "commercialdocument_line",
  "commercialdocument_line_progress",
  "commercialdocument_tax",
  "commercialdocument_link",
  "commercialdocument_event",
];

/** The columns that name a copied row; an account, a series or an item stays what it is. */
const IDS = new Set([
  "id",
  "document_id",
  "source_id",
  "target_id",
  "line_id",
  "source_line_id",
  "movement_id",
  "revision_of",
  "reversal_of",
  "reversed_by",
]);

/**
 * Multiplies a file's documents, with all that hangs on them, until it holds at least `count`:
 * each round's ids begin with the round, its numbers and days are its own, and its parties are
 * some forty times the names there were.
 */
const multiply = ({ db }: World, count: number): void => {
  const held = (
    db
      .prepare("SELECT COUNT(*) AS held FROM commercialdocument_document")
      .get() as { held: number }
  ).held;
  const copies = Math.ceil(count / held) - 1;
  const statements = TABLES.map((table) => {
    const columns = (
      db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    ).map(({ name }) => name);
    const values = columns.map((name) => {
      if (IDS.has(name))
        return `CASE WHEN length(${name}) = 36 THEN printf('%08x', round) || substr(${name}, 9) ELSE ${name} END`;
      if (!table.endsWith("_document")) return name;
      if (name === "number" || name === "edocument_number")
        return `CASE WHEN length(${name}) = 16 THEN substr(${name}, 1, 7) || printf('%09d', substr(${name}, 8) + round * 10000)
          ELSE ${name} || '-' || round END`;
      if (name === "date")
        return "date(date, '-' || (round * 7 % 1500) || ' days')";
      if (name === "party_name") return "party_name || ' ' || (round % 40)";
      return name;
    });
    return `INSERT INTO ${table} (${columns.join(", ")})
      SELECT ${values.join(", ")} FROM (SELECT * FROM ${table}) CROSS JOIN (SELECT value AS round FROM json_each(?))`;
  });
  const rounds = JSON.stringify(
    Array.from({ length: copies }, (_, index) => index + 1)
  );
  db.exec("PRAGMA foreign_keys = OFF; BEGIN");
  for (const sql of statements) db.prepare(sql).run(rounds);
  db.exec("COMMIT; PRAGMA foreign_keys = ON; ANALYZE");
};

export { multiply };
