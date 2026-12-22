import { ftsQuery, searchWords } from "@handijitcom/data";
import type { SqlValue } from "@handijitcom/data/sqlite";

const FTS = "commercialdocument_document_fts";
const ROW = "commercialdocument_search_row";

/** A search that finds more documents than this reads them one by one instead of by the index. */
const NARROW = 5000;

/**
 * The part of a 16-character number (`SFT2026000000123`) a user types for short: its year and
 * running number, and the running number without its zeros. Empty for any other number.
 */
const shortOf = (column: string): string =>
  `CASE WHEN length(${column}) = 16 AND ${column} NOT GLOB '*[^A-Za-z0-9]*' THEN ' ' || lower(${column}) || ' ' || substr(${column}, 4)
    || ' ' || ltrim(substr(${column}, 8), '0') ELSE '' END`;

/**
 * The words a document is found by: its folded `search` text, the number of the e-document issued
 * for it, and its numbers' short forms. The index holds this text and a wide search reads it.
 */
const textOf = (row: string): string =>
  `${row}.search || ${["number", "external_ref", "edocument_number"]
    .map((column) => shortOf(`${row}.${column}`))
    .join(" || ")}`;

const FOUND_BY = ["search", "number", "external_ref", "edocument_number"];

/**
 * The full-text index of the documents and what keeps it: triggers, so that every write reaches
 * it, whoever makes it. The index is `@handijitcom/data`'s (`searchIndexTableSql`), keyed by
 * `commercialdocument_search_row.rowid`, which a `VACUUM` keeps. The documents already written
 * are indexed here.
 */
const DOCUMENT_SEARCH_SQL = `
CREATE TABLE ${ROW} (
  rowid INTEGER PRIMARY KEY,
  document_id TEXT NOT NULL UNIQUE
);

CREATE VIRTUAL TABLE ${FTS} USING fts5 (
  text,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '1 2 3'
);

INSERT INTO ${ROW} (document_id) SELECT id FROM commercialdocument_document ORDER BY rowid;
INSERT INTO ${FTS} (rowid, text)
  SELECT r.rowid, ${textOf("d")} FROM ${ROW} r
  CROSS JOIN commercialdocument_document d ON d.id = r.document_id ORDER BY r.rowid;

CREATE TRIGGER commercialdocument_search_added AFTER INSERT ON commercialdocument_document
BEGIN
  INSERT INTO ${ROW} (document_id) VALUES (NEW.id);
  INSERT INTO ${FTS} (rowid, text)
    SELECT rowid, ${textOf("NEW")} FROM ${ROW} WHERE document_id = NEW.id;
END;

CREATE TRIGGER commercialdocument_search_changed
  AFTER UPDATE OF ${FOUND_BY.join(", ")} ON commercialdocument_document
  WHEN ${FOUND_BY.map((column) => `NEW.${column} IS NOT OLD.${column}`).join(" OR ")}
BEGIN
  DELETE FROM ${FTS} WHERE rowid = (SELECT rowid FROM ${ROW} WHERE document_id = NEW.id);
  INSERT INTO ${FTS} (rowid, text)
    SELECT rowid, ${textOf("NEW")} FROM ${ROW} WHERE document_id = NEW.id;
END;

CREATE TRIGGER commercialdocument_search_removed AFTER DELETE ON commercialdocument_document
BEGIN
  DELETE FROM ${ROW} WHERE document_id = OLD.id;
END;

CREATE TRIGGER commercialdocument_search_row_removed AFTER DELETE ON ${ROW}
BEGIN
  DELETE FROM ${FTS} WHERE rowid = OLD.rowid;
END;
`;

/** What the search asks of a connection. */
type SearchReader = {
  all: <T>(sql: string, ...params: SqlValue[]) => T[];
};

/** A condition of a statement's `WHERE`, and its values. */
type DocumentSearchFilter = {
  readonly sql: string;
  readonly params: SqlValue[];
  /** Few documents match: the condition leads the statement to them by their id. */
  readonly isNarrow: boolean;
};

/**
 * The documents a query finds, as a condition on the document table's alias in a host's own
 * statement: every word is the beginning of a word of the document's text, Turkish letters
 * folded; a number is also found by its short form (`123` for `SFT2026000000123`). Null when
 * nothing is searchable. Deleted documents are the statement's own to leave out.
 */
const documentSearchFilter = (
  { all }: SearchReader,
  query: string,
  alias = "doc"
): DocumentSearchFilter | null => {
  const words = ftsQuery(query);
  if (words === null) return null;
  const found = all<{ rowid: number }>(
    `SELECT rowid FROM ${FTS} WHERE ${FTS} MATCH ? LIMIT ${String(NARROW + 1)}`,
    words
  );
  if (found.length <= NARROW)
    return {
      sql: `${alias}.id IN (SELECT r.document_id FROM ${FTS} f
        CROSS JOIN ${ROW} r ON r.rowid = f.rowid WHERE ${FTS} MATCH ?)`,
      params: [words],
      isNarrow: true,
    };
  const each = searchWords(query, 8);
  return {
    sql: each.map(() => `(' ' || ${textOf(alias)}) LIKE ?`).join(" AND "),
    params: each.map((word) => `% ${word}%`),
    isNarrow: false,
  };
};

export { DOCUMENT_SEARCH_SQL, documentSearchFilter };
export type { DocumentSearchFilter };
