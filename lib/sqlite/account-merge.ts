import type { DataContext } from "@handijitcom/data/sqlite";

import { COMMERCIAL_DOCUMENT_TABLES } from "./tables";

/** Moves everything of one party account to another; answers the rows moved per `table.column`. */
type MovePartyAccount = (
  fromId: string,
  toId: string,
  reason?: string | null
) => Record<string, number>;

/** Every column of this package that names a party account, from the tables' declarations. */
const ACCOUNT_COLUMNS = Object.values(COMMERCIAL_DOCUMENT_TABLES).flatMap(
  (table) =>
    Object.entries(table.columns).flatMap(([column, definition]) =>
      definition.references === "party_account"
        ? [{ table: table.name, column }]
        : []
    )
);

/**
 * Moves the documents of one party account to another: domain-party's `onAccountMerge` calls it
 * when it merges two accounts. A final document's number, amounts and the party printed on it do
 * not change, nor does any row's version. Each moved row is journaled, as data's `mergeRecords`
 * does.
 */
const createAccountMerge =
  ({ db, journal, transaction }: DataContext): MovePartyAccount =>
  (fromId, toId, reason = null) =>
    transaction(() => {
      if (fromId === toId)
        throw new TypeError(
          "movePartyAccount: an account cannot be moved to itself"
        );
      const moved: Record<string, number> = {};
      for (const { table, column } of ACCOUNT_COLUMNS) {
        const rows = db
          .prepare(`SELECT id FROM ${table} WHERE ${column} = ?`)
          .all(fromId) as { id: string }[];
        for (const { id } of rows) {
          db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(
            toId,
            id
          );
          journal.append({
            table,
            rowId: id,
            op: "update",
            version: null,
            changes: { [column]: [fromId, toId] },
            reason,
          });
        }
        moved[`${table}.${column}`] = rows.length;
      }
      return moved;
    });

export { createAccountMerge };
export type { MovePartyAccount };
