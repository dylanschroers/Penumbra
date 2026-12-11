import { type SyncTransaction, syncTransaction } from "@penumbra/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { pull, push, startServer, syncRow, type TestServer } from "./harness";

const LATER = "2026-03-02T00:00:00.000Z";
const EARLIER = "2026-03-01T00:00:00.000Z";

let server: TestServer;
let nextId = 0;

beforeAll(async () => {
  server = await startServer();
});

function transaction(
  overrides: Partial<SyncTransaction> = {},
): SyncTransaction {
  nextId += 1;
  return {
    id: `txn-${nextId}`,
    userId: "local",
    date: "2026-03-01",
    amountCents: -1250,
    payee: "Grocery store",
    category: "Groceries",
    notes: null,
    createdAt: EARLIER,
    updatedAt: EARLIER,
    deletedAt: null,
    rev: null,
    ...overrides,
  };
}

interface Pulled {
  rows: SyncTransaction[];
  cursor: number;
  serverId: string;
}

async function pullTransactions(since = 0): Promise<Pulled> {
  const response = await server.request(
    "GET",
    `/sync/transactions?since=${since}`,
  );
  expect(response.status).toBe(200);
  return response.json<Pulled>();
}

async function pushTransactions(rows: unknown[]) {
  return server.request("POST", "/sync/transactions", { json: { rows } });
}

async function stored(id: string) {
  return (await pullTransactions()).rows.find((row) => row.id === id);
}

describe("transactions sync", () => {
  it("round-trips a row in the shared schema", async () => {
    const row = transaction({ notes: "weekly shop" });
    const pushed = await pushTransactions([row]);
    expect(pushed.status).toBe(200);
    const { cursor, serverId } = pushed.json<{
      cursor: number;
      serverId: string;
    }>();

    const pulled = await pullTransactions();
    expect(pulled.serverId).toBe(serverId);
    expect(pulled.cursor).toBe(cursor);
    const found = pulled.rows.find((r) => r.id === row.id);
    expect(syncTransaction.parse(found)).toEqual({ ...row, rev: cursor });
  });

  it("keeps its own revs, apart from tasks", async () => {
    const tasksBefore = (await pull(server)).rows.length;
    const { rows: before } = await pullTransactions();
    const highest = Math.max(0, ...before.map((r) => r.rev ?? 0));

    await push(server, [syncRow()]);
    const task = (await pull(server)).rows.at(-1);
    await pushTransactions([transaction()]);

    expect((await pull(server)).rows).toHaveLength(tasksBefore + 1);
    expect(task?.rev).toBeGreaterThan(0);
    const after = await pullTransactions(highest);
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]?.rev).toBe(highest + 1);
  });

  it("pulls only rows past the cursor, in rev order", async () => {
    const { cursor } = await pullTransactions();
    await pushTransactions([transaction(), transaction()]);
    const { rows } = await pullTransactions(cursor);
    expect(rows.map((r) => r.rev)).toEqual([cursor + 1, cursor + 2]);
  });

  it("defaults a missing category to empty", async () => {
    const { category: _omitted, ...row } = transaction();
    expect((await pushTransactions([row])).status).toBe(200);
    expect((await stored(row.id))?.category).toBe("");
  });

  it("keeps the newer write and lets a tie win", async () => {
    const row = transaction({ updatedAt: LATER, amountCents: -500 });
    await pushTransactions([row]);
    await pushTransactions([{ ...row, updatedAt: EARLIER, amountCents: -999 }]);
    expect((await stored(row.id))?.amountCents).toBe(-500);

    await pushTransactions([{ ...row, payee: "Tie" }]);
    expect((await stored(row.id))?.payee).toBe("Tie");
  });

  it("propagates a delete as a tombstone", async () => {
    const row = transaction();
    await pushTransactions([row]);
    const { cursor } = await pullTransactions();
    await pushTransactions([{ ...row, updatedAt: LATER, deletedAt: LATER }]);
    const { rows } = await pullTransactions(cursor);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.deletedAt).toBe(LATER);
  });
});

describe("transactions validation", () => {
  it.each([
    ["income", { amountCents: 284_500 }],
    ["the largest amount", { amountCents: -1_000_000_000 }],
    ["a leap day", { date: "2024-02-29" }],
    ["an empty category", { category: "" }],
    ["a payee at the UTF-16 limit", { payee: "😀".repeat(100) }],
  ])("accepts %s", async (_name, change) => {
    const row = transaction(change);
    expect((await pushTransactions([row])).status).toBe(200);
    expect(syncTransaction.safeParse(row).success).toBe(true);
  });

  it.each([
    ["a zero amount", { amountCents: 0 }],
    ["a fractional amount", { amountCents: 12.5 }],
    ["a string amount", { amountCents: "12" }],
    ["an amount over the limit", { amountCents: 1_000_000_001 }],
    ["a date that doesn't exist", { date: "2026-02-29" }],
    ["a timestamp as the date", { date: "2026-03-01T00:00:00.000Z" }],
    ["an empty payee", { payee: "" }],
    ["a payee over the UTF-16 limit", { payee: "😀".repeat(101) }],
    ["a category over the limit", { category: "c".repeat(101) }],
    ["notes over the limit", { notes: "n".repeat(10_001) }],
    ["an invalid deletedAt", { deletedAt: "yesterday" }],
    ["a fractional rev", { rev: 1.5 }],
  ])("rejects %s, and the whole batch with it", async (_name, change) => {
    const { cursor } = await pullTransactions();
    const response = await pushTransactions([
      transaction(),
      { ...transaction(), ...change },
    ]);
    expect(response.status).toBe(400);
    expect(
      syncTransaction.safeParse({ ...transaction(), ...change }).success,
    ).toBe(false);
    expect((await pullTransactions()).cursor).toBe(cursor);
  });

  it.each([
    "id",
    "userId",
    "date",
    "amountCents",
    "payee",
    "createdAt",
    "updatedAt",
    "deletedAt",
    "rev",
  ])("requires %s", async (field) => {
    const row: Record<string, unknown> = { ...transaction() };
    delete row[field];
    expect((await pushTransactions([row])).status).toBe(400);
  });
});
