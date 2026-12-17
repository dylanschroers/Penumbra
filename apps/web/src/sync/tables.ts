import {
  bets,
  checks,
  prices,
  promos,
  type SyncRowOf,
  type SyncTableName,
  syncTableNames,
  tasks,
  trades,
  transactions,
} from "@penumbra/shared";
import { getTableColumns } from "drizzle-orm";
import type { AnySQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";

/** The local table behind each synced name (docs/SYNC.md → Adding a table). */
const localTables = {
  tasks,
  transactions,
  trades,
  prices,
  bets,
  checks,
  promos,
} as const satisfies Record<SyncTableName, SQLiteTable>;

export interface SyncedTable {
  name: SyncTableName;
  table: SQLiteTable;
  id: AnySQLiteColumn;
  updatedAt: AnySQLiteColumn;
  rev: AnySQLiteColumn;
  /** A pulled row as local column values; absent optional fields become null. */
  toLocal(row: SyncRowOf<SyncTableName>): Record<string, unknown>;
}

function synced(name: SyncTableName): SyncedTable {
  const table = localTables[name];
  const columns = getTableColumns(table) as Record<string, AnySQLiteColumn>;
  const required = (key: string) => {
    const column = columns[key];
    if (!column) throw new Error(`Synced table ${name} has no ${key} column`);
    return column;
  };
  const keys = Object.keys(columns);
  return {
    name,
    table,
    id: required("id"),
    updatedAt: required("updatedAt"),
    rev: required("rev"),
    toLocal(row) {
      const source = row as Record<string, unknown>;
      return Object.fromEntries(keys.map((key) => [key, source[key] ?? null]));
    },
  };
}

export const syncedTables: Record<SyncTableName, SyncedTable> =
  Object.fromEntries(
    syncTableNames.map((name) => [name, synced(name)]),
  ) as Record<SyncTableName, SyncedTable>;
