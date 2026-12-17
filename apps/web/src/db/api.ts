// All database logic, on one `exec(sql, bind) → rows` primitive: sqlite-wasm on
// OPFS in a worker (./worker.ts) on web, native SQLite over Tauri IPC
// (./tauriExec.ts) on desktop.

import {
  type BetInput,
  type BetRow,
  betInput,
  bets,
  type CheckInput,
  type CheckRow,
  checkInput,
  checks,
  createTaskInput,
  LOCAL_USER_ID,
  type NewTaskRow,
  nextUpdatedAt,
  type PriceInput,
  type PriceRow,
  type PromoInput,
  type PromoRow,
  priceInput,
  prices,
  promoInput,
  promos,
  type SyncRowOf,
  type SyncTableName,
  syncTableNames,
  type TaskRow,
  type TradeInput,
  type TradeRow,
  type TransactionInput,
  type TransactionRow,
  tasks,
  tradeInput,
  trades,
  transactionInput,
  transactions,
  type UpdateTaskInput,
  updateTaskInput,
} from "@penumbra/shared";
import { asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import type { z } from "zod";
import { type SyncedTable, syncedTables } from "../sync/tables";
import { type RawExec, runMigrations } from "./migrator";

// Shared with the server, which stamps the same owner on agent-created tasks.

// Client-only (0002_outbox.sql); not in the shared schema because the server
// has no outbox.
const outbox = sqliteTable("_outbox", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  rowId: text("row_id").notNull(),
  // 0004_outbox_table.sql
  tableName: text("table_name").notNull().default("tasks"),
});

// Client-only (0003_sync_meta.sql); see adoptServer.
const syncMeta = sqliteTable("_sync_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

const SERVER_ID_KEY = "server_id";

function drizzleOver(run: RawExec) {
  return drizzle(async (sqlText, params, method) => {
    const rows = await run(sqlText, params);
    return { rows: method === "get" ? (rows[0] ?? []) : rows };
  });
}

type Db = ReturnType<typeof drizzleOver>;

export function createDbApi(exec: RawExec) {
  // One connection: a statement from another call landing between BEGIN and
  // COMMIT would join, and could be rolled back with, that transaction.
  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<T>(work: () => T | Promise<T>): Promise<T> {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  }

  const transactionDb = drizzleOver(exec);
  const ready = (async () => {
    await runMigrations(exec);
    return drizzleOver((sqlText, bind) => exclusive(() => exec(sqlText, bind)));
  })();

  async function transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
    await ready;
    return exclusive(async () => {
      await exec("BEGIN IMMEDIATE");
      try {
        const result = await work(transactionDb);
        await exec("COMMIT");
        return result;
      } catch (err) {
        try {
          await exec("ROLLBACK");
        } catch {
          // SQLite may have rolled back already; report the original failure.
        }
        throw err;
      }
    });
  }

  async function enqueue(
    db: Db,
    tableName: SyncTableName,
    rowId: string,
  ): Promise<void> {
    await db.insert(outbox).values({ tableName, rowId });
  }

  async function storedUpdatedAt(
    db: Db,
    synced: SyncedTable,
    id: string,
  ): Promise<string | null> {
    const [row] = await db
      .select({ updatedAt: synced.updatedAt })
      .from(synced.table)
      .where(eq(synced.id, id));
    return row ? String(row.updatedAt) : null;
  }

  async function nextStamp(
    db: Db,
    synced: SyncedTable,
    id: string,
  ): Promise<string | null> {
    const updatedAt = await storedUpdatedAt(db, synced, id);
    return updatedAt === null ? null : nextUpdatedAt(updatedAt);
  }

  /** LWW. Never touches the outbox, so pulled rows don't bounce back as dirty. */
  async function upsertFromServer(
    db: Db,
    synced: SyncedTable,
    row: SyncRowOf<SyncTableName>,
  ): Promise<boolean> {
    const existing = await storedUpdatedAt(db, synced, row.id);

    // Ties go to the server, the merge authority.
    if (existing !== null && row.updatedAt < existing) return false;

    const values = synced.toLocal(row);
    await db
      .insert(synced.table)
      .values(values as never)
      .onConflictDoUpdate({ target: synced.id, set: values as never });
    return true;
  }

  /** Inserts a new owned row and queues it, in one transaction. */
  async function insertOwned<Row>(
    name: SyncTableName,
    values: Record<string, unknown>,
    id: string = crypto.randomUUID(),
  ): Promise<Row> {
    const synced = syncedTables[name];
    const now = new Date().toISOString();
    return transaction(async (db) => {
      const [created] = await db
        .insert(synced.table)
        .values({
          ...values,
          id,
          userId: LOCAL_USER_ID,
          createdAt: now,
          updatedAt: now,
        } as never)
        .returning();
      await enqueue(db, name, id);
      return created as Row;
    });
  }

  /** Replaces the given fields and revives a deleted row, bumping `updatedAt` past the stored one. */
  async function updateOwned<Row>(
    name: SyncTableName,
    id: string,
    values: Record<string, unknown>,
  ): Promise<Row> {
    const synced = syncedTables[name];
    return transaction(async (db) => {
      const updatedAt = await nextStamp(db, synced, id);
      if (!updatedAt) throw new Error(`${name} row not found: ${id}`);
      const [updated] = await db
        .update(synced.table)
        .set({ ...values, updatedAt, deletedAt: null } as never)
        .where(eq(synced.id, id))
        .returning();
      await enqueue(db, name, id);
      return updated as Row;
    });
  }

  /** Soft delete: the tombstone syncs. */
  async function deleteOwned(name: SyncTableName, id: string): Promise<void> {
    const synced = syncedTables[name];
    await transaction(async (db) => {
      const stamp = await nextStamp(db, synced, id);
      if (!stamp) return;
      await db
        .update(synced.table)
        .set({ deletedAt: stamp, updatedAt: stamp } as never)
        .where(eq(synced.id, id));
      await enqueue(db, name, id);
    });
  }

  return {
    async listTasks(): Promise<TaskRow[]> {
      const db = await ready;
      return db
        .select()
        .from(tasks)
        .where(isNull(tasks.deletedAt))
        .orderBy(desc(tasks.createdAt));
    },

    /** Takes the schema's input type (priority optional). */
    async createTask(input: z.input<typeof createTaskInput>): Promise<TaskRow> {
      const data = createTaskInput.parse(input); // throws on invalid input
      const now = new Date().toISOString();
      const row: NewTaskRow = {
        id: crypto.randomUUID(),
        userId: LOCAL_USER_ID,
        title: data.title,
        notes: data.notes,
        priority: data.priority,
        status: "todo",
        dueAt: data.dueAt,
        createdAt: now,
        updatedAt: now,
      };
      return transaction(async (db) => {
        const [created] = await db.insert(tasks).values(row).returning();
        await enqueue(db, "tasks", row.id);
        return created!;
      });
    },

    async updateTask(id: string, patch: UpdateTaskInput): Promise<TaskRow> {
      const data = updateTaskInput.parse(patch);
      return transaction(async (db) => {
        const updatedAt = await nextStamp(db, syncedTables.tasks, id);
        if (!updatedAt) throw new Error(`Task not found: ${id}`);
        const [updated] = await db
          .update(tasks)
          .set({ ...data, updatedAt })
          .where(eq(tasks.id, id))
          .returning();
        await enqueue(db, "tasks", id);
        return updated!;
      });
    },

    /** Soft delete: the tombstone syncs. */
    async deleteTask(id: string): Promise<void> {
      await transaction(async (db) => {
        const stamp = await nextStamp(db, syncedTables.tasks, id);
        if (!stamp) return; // already gone — nothing to enqueue
        await db
          .update(tasks)
          .set({ deletedAt: stamp, updatedAt: stamp })
          .where(eq(tasks.id, id));
        await enqueue(db, "tasks", id);
      });
    },

    /** Live transactions, newest day first, newest entry first within a day. */
    async listTransactions(): Promise<TransactionRow[]> {
      const db = await ready;
      return db
        .select()
        .from(transactions)
        .where(isNull(transactions.deletedAt))
        .orderBy(desc(transactions.date), desc(transactions.createdAt));
    },

    async createTransaction(input: TransactionInput): Promise<TransactionRow> {
      const data = transactionInput.parse(input);
      return insertOwned("transactions", {
        ...data,
        notes: data.notes ?? null,
      });
    },

    /** Replaces every editable field. */
    async updateTransaction(
      id: string,
      input: TransactionInput,
    ): Promise<TransactionRow> {
      const data = transactionInput.parse(input);
      return updateOwned("transactions", id, {
        ...data,
        notes: data.notes ?? null,
      });
    },

    async deleteTransaction(id: string): Promise<void> {
      await deleteOwned("transactions", id);
    },

    /** Live trades, oldest first: positions replay them in order. */
    async listTrades(): Promise<TradeRow[]> {
      const db = await ready;
      return db
        .select()
        .from(trades)
        .where(isNull(trades.deletedAt))
        .orderBy(asc(trades.date), asc(trades.createdAt));
    },

    async createTrade(input: TradeInput): Promise<TradeRow> {
      const data = tradeInput.parse(input);
      return insertOwned("trades", { ...data, notes: data.notes ?? null });
    },

    async updateTrade(id: string, input: TradeInput): Promise<TradeRow> {
      const data = tradeInput.parse(input);
      return updateOwned("trades", id, { ...data, notes: data.notes ?? null });
    },

    async deleteTrade(id: string): Promise<void> {
      await deleteOwned("trades", id);
    },

    async listPrices(): Promise<PriceRow[]> {
      const db = await ready;
      return db.select().from(prices).where(isNull(prices.deletedAt));
    },

    /** One row per symbol: creates it, or replaces its price. */
    async setPrice(input: PriceInput): Promise<PriceRow> {
      const { symbol, priceCents } = priceInput.parse(input);
      const db = await ready;
      const [existing] = await db
        .select({ id: prices.id })
        .from(prices)
        .where(eq(prices.id, symbol));
      return existing
        ? updateOwned("prices", symbol, { priceCents })
        : insertOwned("prices", { priceCents }, symbol);
    },

    /** Checklist steps marked done or skipped. */
    async listChecks(): Promise<CheckRow[]> {
      const db = await ready;
      return db.select().from(checks).where(isNull(checks.deletedAt));
    },

    /** Marks a step, or with `null` clears it (a tombstone, so it syncs). */
    async setCheck(
      step: string,
      status: CheckInput["status"] | null,
    ): Promise<void> {
      if (status === null) {
        await deleteOwned("checks", checkInput.shape.step.parse(step));
        return;
      }
      const data = checkInput.parse({ step, status });
      const db = await ready;
      const [existing] = await db
        .select({ id: checks.id })
        .from(checks)
        .where(eq(checks.id, data.step));
      if (existing)
        await updateOwned("checks", data.step, { status: data.status });
      else await insertOwned("checks", { status: data.status }, data.step);
    },

    /** Each book's sign-up offer that has been started. */
    async listPromos(): Promise<PromoRow[]> {
      const db = await ready;
      return db.select().from(promos).where(isNull(promos.deletedAt));
    },

    /** One row per book: creates it, or replaces it. */
    async savePromo(input: PromoInput): Promise<PromoRow> {
      const { book, ...data } = promoInput.parse(input);
      const values = {
        ...data,
        nextExpiry: data.nextExpiry ?? null,
        notes: data.notes ?? null,
      };
      const db = await ready;
      const [existing] = await db
        .select({ id: promos.id })
        .from(promos)
        .where(eq(promos.id, book));
      return existing
        ? updateOwned("promos", book, values)
        : insertOwned("promos", values, book);
    },

    /** Live bets, oldest first. */
    async listBets(): Promise<BetRow[]> {
      const db = await ready;
      return db
        .select()
        .from(bets)
        .where(isNull(bets.deletedAt))
        .orderBy(asc(bets.date), asc(bets.createdAt));
    },

    async createBet(input: BetInput): Promise<BetRow> {
      const data = betInput.parse(input);
      return insertOwned("bets", {
        ...data,
        pair: data.pair ?? null,
        startsAt: data.startsAt ?? null,
        notes: data.notes ?? null,
      });
    },

    async updateBet(id: string, input: BetInput): Promise<BetRow> {
      const data = betInput.parse(input);
      return updateOwned("bets", id, {
        ...data,
        pair: data.pair ?? null,
        startsAt: data.startsAt ?? null,
        notes: data.notes ?? null,
      });
    },

    async deleteBet(id: string): Promise<void> {
      await deleteOwned("bets", id);
    },

    async getCursor(name: SyncTableName): Promise<number> {
      const synced = syncedTables[name];
      const db = await ready;
      const [row] = await db
        .select({ max: sql<number>`coalesce(max(${synced.rev}), 0)` })
        .from(synced.table);
      return Number(row?.max ?? 0);
    },

    /** One table's pending rows. The seqs go back to clearOutbox after a successful push. */
    async collectOutbox<Name extends SyncTableName>(
      name: Name,
    ): Promise<{ seqs: number[]; rows: SyncRowOf<Name>[] }> {
      const synced = syncedTables[name];
      const db = await ready;
      const entries = await db
        .select()
        .from(outbox)
        .where(eq(outbox.tableName, name));
      if (entries.length === 0) return { seqs: [], rows: [] };

      const seqs = entries.map((e) => e.seq);
      const ids = [...new Set(entries.map((e) => e.rowId))];
      const rows = (await db
        .select()
        .from(synced.table)
        .where(inArray(synced.id, ids))) as SyncRowOf<Name>[];
      return { seqs, rows };
    },

    async clearOutbox(seqs: number[]): Promise<void> {
      if (seqs.length === 0) return;
      const db = await ready;
      await db.delete(outbox).where(inArray(outbox.seq, seqs));
    },

    /** Null if never synced. */
    async getServerId(): Promise<string | null> {
      const db = await ready;
      const [row] = await db
        .select()
        .from(syncMeta)
        .where(eq(syncMeta.key, SERVER_ID_KEY));
      return row?.value ?? null;
    },

    /**
     * New server database: its old revs are meaningless and acked pushes may be
     * lost, so null every rev (resetting the cursor) and re-enqueue every row,
     * tombstones included. LWW makes the re-exchange converge.
     */
    async adoptServer(serverId: string): Promise<void> {
      await transaction(async (db) => {
        for (const name of syncTableNames) {
          const synced = syncedTables[name];
          await db.update(synced.table).set({ rev: null } as never);
          const ids = await db.select({ id: synced.id }).from(synced.table);
          if (ids.length > 0) {
            await db
              .insert(outbox)
              .values(
                ids.map(({ id }) => ({ tableName: name, rowId: String(id) })),
              );
          }
        }
        await db
          .insert(syncMeta)
          .values({ key: SERVER_ID_KEY, value: serverId })
          .onConflictDoUpdate({
            target: syncMeta.key,
            set: { value: serverId },
          });
      });
    },

    /** Returns how many rows changed, so a no-op pull skips the UI refresh. */
    async applyServerRows<Name extends SyncTableName>(
      name: Name,
      rows: SyncRowOf<Name>[],
    ): Promise<number> {
      const synced = syncedTables[name];
      return transaction(async (db) => {
        let changed = 0;
        for (const row of rows) {
          if (await upsertFromServer(db, synced, row)) changed++;
        }
        return changed;
      });
    },
  };
}

export type DbApi = ReturnType<typeof createDbApi>;
