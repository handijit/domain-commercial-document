import { searchWords, uniqueKey } from "@handijitcom/data";
import type { Row } from "@handijitcom/data";
import type { SqlValue, Store } from "@handijitcom/data/sqlite";
import type { Driver, Vehicle } from "@handijitcom/domain-commercial-document";
import { isLicensePlate, isTckn, sortKeyTr } from "@handijitcom/tr";

import type { Context } from "./context";
import type { CommercialDocumentRefusal } from "@handijitcom/domain-commercial-document";

// The vehicle and driver cards of a dispatch (e-İrsaliye: the plate it is driven under and the
// driver's name and TCKN), kept here because two engines send dispatches (bookkeeping §11 K10).
// A dispatch's shipment copies the plate and the driver as they were (`sevk_bilgisi`).

/** What a card list takes: folded words matched at the start of the card's words, a page. */
type CardQuery = {
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
};

/** The cards of one kind: create, change, soft-delete, bring back, read, list. */
type CardApi<Card, Input> = {
  readonly create: (input: Input) => Card;
  readonly update: (id: string, version: number, patch: Partial<Input>) => Card;
  readonly remove: (id: string, version: number) => void;
  readonly restore: (id: string, version: number) => Card;
  readonly get: (id: string) => Card | null;
  readonly list: (query?: CardQuery) => { rows: Card[]; total: number };
};

/** The vehicle cards, and one by its plate however it is spaced. */
type VehicleApi = CardApi<Vehicle, { plate: string }> & {
  readonly findByPlate: (plate: string) => Vehicle | null;
};

/** The driver cards, and one by its TCKN. */
type DriverApi = CardApi<Driver, { name: string; tckn: string }> & {
  readonly findByTckn: (tckn: string) => Driver | null;
};

/**
 * A civil Turkish plate written one way: its province, letters and digits upper case and
 * apart (`34abc123` → `34 ABC 123`); null for what is not a plate's shape.
 */
const formatPlate = (value: string): string | null => {
  if (!isLicensePlate(value)) return null;
  const [, province, letters, digits] = /^(\d{2})([A-Z]+)(\d+)$/.exec(
    value.replace(/\s+/g, "").toLocaleUpperCase("en")
  ) as RegExpExecArray;
  return `${String(province)} ${String(letters)} ${String(digits)}`;
};

/** The shared part of a card kind over its store and table. */
const cardApi = <Card, Input extends Record<string, string>>(
  ctx: Context,
  {
    store,
    table,
    order,
    notFound,
    values,
    toCard,
  }: {
    store: Store;
    table: string;
    order: string;
    notFound: CommercialDocumentRefusal;
    /** The row's values of a whole input, checked; `id` is the card's when it is changed. */
    values: (input: Input, id: string | null) => Record<string, string>;
    toCard: (row: Row) => Card;
  }
): CardApi<Card, Input> => {
  const read = (id: string): Row | undefined =>
    ctx.get<Row>(
      `SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`,
      id
    );
  const live = (id: string): Row => read(id) ?? ctx.fail(notFound);
  return {
    create: (input) =>
      ctx.data.transaction(() =>
        toCard(store.insert(values(input, null)) as Row)
      ),
    update: (id, version, patch) =>
      ctx.data.transaction(() => {
        const row = live(id);
        const input = { ...toCard(row), ...patch } as unknown as Input;
        return toCard(store.update(id, version, values(input, id)) as Row);
      }),
    remove: (id, version) => {
      ctx.data.transaction(() => {
        live(id);
        store.remove(id, version);
      });
    },
    restore: (id, version) =>
      ctx.data.transaction(() => {
        const row =
          ctx.get<Row>(`SELECT * FROM ${table} WHERE id = ?`, id) ??
          ctx.fail(notFound);
        // A card brought back must still be the only live one of its key.
        values(toCard(row) as unknown as Input, id);
        return toCard(store.restore(id, version) as Row);
      }),
    get: (id) => {
      const row = read(id);
      return row === undefined ? null : toCard(row);
    },
    list: (query = {}) => {
      const where = ["deleted_at IS NULL"];
      const params: SqlValue[] = [];
      for (const word of searchWords(query.search ?? "", 8)) {
        where.push("(' ' || search) LIKE ?");
        params.push(`% ${word}%`);
      }
      const rows = ctx.all<Row>(
        `SELECT * FROM ${table} WHERE ${where.join(" AND ")} ORDER BY ${order}, id`,
        ...params
      );
      const offset = Math.max(0, query.offset ?? 0);
      const limit = Math.max(0, query.limit ?? 200);
      return {
        rows: rows.slice(offset, offset + limit).map(toCard),
        total: rows.length,
      };
    },
  };
};

const invalid = (ctx: Context, field: string, message: string): never =>
  ctx.fail("INVALID_INPUT", {}, [{ field, message }]);

/** The vehicle cards (`commercialdocument_vehicle`). */
const createVehicleApi = (ctx: Context): VehicleApi => {
  const byKey = (key: string): Row | undefined =>
    ctx.get<Row>(
      "SELECT * FROM commercialdocument_vehicle WHERE plate_key = ? AND deleted_at IS NULL",
      key
    );
  const toCard = (row: Row): Vehicle => ({
    id: row.id as string,
    version: row.version as number,
    plate: row.plate as string,
  });
  const api = cardApi<Vehicle, { plate: string }>(ctx, {
    store: ctx.stores.vehicle,
    table: "commercialdocument_vehicle",
    order: "plate_key",
    notFound: "VEHICLE_NOT_FOUND",
    values: ({ plate }, id) => {
      const formatted =
        formatPlate(String(plate)) ??
        invalid(ctx, "plate", ctx.texts.validation.plate);
      const key = uniqueKey(formatted);
      const taken = byKey(key);
      if (taken !== undefined && taken.id !== id)
        ctx.fail("VEHICLE_PLATE_TAKEN", { plate: formatted });
      return { plate: formatted, plate_key: key };
    },
    toCard,
  });
  return {
    ...api,
    findByPlate: (plate) => {
      const formatted = formatPlate(plate);
      const row = formatted === null ? undefined : byKey(uniqueKey(formatted));
      return row === undefined ? null : toCard(row);
    },
  };
};

/** The driver cards (`commercialdocument_driver`). */
const createDriverApi = (ctx: Context): DriverApi => {
  const byTckn = (tckn: string): Row | undefined =>
    ctx.get<Row>(
      "SELECT * FROM commercialdocument_driver WHERE tckn = ? AND deleted_at IS NULL",
      tckn
    );
  const toCard = (row: Row): Driver => ({
    id: row.id as string,
    version: row.version as number,
    name: row.name as string,
    tckn: row.tckn as string,
  });
  const api = cardApi<Driver, { name: string; tckn: string }>(ctx, {
    store: ctx.stores.driver,
    table: "commercialdocument_driver",
    order: "name_sort",
    notFound: "DRIVER_NOT_FOUND",
    values: ({ name, tckn }, id) => {
      const trimmed = String(name).trim().replace(/\s+/g, " ");
      if (trimmed === "") invalid(ctx, "name", ctx.texts.validation.required);
      if (trimmed.length > 120)
        invalid(ctx, "name", ctx.texts.validation.tooLong);
      const digits = String(tckn).trim();
      if (!isTckn(digits)) invalid(ctx, "tckn", ctx.texts.validation.tckn);
      const taken = byTckn(digits);
      if (taken !== undefined && taken.id !== id) ctx.fail("DRIVER_TCKN_TAKEN");
      return { name: trimmed, name_sort: sortKeyTr(trimmed), tckn: digits };
    },
    toCard,
  });
  return {
    ...api,
    findByTckn: (tckn) => {
      const row = byTckn(String(tckn).trim());
      return row === undefined ? null : toCard(row);
    },
  };
};

export { createDriverApi, createVehicleApi, formatPlate };
export type { CardApi, CardQuery, DriverApi, VehicleApi };
