/**
 * @vitest-environment node
 */
// Finances slice 2: the synced transactions table, on real in-memory SQLite.

import type { SyncTransaction } from "@penumbra/shared";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDbApi } from "./api";
import { runMigrations } from "./migrator";
import { betterSqliteExec, createTestDb } from "./testing";

const groceries = {
  date: "2026-03-01",
  amountCents: -1250,
  payee: "Grocery store",
  category: "Groceries",
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-01T12:00:00.000Z"));
});
afterEach(() => vi.useRealTimers());

describe("transaction CRUD", () => {
  it("creates a row and queues it for the transactions push only", async () => {
    const { api } = createTestDb();
    const created = await api.createTransaction(groceries);
    expect(created).toMatchObject({ ...groceries, notes: null, rev: null });

    const pending = await api.collectOutbox("transactions");
    expect(pending.rows.map((r) => r.id)).toEqual([created.id]);
    expect((await api.collectOutbox("tasks")).rows).toEqual([]);
  });

  it("rejects invalid input at the schema boundary", async () => {
    const { api } = createTestDb();
    await expect(
      api.createTransaction({ ...groceries, amountCents: 0 }),
    ).rejects.toThrow();
    await expect(
      api.createTransaction({ ...groceries, date: "2026-02-30" }),
    ).rejects.toThrow();
    await expect(
      api.createTransaction({ ...groceries, payee: "" }),
    ).rejects.toThrow();
    expect(await api.listTransactions()).toEqual([]);
  });

  it("lists live rows by day, newest first", async () => {
    const { api } = createTestDb();
    await api.createTransaction({ ...groceries, payee: "a" });
    vi.setSystemTime(new Date("2026-03-01T12:00:01.000Z"));
    await api.createTransaction({ ...groceries, payee: "b" });
    await api.createTransaction({
      ...groceries,
      payee: "older",
      date: "2026-02-27",
    });
    const gone = await api.createTransaction({ ...groceries, payee: "gone" });
    await api.deleteTransaction(gone.id);

    expect((await api.listTransactions()).map((t) => t.payee)).toEqual([
      "b",
      "a",
      "older",
    ]);
  });

  it("updates every field and bumps updatedAt past the old one", async () => {
    const { api } = createTestDb();
    const created = await api.createTransaction(groceries);
    const updated = await api.updateTransaction(created.id, {
      date: "2026-03-02",
      amountCents: 284_500,
      payee: "Paycheck",
      category: "Income",
      notes: "March",
    });
    expect(updated).toMatchObject({
      date: "2026-03-02",
      amountCents: 284_500,
      payee: "Paycheck",
      category: "Income",
      notes: "March",
    });
    expect(updated.updatedAt > created.updatedAt).toBe(true);
  });

  it("refuses to update a row that doesn't exist", async () => {
    const { api } = createTestDb();
    await expect(api.updateTransaction("nope", groceries)).rejects.toThrow(
      /not found/,
    );
  });

  it("soft-deletes, leaving a tombstone in the outbox", async () => {
    const { api } = createTestDb();
    const created = await api.createTransaction(groceries);
    await api.deleteTransaction(created.id);
    const { rows } = await api.collectOutbox("transactions");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.deletedAt).toBeTruthy();
  });
});

describe("transaction sync bookkeeping", () => {
  const pulled = (over: Partial<SyncTransaction>): SyncTransaction => ({
    id: "t1",
    userId: "local",
    ...groceries,
    notes: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    deletedAt: null,
    rev: 1,
    ...over,
  });

  it("applies pulled rows with LWW and keeps a cursor per table", async () => {
    const { api } = createTestDb();
    await api.applyServerRows("transactions", [pulled({ rev: 5 })]);
    expect(await api.getCursor("transactions")).toBe(5);
    expect(await api.getCursor("tasks")).toBe(0);

    const stale = await api.applyServerRows("transactions", [
      pulled({ rev: 6, payee: "stale", updatedAt: "2025-01-01T00:00:00.000Z" }),
    ]);
    expect(stale).toBe(0);
    expect((await api.listTransactions())[0]?.payee).toBe("Grocery store");
    expect((await api.collectOutbox("transactions")).rows).toEqual([]);
  });

  it("re-offers every transaction to a new server", async () => {
    const { api } = createTestDb();
    await api.applyServerRows("transactions", [pulled({ rev: 3 })]);
    await api.createTask({ title: "a task" });
    await api.adoptServer("new-server");

    expect(await api.getCursor("transactions")).toBe(0);
    const { rows } = await api.collectOutbox("transactions");
    expect(rows.map((r) => r.id)).toEqual(["t1"]);
    expect((await api.collectOutbox("tasks")).rows).toHaveLength(1);
  });

  it("treats outbox entries from before the table column as tasks", async () => {
    const db = new Database(":memory:");
    const exec = betterSqliteExec(db);
    // An older client: everything before 0004_outbox_table.sql.
    await expect(
      runMigrations((sql, bind) => {
        if (sql.includes("table_name")) throw new Error("not yet");
        return exec(sql, bind);
      }),
    ).rejects.toThrow("not yet");
    db.exec(
      "INSERT INTO tasks (id, user_id, title, priority, status, created_at, updated_at) VALUES ('old', 'local', 'old', 'medium', 'todo', 'x', 'x')",
    );
    db.exec("INSERT INTO _outbox (row_id) VALUES ('old')");
    const api = createDbApi(exec);
    expect((await api.collectOutbox("tasks")).rows.map((r) => r.id)).toEqual([
      "old",
    ]);
    expect((await api.collectOutbox("transactions")).rows).toEqual([]);
  });
});
