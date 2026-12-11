/**
 * @vitest-environment node
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createDbApi, type DbApi } from "./api";
import type { RawExec } from "./migrator";
import { betterSqliteExec } from "./testing";

const OUTBOX_INSERT = /insert into "_outbox"/i;
const META_INSERT = /insert into "_sync_meta"/i;

interface Harness {
  db: Database.Database;
  api: DbApi;
  failNext(pattern: RegExp): void;
  crashOn(pattern: RegExp): void;
}

function harness(path = ":memory:"): Harness {
  const db = new Database(path);
  const inner = betterSqliteExec(db);
  let failure: RegExp | null = null;
  let crash: RegExp | null = null;
  let crashed = false;

  const exec: RawExec = (sql, bind) => {
    if (crashed) throw new Error("process died");
    if (crash?.test(sql)) {
      crashed = true;
      throw new Error("process died");
    }
    if (failure?.test(sql)) {
      failure = null;
      throw new Error("disk error");
    }
    return inner(sql, bind);
  };

  return {
    db,
    api: createDbApi(exec),
    failNext: (pattern) => {
      failure = pattern;
    },
    crashOn: (pattern) => {
      crash = pattern;
    },
  };
}

const count = (db: Database.Database, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("a task write and its outbox entry", () => {
  it("rolls back a create when the outbox insert fails", async () => {
    const { db, api, failNext } = harness();
    await api.listTasks();
    failNext(OUTBOX_INSERT);

    await expect(api.createTask({ title: "lost" })).rejects.toThrow();

    expect(count(db, "tasks")).toBe(0);
    expect(count(db, "_outbox")).toBe(0);
  });

  it("rolls back an update when the outbox insert fails", async () => {
    const { api, failNext } = harness();
    const task = await api.createTask({ title: "before" });
    failNext(OUTBOX_INSERT);

    await expect(api.updateTask(task.id, { title: "after" })).rejects.toThrow();

    expect((await api.listTasks())[0]?.title).toBe("before");
    expect((await api.collectOutbox("tasks")).seqs).toHaveLength(1);
  });

  it("rolls back a delete when the outbox insert fails", async () => {
    const { api, failNext } = harness();
    const task = await api.createTask({ title: "keep" });
    failNext(OUTBOX_INSERT);

    await expect(api.deleteTask(task.id)).rejects.toThrow();

    expect((await api.listTasks()).map((t) => t.title)).toEqual(["keep"]);
  });

  it("leaves neither behind when the process dies between them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "penumbra-atomic-"));
    cleanup = () => rmSync(dir, { recursive: true, force: true });
    const path = join(dir, "local.db");
    const { db, api, crashOn } = harness(path);
    await api.listTasks();
    crashOn(OUTBOX_INSERT);

    await expect(api.createTask({ title: "torn" })).rejects.toThrow();
    db.close();

    const reopened = new Database(path);
    expect(count(reopened, "tasks")).toBe(0);
    expect(count(reopened, "_outbox")).toBe(0);
    reopened.close();
  });

  it("isolates a failed write from one running beside it", async () => {
    const { api, failNext } = harness();
    await api.listTasks();
    failNext(OUTBOX_INSERT);

    const results = await Promise.allSettled([
      api.createTask({ title: "fails" }),
      api.createTask({ title: "survives" }),
    ]);

    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    expect((await api.listTasks()).map((t) => t.title)).toEqual(["survives"]);
    expect((await api.collectOutbox("tasks")).rows.map((r) => r.title)).toEqual(
      ["survives"],
    );
  });
});

describe("adopting a new server", () => {
  it("changes nothing unless every step succeeds", async () => {
    const { api, failNext } = harness();
    await api.applyServerRows("tasks", [
      {
        id: "1",
        userId: "local",
        title: "synced",
        notes: null,
        priority: "medium",
        status: "todo",
        dueAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
        rev: 4,
      },
    ]);
    failNext(META_INSERT);

    await expect(api.adoptServer("new-server")).rejects.toThrow();

    expect(await api.getCursor("tasks")).toBe(4);
    expect((await api.collectOutbox("tasks")).seqs).toHaveLength(0);
    expect(await api.getServerId()).toBeNull();
  });
});

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});
