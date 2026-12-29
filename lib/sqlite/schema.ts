import { searchText } from "@handijitcom/data";
import {
  COMMON_COLUMNS_SQL,
  liveUniqueIndexSql,
  migrateModule,
  moduleSchemaVersion,
  SEARCH_COLUMN_SQL,
} from "@handijitcom/data/sqlite";
import type {
  ModuleStep,
  SqlConnection,
  Transaction,
} from "@handijitcom/data/sqlite";

import { DOCUMENT_SEARCH_SQL } from "./search";
import { COMMERCIAL_DOCUMENT_TABLES } from "./tables";

const PCT = (column: string): string =>
  `${column} INTEGER CHECK (${column} IS NULL OR ${column} BETWEEN 0 AND 10000)`;
const AMOUNT = (column: string): string =>
  `${column} INTEGER NOT NULL DEFAULT 0`;
const BOOL = (column: string, value = 0): string =>
  `${column} INTEGER NOT NULL DEFAULT ${String(value)} CHECK (${column} IN (0, 1))`;
const DAY = (column: string, nullable = true): string =>
  `${column} TEXT${nullable ? "" : " NOT NULL"} CHECK (${column} IS NULL OR length(${column}) = 10)`;
const JSON_ARRAY = (column: string): string =>
  `${column} TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(${column}) AND json_type(${column}) = 'array')`;
const JSON_OF = (column: string, kind: "array" | "object"): string =>
  `${column} TEXT CHECK (${column} IS NULL OR (json_valid(${column}) AND json_type(${column}) = '${kind}'))`;

/** The kinds of `commercialdocument_event`. */
const EVENT_KINDS = [
  "cancelled",
  "closed",
  "reopened",
  "accepted",
  "rejected",
  "superseded",
  "considering",
  "lost",
  "option_discussed",
  "sent",
  "follow_up",
  "despatch_undelivered",
  "returned_to_preparer",
  "held",
  "released",
  "export_excluded",
]
  .map((kind) => `'${kind}'`)
  .join(", ");

/**
 * The module's tables (declared in `COMMERCIAL_DOCUMENT_TABLES`), in one step: the first
 * version. Main, ledger and document tables have the common columns: a UUIDv7 `id`, `version`,
 * ISO 8601 `created_at` and `updated_at`, and `deleted_at`. Amounts are whole minor units of the
 * document's currency, quantities `Qty4`, prices `Price4`, percentages `Pct2`, the rate `Rate6`.
 *
 * - `commercialdocument_series`: the prefix (three capital letters or digits) is unique among
 *   live series.
 * - `commercialdocument_document` (class B): a draft until `finalized_at`, then it never changes;
 *   a number is unique within its series and revision among live documents. It refers to
 *   `@handijitcom/domain-party`'s account and the movement it posts (`party_account`,
 *   `party_movement`). `lines_version` counts the writes of a draft's lines, so a change of the
 *   lines alone moves the document's `version` (the optimistic lock covers the lines).
 * - `commercialdocument_line`: the document's parts (`ON DELETE CASCADE`, only ever by disposal).
 * - `commercialdocument_tax`, `_link`, `_event`: ledgers added to when a document is final, then
 *   by what happens to it; one cancellation per document.
 * - `commercialdocument_vehicle`, `_driver`: the vehicle and driver cards of a dispatch; a plate
 *   (`plate_key`, its folded form) and a TCKN are unique among live cards.
 * - `commercialdocument_line_progress`: derived, rebuilt from the final lines.
 * - `commercialdocument_document_fts`, `commercialdocument_search_row`: the full-text index of the
 *   documents and its integer keys (`search.ts`), kept by triggers.
 */
const COMMERCIAL_DOCUMENT_SCHEMA_SQL = `
CREATE TABLE commercialdocument_series (
  ${COMMON_COLUMNS_SQL},
  prefix TEXT NOT NULL CHECK (length(prefix) = 3),
  name TEXT NOT NULL,
  document_type TEXT NOT NULL,
  edocument_type TEXT,
  channel TEXT,
  scope_id TEXT,
  node_id TEXT NOT NULL CHECK (length(node_id) = 36),
  ${BOOL("is_default")},
  ${BOOL("is_active", 1)},
  ${SEARCH_COLUMN_SQL}
);
${liveUniqueIndexSql("commercialdocument_series_prefix_idx", "commercialdocument_series", ["prefix"])};
CREATE INDEX commercialdocument_series_type_idx ON commercialdocument_series (document_type, node_id)
  WHERE deleted_at IS NULL;

CREATE TABLE commercialdocument_document (
  ${COMMON_COLUMNS_SQL},
  type TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('sales', 'purchase')),
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending_approval', 'approved', 'final')),
  series_id TEXT REFERENCES commercialdocument_series (id),
  number TEXT CHECK (number IS NULL OR length(number) BETWEEN 1 AND 40),
  revision_no INTEGER NOT NULL DEFAULT 0 CHECK (revision_no >= 0),
  revision_of TEXT REFERENCES commercialdocument_document (id),
  ${DAY("date", false)},
  time TEXT CHECK (time IS NULL OR length(time) = 5),
  ${DAY("due_date")},
  account_id TEXT REFERENCES party_account (id),
  party_name TEXT,
  party_tax_number TEXT,
  party_tax_office TEXT,
  party_address TEXT,
  party_district TEXT,
  party_city TEXT,
  party_country TEXT,
  party_postal_code TEXT,
  party_email TEXT,
  party_phone TEXT,
  currency TEXT NOT NULL CHECK (length(currency) BETWEEN 3 AND 8),
  rate INTEGER CHECK (rate IS NULL OR rate > 0),
  ${DAY("rate_date")},
  ${BOOL("prices_include_vat")},
  vat_rounding TEXT NOT NULL DEFAULT 'line' CHECK (vat_rounding IN ('line', 'rateTotal')),
  discount_amount INTEGER CHECK (discount_amount IS NULL OR discount_amount >= 0),
  ${PCT("discount_rate")},
  invoice_kind TEXT,
  scenario TEXT,
  ${DAY("valid_until")},
  ${DAY("delivery_date")},
  delivery_terms TEXT,
  payment_method TEXT,
  channel TEXT,
  channel_order_no TEXT,
  ${JSON_OF("shipment_json", "object")},
  scope_id TEXT,
  origin_type TEXT,
  origin_id TEXT,
  external_ref TEXT,
  note TEXT,
  ${AMOUNT("line_total")},
  ${AMOUNT("discount_total")},
  ${AMOUNT("document_discount")},
  ${AMOUNT("subtotal")},
  ${AMOUNT("otv_total")},
  ${AMOUNT("other_tax_total")},
  ${AMOUNT("vat_total")},
  ${AMOUNT("withholding_total")},
  ${AMOUNT("stopaj_total")},
  ${AMOUNT("grand_total")},
  ${AMOUNT("payable_amount")},
  subtotal_base INTEGER,
  otv_total_base INTEGER,
  other_tax_total_base INTEGER,
  vat_total_base INTEGER,
  withholding_total_base INTEGER,
  stopaj_total_base INTEGER,
  grand_total_base INTEGER,
  payable_base INTEGER,
  movement_id TEXT REFERENCES party_movement (id),
  finalized_at TEXT,
  created_by TEXT,
  ${JSON_OF("internet_sale_json", "object")},
  template_id TEXT,
  hold_reason TEXT,
  ${JSON_OF("fix_issues_json", "array")},
  ${JSON_OF("options_json", "array")},
  selected_option TEXT,
  lines_version INTEGER NOT NULL DEFAULT 0 CHECK (lines_version >= 0),
  ${SEARCH_COLUMN_SQL},
  CHECK ((origin_type IS NULL) = (origin_id IS NULL)),
  CHECK (discount_amount IS NULL OR discount_rate IS NULL),
  CHECK ((finalized_at IS NULL) = (status <> 'final'))
);
CREATE UNIQUE INDEX commercialdocument_document_number_idx
  ON commercialdocument_document (series_id, number, revision_no)
  WHERE deleted_at IS NULL AND number IS NOT NULL;
CREATE UNIQUE INDEX commercialdocument_document_owner_number_idx
  ON commercialdocument_document (type, number)
  WHERE deleted_at IS NULL AND number IS NOT NULL AND series_id IS NULL;
CREATE INDEX commercialdocument_document_type_idx ON commercialdocument_document (type, date)
  WHERE deleted_at IS NULL;
CREATE INDEX commercialdocument_document_account_idx ON commercialdocument_document (account_id, date)
  WHERE deleted_at IS NULL;
CREATE INDEX commercialdocument_document_origin_idx ON commercialdocument_document (origin_type, origin_id)
  WHERE deleted_at IS NULL AND origin_id IS NOT NULL;
CREATE INDEX commercialdocument_document_revision_idx ON commercialdocument_document (revision_of)
  WHERE revision_of IS NOT NULL;
CREATE INDEX commercialdocument_document_hold_idx ON commercialdocument_document (hold_reason)
  WHERE deleted_at IS NULL AND hold_reason IS NOT NULL;

CREATE TABLE commercialdocument_line (
  ${COMMON_COLUMNS_SQL},
  document_id TEXT NOT NULL REFERENCES commercialdocument_document (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  item_type TEXT,
  item_id TEXT,
  item_code TEXT,
  description TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  unit_code TEXT,
  unit_price INTEGER NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  ${PCT("discount1_rate")},
  ${PCT("discount2_rate")},
  ${PCT("discount3_rate")},
  ${AMOUNT("discount_amount")},
  vat_rate INTEGER NOT NULL DEFAULT 0 CHECK (vat_rate BETWEEN 0 AND 10000),
  exemption_code TEXT,
  otv_kind TEXT CHECK (otv_kind IS NULL OR otv_kind IN ('percent', 'fixed')),
  otv_rate INTEGER CHECK (otv_rate IS NULL OR otv_rate >= 0),
  otv_per_unit INTEGER CHECK (otv_per_unit IS NULL OR otv_per_unit >= 0),
  otv_code TEXT,
  withholding_code TEXT,
  withholding_numerator INTEGER CHECK (withholding_numerator IS NULL OR withholding_numerator >= 0),
  withholding_denominator INTEGER CHECK (withholding_denominator IS NULL OR withholding_denominator >= 1),
  ${PCT("stopaj_rate")},
  stopaj_code TEXT,
  ${JSON_ARRAY("other_taxes_json")},
  ${BOOL("tracks_stock")},
  warehouse_type TEXT,
  warehouse_id TEXT,
  source_line_id TEXT REFERENCES commercialdocument_line (id),
  ${DAY("delivery_date")},
  lot_code TEXT,
  ${JSON_ARRAY("serial_numbers_json")},
  origin_type TEXT,
  origin_id TEXT,
  note TEXT,
  cost_center_id TEXT,
  project_id TEXT,
  inclusion TEXT NOT NULL DEFAULT 'included' CHECK (inclusion IN ('included', 'excluded')),
  option_key TEXT,
  ${AMOUNT("gross_amount")},
  ${AMOUNT("line_discount")},
  ${AMOUNT("allocated_discount")},
  ${AMOUNT("base_amount")},
  ${AMOUNT("otv_amount")},
  ${AMOUNT("other_tax_amount")},
  ${AMOUNT("vat_amount")},
  ${AMOUNT("withholding_amount")},
  ${AMOUNT("stopaj_amount")},
  ${AMOUNT("line_total")},
  ${AMOUNT("payable_amount")},
  finalized_at TEXT,
  ${SEARCH_COLUMN_SQL},
  CHECK ((item_type IS NULL) = (item_id IS NULL)),
  CHECK ((warehouse_type IS NULL) = (warehouse_id IS NULL)),
  CHECK ((origin_type IS NULL) = (origin_id IS NULL))
);
CREATE INDEX commercialdocument_line_document_idx ON commercialdocument_line (document_id, position)
  WHERE deleted_at IS NULL;
CREATE INDEX commercialdocument_line_source_idx ON commercialdocument_line (source_line_id)
  WHERE source_line_id IS NOT NULL;
CREATE INDEX commercialdocument_line_item_idx ON commercialdocument_line (item_type, item_id)
  WHERE item_id IS NOT NULL;
CREATE INDEX commercialdocument_line_origin_idx ON commercialdocument_line (origin_type, origin_id)
  WHERE deleted_at IS NULL AND origin_id IS NOT NULL;

CREATE TABLE commercialdocument_tax (
  ${COMMON_COLUMNS_SQL},
  document_id TEXT NOT NULL REFERENCES commercialdocument_document (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  tax_type TEXT NOT NULL CHECK (tax_type IN ('kdv', 'otv', 'diger', 'tevkifat', 'stopaj')),
  code TEXT,
  tax_rate INTEGER CHECK (tax_rate IS NULL OR tax_rate >= 0),
  numerator INTEGER,
  denominator INTEGER,
  exemption_code TEXT,
  ${AMOUNT("base_amount")},
  ${AMOUNT("amount")},
  ${AMOUNT("adjustment")}
);
CREATE INDEX commercialdocument_tax_document_idx ON commercialdocument_tax (document_id, position);

CREATE TABLE commercialdocument_link (
  ${COMMON_COLUMNS_SQL},
  source_id TEXT NOT NULL REFERENCES commercialdocument_document (id),
  target_id TEXT NOT NULL REFERENCES commercialdocument_document (id),
  kind TEXT NOT NULL CHECK (kind IN ('conversion', 'return', 'revision', 'reference')),
  created_by TEXT,
  CHECK (source_id <> target_id)
);
CREATE UNIQUE INDEX commercialdocument_link_pair_idx ON commercialdocument_link (source_id, target_id, kind);
CREATE INDEX commercialdocument_link_target_idx ON commercialdocument_link (target_id);

CREATE TABLE commercialdocument_event (
  ${COMMON_COLUMNS_SQL},
  document_id TEXT NOT NULL REFERENCES commercialdocument_document (id),
  kind TEXT NOT NULL CHECK (kind IN (${EVENT_KINDS})),
  reason TEXT,
  ${DAY("date")},
  created_by TEXT,
  line_id TEXT REFERENCES commercialdocument_line (id),
  quantity INTEGER CHECK (quantity IS NULL OR quantity > 0),
  option_key TEXT,
  value TEXT,
  event_key TEXT,
  CHECK ((kind = 'despatch_undelivered') = (line_id IS NOT NULL)),
  CHECK ((kind = 'despatch_undelivered') = (quantity IS NOT NULL))
);
CREATE INDEX commercialdocument_event_document_idx ON commercialdocument_event (document_id, created_at);
CREATE UNIQUE INDEX commercialdocument_event_once_idx ON commercialdocument_event (document_id, kind)
  WHERE kind IN ('cancelled', 'superseded', 'accepted', 'rejected', 'lost', 'export_excluded');
CREATE UNIQUE INDEX commercialdocument_event_key_idx ON commercialdocument_event (document_id, kind, event_key)
  WHERE event_key IS NOT NULL;
CREATE UNIQUE INDEX commercialdocument_event_option_idx ON commercialdocument_event (document_id, option_key)
  WHERE kind = 'option_discussed';
CREATE INDEX commercialdocument_event_line_idx ON commercialdocument_event (line_id) WHERE line_id IS NOT NULL;

CREATE TABLE commercialdocument_vehicle (
  ${COMMON_COLUMNS_SQL},
  plate TEXT NOT NULL CHECK (length(plate) BETWEEN 1 AND 20),
  plate_key TEXT NOT NULL,
  ${SEARCH_COLUMN_SQL}
);
${liveUniqueIndexSql("commercialdocument_vehicle_plate_idx", "commercialdocument_vehicle", ["plate_key"])};

CREATE TABLE commercialdocument_driver (
  ${COMMON_COLUMNS_SQL},
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  name_sort TEXT NOT NULL,
  tckn TEXT NOT NULL CHECK (length(tckn) = 11),
  ${SEARCH_COLUMN_SQL}
);
${liveUniqueIndexSql("commercialdocument_driver_tckn_idx", "commercialdocument_driver", ["tckn"])};

CREATE TABLE commercialdocument_line_progress (
  line_id TEXT PRIMARY KEY REFERENCES commercialdocument_line (id) ON DELETE CASCADE,
  delivered_quantity INTEGER NOT NULL DEFAULT 0,
  invoiced_quantity INTEGER NOT NULL DEFAULT 0,
  returned_quantity INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * Step 2: the e-document issued for a final invoice (on GİB's portal or through an integrator),
 * recorded by the user so the program's invoice is matched to it: its 16-character number and
 * its ETTN. Bond columns of the document: written after it is final, never by a draft.
 */
const E_DOCUMENT_STEP = `
ALTER TABLE commercialdocument_document ADD COLUMN edocument_number TEXT
  CHECK (edocument_number IS NULL OR length(edocument_number) = 16);
ALTER TABLE commercialdocument_document ADD COLUMN edocument_uuid TEXT
  CHECK (edocument_uuid IS NULL OR length(edocument_uuid) = 36);
`;

/**
 * Step 3: a line's special VAT base (özel matrah), without VAT; NULL for a line whose VAT is on
 * its whole amount.
 */
const SPECIAL_BASE_STEP = `
ALTER TABLE commercialdocument_line ADD COLUMN special_vat_base INTEGER
  CHECK (special_vat_base IS NULL OR special_vat_base >= 0);
`;

/** Step 4: what a line's price was worked out from, the program's own; NULL for none. */
const PRICE_BASIS_STEP = `
ALTER TABLE commercialdocument_line ADD COLUMN ${JSON_OF("price_basis_json", "object")};
`;

/**
 * Step 5: the number of the printed form a final document was written on, a bond column like the
 * e-document's; and an index over the day, for a list of every type newest first.
 */
const FORM_NUMBER_STEP = `
ALTER TABLE commercialdocument_document ADD COLUMN form_number TEXT
  CHECK (form_number IS NULL OR length(form_number) BETWEEN 1 AND 40);
CREATE INDEX commercialdocument_document_date_idx ON commercialdocument_document (date, number)
  WHERE deleted_at IS NULL;
`;

/** Step 6: a document is found by the other side's number too (`external_ref`). */
const searchByExternalRef: ModuleStep = (db) => {
  const write = db.prepare(
    `UPDATE commercialdocument_document SET search = trim(search || ' ' || ?) WHERE id = ?`
  );
  const rows = db
    .prepare(
      `SELECT id, external_ref FROM commercialdocument_document WHERE external_ref IS NOT NULL`
    )
    .all() as { id: string; external_ref: string }[];
  for (const { external_ref: reference, id } of rows)
    write.run(searchText(reference), id);
};

/** Step 8: the day a final order's goods are now to be delivered, a bond column. */
const AGREED_DELIVERY_STEP = `
ALTER TABLE commercialdocument_document ADD COLUMN ${DAY("agreed_delivery_date")};
`;

/** Step 9: the supplier's VAT where it is not the one worked out, a rate each; NULL for none. */
const VAT_CORRECTIONS_STEP = `
ALTER TABLE commercialdocument_document ADD COLUMN ${JSON_OF("vat_corrections_json", "array")};
`;

/** Step 10: a quote whose decision was taken back is decided again, so a decision may come twice. */
const DECIDED_AGAIN_STEP = `
DROP INDEX commercialdocument_event_once_idx;
CREATE UNIQUE INDEX commercialdocument_event_once_idx ON commercialdocument_event (document_id, kind)
  WHERE kind IN ('cancelled', 'superseded', 'export_excluded');
`;

/**
 * Step 11: what of a line's discount its source document gave on its whole, with its rate and whose it
 * is; a draft that leaves it out; and a final order's discount as changed since, a bond column with
 * the amounts it makes. What was issued before stays as it was printed.
 */
const CARRIED_DISCOUNT_STEP = `
ALTER TABLE commercialdocument_line ADD COLUMN carried_discount INTEGER NOT NULL DEFAULT 0
  CHECK (carried_discount >= 0);
ALTER TABLE commercialdocument_line ADD COLUMN ${PCT("carried_discount_rate")};
ALTER TABLE commercialdocument_line ADD COLUMN carried_discount_from TEXT;
ALTER TABLE commercialdocument_document ADD COLUMN ${BOOL("drops_carried_discount")};
ALTER TABLE commercialdocument_document ADD COLUMN ${JSON_OF("agreed_discount_json", "object")};
`;

/** The steps, in order: step `n` takes the tables from version `n - 1` to `n`. */
const COMMERCIAL_DOCUMENT_SCHEMA_STEPS: readonly ModuleStep[] = Object.freeze([
  COMMERCIAL_DOCUMENT_SCHEMA_SQL,
  E_DOCUMENT_STEP,
  SPECIAL_BASE_STEP,
  PRICE_BASIS_STEP,
  FORM_NUMBER_STEP,
  searchByExternalRef,
  // Step 7: the full-text index of the documents.
  DOCUMENT_SEARCH_SQL,
  AGREED_DELIVERY_STEP,
  VAT_CORRECTIONS_STEP,
  DECIDED_AGAIN_STEP,
  CARRIED_DISCOUNT_STEP,
]);

/** The version this package's service expects. */
const COMMERCIAL_DOCUMENT_SCHEMA_VERSION =
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS.length;

/** Options of `migrateCommercialDocumentSchema`. */
type MigrateCommercialDocumentOptions = {
  /** The host's transaction helper; default savepoints, which nest in the host's transaction. */
  transaction?: Transaction;
};

/**
 * Brings the module's tables to `COMMERCIAL_DOCUMENT_SCHEMA_VERSION` with `@handijitcom/data`'s
 * module migration (`migrateModule`, version in `commercialdocument_schema`), inside one
 * transaction. Idempotent. Call it from a step of the host's migration chain after
 * `migrateDataTables` and `@handijitcom/domain-party`'s `migratePartySchema`, never on its own
 * at start-up. A database newer than this package throws data's `SchemaTooNewError` instead of
 * being changed.
 */
const migrateCommercialDocumentSchema = (
  db: SqlConnection,
  { transaction }: MigrateCommercialDocumentOptions = {}
): { from: number; to: number } =>
  migrateModule(db, {
    name: "commercialdocument",
    steps: COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
    ...(transaction === undefined ? {} : { transaction }),
  });

/**
 * The module as an engine's migration chain takes it (`@handijitcom/engine-kit`'s
 * `defineEngineModule`): its name, layer, tables and steps, after `party` (its account and
 * movement references).
 */
const COMMERCIAL_DOCUMENT_MODULE = Object.freeze({
  name: "commercialdocument",
  layer: "domain",
  tables: Object.freeze(Object.values(COMMERCIAL_DOCUMENT_TABLES)),
  steps: COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  after: Object.freeze(["party"]),
} as const);

/** The version of the module's tables in `db` (0: none). Reads only. */
const commercialDocumentSchemaVersion = (db: SqlConnection): number =>
  moduleSchemaVersion(db, "commercialdocument");

export {
  COMMERCIAL_DOCUMENT_MODULE,
  COMMERCIAL_DOCUMENT_SCHEMA_SQL,
  COMMERCIAL_DOCUMENT_SCHEMA_STEPS,
  COMMERCIAL_DOCUMENT_SCHEMA_VERSION,
  commercialDocumentSchemaVersion,
  migrateCommercialDocumentSchema,
};
export type { MigrateCommercialDocumentOptions };
