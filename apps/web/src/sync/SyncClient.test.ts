// One round against a server that lacks a table, with the real local store.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbApi } from "../db/api";
import { createTestDb } from "../db/testing";

let api: DbApi;
vi.mock("../db/client", () => ({ getDb: () => api }));
vi.mock("./failover", () => ({ afterRound: async () => null }));

const SERVER_ID = "server-1";

function serve(routes: Record<string, number>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const status = routes[path] ?? 404;
      const body =
        init?.method === "POST"
          ? { cursor: 1, serverId: SERVER_ID }
          : { rows: [], cursor: 0, serverId: SERVER_ID };
      return new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

async function round() {
  vi.resetModules();
  const sync = await import("./SyncClient");
  const stop = sync.startSync();
  await sync.flushSync();
  stop();
  return sync.getSyncStatus();
}

beforeEach(() => {
  api = createTestDb().api;
});
afterEach(() => vi.unstubAllGlobals());

describe("a server without the transactions table", () => {
  it("still syncs tasks and keeps transactions for later", async () => {
    await api.adoptServer(SERVER_ID);
    await api.createTask({ title: "a task" });
    await api.createTransaction({
      date: "2026-03-01",
      amountCents: -100,
      payee: "Shop",
    });
    const calls = serve({ "/sync/tasks": 200 });

    expect(await round()).toBe("connected");
    expect(calls).toContain("POST /sync/tasks");
    expect(calls).toContain("POST /sync/transactions");
    expect((await api.collectOutbox("tasks")).rows).toEqual([]);
    expect((await api.collectOutbox("transactions")).rows).toHaveLength(1);
  });

  it("fails the round when tasks is missing too: a wrong address", async () => {
    serve({});
    expect(await round()).toBe("disconnected");
  });
});
