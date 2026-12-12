import type { FieldIssue } from "@handijitcom/data";
import { readNode } from "@handijitcom/data/sqlite";
import type { NodeRecord } from "@handijitcom/data/sqlite";
import {
  formatDocumentNumber,
  isSeriesPrefix,
  MAX_RUNNING_NUMBER,
} from "@handijitcom/domain-commercial-document";
import type {
  Numbering,
  Series,
  SeriesInput,
} from "@handijitcom/domain-commercial-document";

import type { Context } from "./context";
import { numberSql } from "./read";
import type { SeriesRow } from "./rows";
import { toSeries } from "./rows";

// Number series (numara_serisi, catalog Ç26): the policy is this package's, the running number
// `@handijitcom/data`'s series (`belge.<series id>.<year>`). A series is bound to the node that
// made it (data contract §11.5): only that node gives its numbers, so two branches never give
// the same one; the node's number prefix, when it has one, starts the series' prefix.

const NUMBERINGS: ReadonlySet<string> = new Set<Numbering>([
  "local",
  "integrator",
]);

/** A live series by id, refused when there is none. */
const findSeries = (ctx: Context, id: string): SeriesRow =>
  ctx.get<SeriesRow>(
    "SELECT * FROM commercialdocument_series WHERE id = ? AND deleted_at IS NULL",
    id
  ) ?? ctx.fail("SERIES_NOT_FOUND");

/**
 * The highest running number given with a series' prefix in a year (0 for none): its own and
 * the integrator's written with it (`assignNumber`), never given again when it numbers locally.
 */
const highestGiven = (
  ctx: Context,
  series: SeriesRow,
  year: number
): number => {
  const pattern = `${series.prefix}${String(year)}%`;
  const { number } = ctx.get<{ number: string | null }>(
    `SELECT MAX(number) AS number FROM (SELECT number FROM commercialdocument_document WHERE series_id = ?
      AND number LIKE ? AND revision_no = 0 UNION ALL SELECT number FROM commercialdocument_event
      WHERE kind = 'number_assigned' AND number LIKE ?)`,
    series.id,
    pattern,
    pattern
  ) as { number: string | null };
  return number === null ? 0 : Number(number.slice(7));
};

/** The node's number prefix (`data_node.number_prefix`), "" when it has none. */
const nodePrefixOf = (ctx: Context): string =>
  // The data context made the node when it opened the file.
  (readNode(ctx.data.db) as NodeRecord).numberPrefix;

/** The refusals of a series' fields. */
const checkSeries = (
  ctx: Context,
  input: Partial<SeriesInput>,
  id: string | null
): void => {
  const { validation } = ctx.texts;
  const fields: FieldIssue[] = [];
  if (input.prefix !== undefined && !isSeriesPrefix(input.prefix))
    fields.push({ field: "prefix", message: validation.prefix });
  if (input.name !== undefined && input.name.trim() === "")
    fields.push({ field: "name", message: validation.required });
  if (input.numbering !== undefined && !NUMBERINGS.has(input.numbering))
    fields.push({ field: "numbering", message: validation.numbering });
  if (fields.length > 0) ctx.fail("INVALID_INPUT", {}, fields);
  const type =
    input.documentType === undefined ? null : ctx.type(input.documentType);
  if (type?.numberedBy === "owner")
    ctx.fail("SERIES_NOT_USED", {
      type: ctx.texts.types[type.id] ?? type.label,
    });
  if (input.prefix !== undefined) {
    const nodePrefix = nodePrefixOf(ctx);
    if (nodePrefix !== "" && !input.prefix.startsWith(nodePrefix))
      ctx.fail("NODE_PREFIX_MISMATCH", { nodePrefix });
    const taken = ctx.get<{ id: string }>(
      "SELECT id FROM commercialdocument_series WHERE prefix = ? AND deleted_at IS NULL",
      input.prefix
    );
    if (taken !== undefined && taken.id !== id)
      ctx.fail("SERIES_PREFIX_TAKEN", { prefix: input.prefix });
  }
};

/** A default series is the only default of its type on its node: the others lose the mark. */
const clearOtherDefaults = (ctx: Context, row: SeriesRow): void => {
  if (row.is_default !== 1) return;
  for (const other of ctx.all<SeriesRow>(
    `SELECT * FROM commercialdocument_series WHERE document_type = ? AND node_id = ? AND is_default = 1
       AND id <> ? AND deleted_at IS NULL`,
    row.document_type,
    row.node_id,
    row.id
  ))
    ctx.stores.series.update(other.id, other.version, { is_default: 0 });
};

const valuesOf = (input: Partial<SeriesInput>): Record<string, unknown> => ({
  ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  ...(input.name === undefined ? {} : { name: input.name.trim() }),
  ...(input.documentType === undefined
    ? {}
    : { document_type: input.documentType }),
  ...(input.numbering === undefined ? {} : { numbering: input.numbering }),
  ...(input.eDocumentType === undefined
    ? {}
    : { edocument_type: input.eDocumentType }),
  ...(input.channel === undefined ? {} : { channel: input.channel }),
  ...(input.scopeId === undefined ? {} : { scope_id: input.scopeId }),
  ...(input.isDefault === undefined
    ? {}
    : { is_default: input.isDefault ? 1 : 0 }),
  ...(input.isActive === undefined
    ? {}
    : { is_active: input.isActive ? 1 : 0 }),
});

/** The number series of the service. */
type SeriesApi = {
  /** A new series, bound to this node. */
  readonly create: (input: SeriesInput) => Series;
  /**
   * Changes a series; its prefix stays once a final document carries a number of it (an
   * integrator series' is put right while its documents wait for their numbers), its type once
   * a final document is bound to it.
   */
  readonly update: (
    id: string,
    version: number,
    patch: Partial<SeriesInput>
  ) => Series;
  /** Soft-deletes a series no final document is numbered from. */
  readonly remove: (id: string, version: number) => void;
  readonly get: (id: string) => Series | null;
  readonly list: (filter?: { documentType?: string }) => Series[];
  /** Binds the series to this node (after a restore that renewed the node, or a move). */
  readonly takeOver: (id: string, version: number) => Series;
  /** The number the series' next final document of a year gets (reads only). */
  readonly peekNext: (id: string, year: number) => string;
};

/** The series API of the service. */
const createSeriesApi = (ctx: Context): SeriesApi => {
  const save = (row: Readonly<Record<string, unknown>>): Series => {
    const saved = findSeries(ctx, row.id as string);
    clearOtherDefaults(ctx, saved);
    return toSeries(saved);
  };
  return {
    /** A new series, bound to this node. */
    create: (input: SeriesInput): Series =>
      ctx.data.transaction(() => {
        checkSeries(ctx, input, null);
        return save(
          ctx.stores.series.insert({
            prefix: input.prefix,
            name: input.name.trim(),
            document_type: input.documentType,
            numbering: input.numbering ?? "local",
            edocument_type: input.eDocumentType ?? null,
            channel: input.channel ?? null,
            scope_id: input.scopeId ?? null,
            node_id: ctx.data.nodeId,
            is_default: input.isDefault === true ? 1 : 0,
            is_active: input.isActive === false ? 0 : 1,
          })
        );
      }),
    /** Changes a series under the optimistic lock (what stays: `SeriesApi.update`). */
    update: (
      id: string,
      version: number,
      patch: Partial<SeriesInput>
    ): Series =>
      ctx.data.transaction(() => {
        const row = findSeries(ctx, id);
        checkSeries(ctx, patch, id);
        if (
          patch.prefix !== undefined &&
          patch.prefix !== row.prefix &&
          numberedFrom(ctx, id)
        )
          ctx.fail("SERIES_IN_USE", { prefix: row.prefix });
        if (
          patch.documentType !== undefined &&
          patch.documentType !== row.document_type &&
          usedBy(ctx, id)
        )
          ctx.fail("SERIES_IN_USE", { prefix: row.prefix });
        return save(ctx.stores.series.update(id, version, valuesOf(patch)));
      }),
    /** Soft-deletes a series no document is numbered from. */
    remove: (id: string, version: number): void => {
      ctx.data.transaction(() => {
        const row = findSeries(ctx, id);
        if (usedBy(ctx, id)) ctx.fail("SERIES_IN_USE", { prefix: row.prefix });
        ctx.stores.series.remove(id, version);
      });
    },
    get: (id: string): Series | null => {
      const row = ctx.get<SeriesRow>(
        "SELECT * FROM commercialdocument_series WHERE id = ? AND deleted_at IS NULL",
        id
      );
      return row === undefined ? null : toSeries(row);
    },
    /** The live series, of a type when asked, by prefix. */
    list: (filter: { documentType?: string } = {}): Series[] =>
      ctx
        .all<SeriesRow>(
          `SELECT * FROM commercialdocument_series WHERE deleted_at IS NULL
             AND (? IS NULL OR document_type = ?) ORDER BY prefix`,
          filter.documentType ?? null,
          filter.documentType ?? null
        )
        .map(toSeries),
    /**
     * Binds a series to this node (after a restore that renewed the node, or a move): from now on
     * only this node gives its numbers, never below one already given.
     */
    takeOver: (id: string, version: number): Series =>
      ctx.data.transaction(() =>
        save(
          ctx.stores.series.update(id, version, { node_id: ctx.data.nodeId })
        )
      ),
    /** The number the series' next final document of a year gets (reads only). */
    peekNext: (id: string, year: number): string => {
      const row = findSeries(ctx, id);
      const given = Math.max(
        ctx.sequences.peek(`commercialdocument.${id}.${String(year)}`),
        highestGiven(ctx, row, year)
      );
      return formatDocumentNumber(
        row.prefix,
        year,
        Math.min(given + 1, MAX_RUNNING_NUMBER)
      );
    },
  };
};

/** Whether any document is numbered from (or bound to) the series. */
const usedBy = (ctx: Context, id: string): boolean =>
  ctx.get<{ one: number }>(
    "SELECT 1 AS one FROM commercialdocument_document WHERE series_id = ? AND status = 'final' LIMIT 1",
    id
  ) !== undefined;

/**
 * Whether a final document carries a number of the series: until then an integrator series'
 * prefix may be put right (to the integrator account's, whose numbers `assignNumber` refuses).
 */
const numberedFrom = (ctx: Context, id: string): boolean =>
  ctx.get<{ one: number }>(
    `SELECT 1 AS one FROM commercialdocument_document d WHERE d.series_id = ? AND d.status = 'final'
       AND ${numberSql("d")} IS NOT NULL LIMIT 1`,
    id
  ) !== undefined;

export { createSeriesApi, findSeries, highestGiven, nodePrefixOf };
export type { SeriesApi };
