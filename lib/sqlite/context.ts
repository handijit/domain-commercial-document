import type { FieldIssue, Row } from "@handijitcom/data";
import { createSequences, createStore } from "@handijitcom/data/sqlite";
import type {
  DataContext,
  Sequences,
  SqlStatement,
  SqlValue,
  Store,
} from "@handijitcom/data/sqlite";
import {
  commercialDocumentError,
  createTypeRegistry,
  mergeCommercialDocumentTexts,
} from "@handijitcom/domain-commercial-document";
import type {
  CommercialDocumentRefusal,
  CommercialDocument,
  CommercialDocumentEvent,
  CommercialDocumentTextOverrides,
  CommercialDocumentTexts,
  DocumentTypeDefinition,
  DocumentTypeRegistry,
  ItemSource,
  PartyInput,
} from "@handijitcom/domain-commercial-document";
import type { LedgerService } from "@handijitcom/domain-party";
import type { DocumentRow, LineRow } from "./rows";
import { COMMERCIAL_DOCUMENT_TABLES } from "./tables";

/** Options of `createCommercialDocumentService`. */
type CommercialDocumentServiceOptions = {
  /**
   * The ledger's service face (`@handijitcom/domain-party`'s `LedgerService`, data contract
   * §7.2), or a function that gives it. A final document that posts writes through it in the
   * same transaction; a document with an account and no ledger is refused (`LEDGER_MISSING`).
   */
  ledger?: LedgerService | (() => LedgerService);
  /** Who a document is issued to, for a draft that names an account and no party. */
  partyOf?: (accountId: string) => PartyInput | null;
  /**
   * The item sources by item type (kalem kaynağı, ön muhasebe Ö4): an engine registers its
   * products, variants, services. A line naming a registered type takes what it leaves out from
   * the source, and an item the source does not know is refused.
   */
  items?: Readonly<Record<string, ItemSource>>;
  /** Document types a sector package adds (`defineDocumentType`). */
  types?: readonly DocumentTypeDefinition[];
  /**
   * Types whose final documents post nothing to the ledger although the type posts: an engine
   * whose debt comes from its own records (ORTAK §17: a work order's lines are the debt, its
   * invoice is a document of that work and never adds the debt again). Their documents have no
   * movement and no open amount. Default none.
   */
  unpostedTypes?: readonly string[];
  /**
   * Whether a draft must be approved before it is final (the host asks `domain-approval`'s rules).
   * Default: never.
   */
  requiresApproval?: (document: CommercialDocument) => boolean;
  /** The program's words over `COMMERCIAL_DOCUMENT_TEXTS`. */
  texts?: CommercialDocumentTextOverrides;
  /** Told of every final write, inside its transaction (a throw undoes the write). */
  onEvent?: (event: CommercialDocumentEvent) => void;
};

/** The record stores of the module's synced tables (`@handijitcom/data`'s `createStore`). */
type DocumentStores = {
  series: Store;
  document: Store;
  line: Store;
  tax: Store;
  link: Store;
  event: Store;
  vehicle: Store;
  driver: Store;
};

/** What the parts of the service share. */
type Context = {
  data: DataContext;
  get: <T>(sql: string, ...params: SqlValue[]) => T | undefined;
  all: <T>(sql: string, ...params: SqlValue[]) => T[];
  run: (sql: string, ...params: SqlValue[]) => void;
  stores: DocumentStores;
  sequences: Sequences;
  texts: CommercialDocumentTexts;
  types: DocumentTypeRegistry;
  items: Readonly<Record<string, ItemSource>>;
  partyOf: ((accountId: string) => PartyInput | null) | null;
  requiresApproval: (document: CommercialDocument) => boolean;
  /** The ledger, or null when none is wired. */
  ledger: () => LedgerService | null;
  /** Whether a final document of this type posts (its type posts and the host keeps it on). */
  posts: (type: DocumentTypeDefinition) => boolean;
  emit: (event: CommercialDocumentEvent) => void;
  fail: (
    reason: CommercialDocumentRefusal,
    values?: Readonly<Record<string, string | number>>,
    fields?: readonly FieldIssue[],
    details?: Readonly<Record<string, unknown>>
  ) => never;
  type: (id: string) => DocumentTypeDefinition;
  documentRow: (id: string) => DocumentRow;
  linesOf: (documentId: string) => LineRow[];
};

/**
 * The shared part of the service over the host's data context: the record stores, the number
 * series, the texts, the document types, the ports and the readers of a document's rows.
 */
const createContext = (
  data: DataContext,
  options: CommercialDocumentServiceOptions
): Context => {
  const texts = mergeCommercialDocumentTexts(options.texts);
  const types = createTypeRegistry(options.types ?? []);
  for (const key of Object.keys(options.items ?? {}))
    if (!/^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/.test(key))
      throw new TypeError(
        `createCommercialDocumentService: an item source's key is "<package>.<entity>" (like "urun.variant"), received ${JSON.stringify(key)}`
      );
  // Prepared once per SQL text: the service's statements are a fixed set.
  const statements = new Map<string, SqlStatement>();
  const prepare = (sql: string): SqlStatement => {
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = data.db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };
  const get = <T>(sql: string, ...params: SqlValue[]): T | undefined =>
    prepare(sql).get(...params) as T | undefined;
  const all = <T>(sql: string, ...params: SqlValue[]): T[] =>
    prepare(sql).all(...params) as T[];
  const run = (sql: string, ...params: SqlValue[]): void => {
    prepare(sql).run(...params);
  };
  const store = (
    table: (typeof COMMERCIAL_DOCUMENT_TABLES)[keyof typeof COMMERCIAL_DOCUMENT_TABLES]
  ) => createStore<Row>(data, table);
  const stores: DocumentStores = {
    series: store(COMMERCIAL_DOCUMENT_TABLES.series),
    document: store(COMMERCIAL_DOCUMENT_TABLES.document),
    line: store(COMMERCIAL_DOCUMENT_TABLES.line),
    tax: store(COMMERCIAL_DOCUMENT_TABLES.tax),
    link: store(COMMERCIAL_DOCUMENT_TABLES.link),
    event: store(COMMERCIAL_DOCUMENT_TABLES.event),
    vehicle: store(COMMERCIAL_DOCUMENT_TABLES.vehicle),
    driver: store(COMMERCIAL_DOCUMENT_TABLES.driver),
  };

  const fail: Context["fail"] = (code, values = {}, fields = [], details) => {
    throw commercialDocumentError(texts, code, values, {
      fields,
      ...(details === undefined
        ? {}
        : { details: details as Readonly<Record<string, never>> }),
    });
  };

  const type = (id: string): DocumentTypeDefinition =>
    types.get(id) ?? fail("TYPE_UNKNOWN", { type: id });

  const documentRow = (id: string): DocumentRow =>
    get<DocumentRow>(
      "SELECT * FROM commercialdocument_document WHERE id = ? AND deleted_at IS NULL",
      id
    ) ?? fail("NOT_FOUND");

  const linesOf = (documentId: string): LineRow[] =>
    all<LineRow>(
      "SELECT * FROM commercialdocument_line WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
      documentId
    );

  const ledger = (): LedgerService | null => {
    const given = options.ledger;
    if (given === undefined) return null;
    return typeof given === "function" ? given() : given;
  };

  return {
    data,
    get,
    all,
    run,
    stores,
    sequences: createSequences(data),
    texts,
    types,
    items: options.items ?? {},
    partyOf: options.partyOf ?? null,
    requiresApproval: options.requiresApproval ?? (() => false),
    ledger,
    posts: (type) =>
      type.account !== "none" &&
      !(options.unpostedTypes ?? []).includes(type.id),
    emit: (event) => options.onEvent?.(event),
    fail,
    type,
    documentRow,
    linesOf,
  };
};

export { createContext };
export type { CommercialDocumentServiceOptions, DocumentStores, Context };
