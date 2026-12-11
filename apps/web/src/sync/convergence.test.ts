/**
 * @vitest-environment node
 */
// Real client stores and the real server merge over simulated rounds that
// mirror SyncClient.syncNow. Fetch, timers, and status are not covered here.

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbApi } from "../db/api";
import { createTestDb } from "../db/testing";
import { createTaskSyncStore, type TaskSyncStore } from "./serverStore";

function makeServer(): TaskSyncStore {
  return createTaskSyncStore(new Database(":memory:"));
}

/** Mirrors SyncClient.syncNow. */
async function sync(client: DbApi, server: TaskSyncStore): Promise<void> {
  const drainPush = async () => {
    const { seqs, rows } = await client.collectOutbox("tasks");
    if (rows.length) {
      server.push(rows);
      await client.clearOutbox(seqs);
    }
  };
  const pull = async (): Promise<string> => {
    const { rows, serverId } = server.pull(await client.getCursor("tasks"));
    if (rows.length) await client.applyServerRows("tasks", rows);
    return serverId;
  };

  await drainPush();
  const serverId = await pull();

  if (serverId !== (await client.getServerId())) {
    await client.adoptServer(serverId);
    await drainPush();
    await pull();
  }
}

async function snapshot(client: DbApi): Promise<string[]> {
  const tasks = await client.listTasks();
  return tasks.map((t) => `${t.title}:${t.status}:${t.priority}`).sort();
}

// A fixed clock makes LWW deterministic.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
});
afterEach(() => vi.useRealTimers());

function tick(seconds: number): void {
  vi.setSystemTime(new Date(Date.now() + seconds * 1000));
}

describe("two-device convergence", () => {
  it("propagates a new task from one device to another", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    await A.createTask({ title: "buy milk" });
    await sync(A, server);
    await sync(B, server);

    expect(await snapshot(B)).toEqual(["buy milk:todo:medium"]);
    expect(await snapshot(A)).toEqual(await snapshot(B));
  });

  it("merges independent creates from both devices", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    await A.createTask({ title: "X" });
    await B.createTask({ title: "Y" });

    await sync(A, server); // push X, pull X
    await sync(B, server); // push Y, pull X + Y
    await sync(A, server); // pull Y

    const both = ["X:todo:medium", "Y:todo:medium"];
    expect(await snapshot(A)).toEqual(both);
    expect(await snapshot(B)).toEqual(both);
  });

  it("propagates a batch of offline edits in one round", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    await A.createTask({ title: "one" });
    await A.createTask({ title: "two" });
    await A.createTask({ title: "three" });

    await sync(A, server); // a single round pushes all three
    await sync(B, server);

    expect(await snapshot(B)).toEqual([
      "one:todo:medium",
      "three:todo:medium",
      "two:todo:medium",
    ]);
  });
});

describe("last-write-wins across devices", () => {
  it("resolves a concurrent edit in favor of the newer write", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    const t = await A.createTask({ title: "report" });
    await sync(A, server);
    await sync(B, server);

    tick(5);
    await B.updateTask(t.id, { status: "doing" }); // older edit
    tick(5);
    await A.updateTask(t.id, { status: "done" }); // newer edit

    await sync(B, server);
    await sync(A, server);
    await sync(B, server);

    expect(await snapshot(A)).toEqual(["report:done:medium"]);
    expect(await snapshot(B)).toEqual(["report:done:medium"]);
  });

  it("lets a newer edit revive a row deleted on another device", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    const t = await A.createTask({ title: "revive me" });
    await sync(A, server);
    await sync(B, server);

    tick(5);
    await A.deleteTask(t.id); // delete
    tick(5);
    await B.updateTask(t.id, { title: "still here", status: "doing" }); // newer edit

    await sync(A, server); // push delete
    await sync(B, server); // push newer edit — revives
    await sync(A, server); // pull the revival

    expect(await snapshot(A)).toEqual(["still here:doing:medium"]);
    expect(await snapshot(B)).toEqual(["still here:doing:medium"]);
  });

  it("keeps a row deleted when the delete is the newer write", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    const t = await A.createTask({ title: "goner" });
    await sync(A, server);
    await sync(B, server);

    tick(5);
    await B.updateTask(t.id, { status: "doing" }); // edit
    tick(5);
    await A.deleteTask(t.id); // newer delete

    await sync(B, server);
    await sync(A, server);
    await sync(B, server);

    expect(await snapshot(A)).toEqual([]);
    expect(await snapshot(B)).toEqual([]);
  });
});

describe("clock skew", () => {
  it("keeps an edit made after pulling a row stamped later", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    const t = await A.createTask({ title: "report" });
    await sync(A, server);
    await sync(B, server);

    tick(60);
    await A.updateTask(t.id, { status: "done" });
    await sync(A, server);
    await sync(B, server);

    tick(-30); // B's clock runs behind A's
    await B.updateTask(t.id, { title: "renamed" });
    await sync(B, server);
    await sync(A, server);
    await sync(B, server);

    expect(await snapshot(A)).toEqual(["renamed:done:medium"]);
    expect(await snapshot(B)).toEqual(["renamed:done:medium"]);
  });

  it("keeps a delete made after pulling a row stamped later", async () => {
    const server = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    const t = await A.createTask({ title: "report" });
    await sync(A, server);
    await sync(B, server);

    tick(60);
    await A.updateTask(t.id, { status: "done" });
    await sync(A, server);
    await sync(B, server);

    tick(-30);
    await B.deleteTask(t.id);
    await sync(B, server);
    await sync(A, server);
    await sync(B, server);

    expect(await snapshot(A)).toEqual([]);
    expect(await snapshot(B)).toEqual([]);
  });

  it.each(
    Array.from({ length: 40 }, (_, seed) => seed),
  )("converges under random edits and skewed clocks (seed %i)", async (seed) => {
    const random = seededRandom(seed);
    const pick = (limit: number) => Math.floor(random() * limit);
    const server = makeServer();
    const devices = [0, 1, 2].map(() => ({
      api: createTestDb().api,
      skewMs: pick(600_000) - 300_000,
    }));
    let trueTime = Date.parse("2026-01-01T00:00:00.000Z");
    const setDeviceClock = (skewMs: number) =>
      vi.setSystemTime(new Date(trueTime + skewMs));

    for (let step = 0; step < 60; step++) {
      trueTime += pick(5_000);
      const device = devices[pick(devices.length)]!;
      setDeviceClock(device.skewMs);
      const live = await device.api.listTasks();
      const target = live[pick(Math.max(live.length, 1))];
      const action = pick(10);

      if (action < 3 || !target) {
        await device.api.createTask({ title: `t${step}` });
      } else if (action < 6) {
        await device.api.updateTask(target.id, { title: `e${step}` });
      } else if (action < 7) {
        await device.api.deleteTask(target.id);
      } else {
        await sync(device.api, server);
      }
    }

    for (let round = 0; round < 2; round++) {
      for (const device of devices) await sync(device.api, server);
    }

    const expected = server
      .pull(0)
      .rows.filter((row) => !row.deletedAt)
      .map((row) => `${row.title}:${row.status}:${row.priority}`)
      .sort();
    for (const device of devices) {
      expect(await snapshot(device.api)).toEqual(expected);
    }
  });
});

function seededRandom(seed: number): () => number {
  let state = seed + 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("epochs", () => {
  it("re-seeds every device when the server database is replaced", async () => {
    const server1 = makeServer();
    const { api: A } = createTestDb();
    const { api: B } = createTestDb();

    await A.createTask({ title: "keep me" });
    await sync(A, server1);
    await sync(B, server1);
    expect(await snapshot(B)).toEqual(["keep me:todo:medium"]);

    const server2 = makeServer();
    expect(server2.instanceId).not.toBe(server1.instanceId);

    await sync(A, server2);
    await sync(B, server2);
    await sync(A, server2);

    const expected = ["keep me:todo:medium"];
    expect(await snapshot(A)).toEqual(expected);
    expect(await snapshot(B)).toEqual(expected);
    expect(await A.getServerId()).toBe(server2.instanceId);
    expect(await B.getServerId()).toBe(server2.instanceId);
  });
});
