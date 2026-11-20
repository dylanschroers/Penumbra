import { beforeAll, describe, expect, it } from "vitest";
import { pull, push, startServer, syncRow, type TestServer } from "./harness";

const LATER = "2026-01-02T00:00:00.000Z";
const EARLIER = "2025-12-31T00:00:00.000Z";

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

async function cursor(): Promise<number> {
  return (await pull(server)).rows.reduce(
    (highest, row) => Math.max(highest, row.rev ?? 0),
    0,
  );
}

async function stored(id: string) {
  return (await pull(server)).rows.find((row) => row.id === id);
}

describe("health and routing", () => {
  it("reports health", async () => {
    const response = await server.request("GET", "/health");
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("answers HEAD on health", async () => {
    const response = await server.request("HEAD", "/health");
    expect(response.status).toBe(200);
    expect(response.text).toBe("");
  });

  it("serves JSON with a charset", async () => {
    const response = await server.request("GET", "/health?ignored=1");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe(
      "application/json; charset=utf-8",
    );
  });

  it.each([
    ["GET", "/nope"],
    ["PUT", "/health"],
    ["POST", "/health"],
    ["GET", "/health/"],
    ["GET", "//health"],
    ["GET", "/Health"],
    ["GET", "/health%2F"],
    ["PUT", "/auth/devices"],
    ["GET", "/nope?x=1&y=%20"],
  ])("returns 404 for %s %s", async (method, path) => {
    const response = await server.request(method, path);
    expect(response.status).toBe(404);
    expect(response.json()).toEqual({
      message: `Route ${method}:${path} not found`,
      error: "Not Found",
      statusCode: 404,
    });
  });

  it("returns an empty 404 for HEAD", async () => {
    const response = await server.request("HEAD", "/nope");
    expect(response.status).toBe(404);
    expect(response.text).toBe("");
  });
});

describe("pull", () => {
  it("starts empty on a new database", async () => {
    const fresh = await startServer();
    const result = await pull(fresh);
    expect(result.rows).toEqual([]);
    expect(result.cursor).toBe(0);
    expect(result.serverId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("returns only rows after the cursor, in rev order", async () => {
    const before = await cursor();
    const rows = [syncRow(), syncRow(), syncRow()];
    await push(server, rows);

    const result = await pull(server, before + 1);
    expect(result.rows.map((row) => row.id)).toEqual([
      rows[1]?.id,
      rows[2]?.id,
    ]);
    expect(result.rows.map((row) => row.rev)).toEqual([before + 2, before + 3]);
    expect(result.cursor).toBe(before + 3);
  });

  it("echoes the requested cursor when nothing is newer", async () => {
    const result = await pull(server, 1_000_000);
    expect(result.rows).toEqual([]);
    expect(result.cursor).toBe(1_000_000);
  });

  describe("since parsing", () => {
    let fresh: TestServer;

    beforeAll(async () => {
      fresh = await startServer();
      await push(fresh, [syncRow()]);
    });

    it.each([
      ["", 1, 1],
      ["?since=", 1, 1],
      ["?since=%20", 1, 1],
      ["?since=-1", 1, 1],
      ["?since=0.5", 1, 1],
      ["?since=1e0", 0, 1],
      ["?since=abc", 0, null],
      ["?since=Infinity", 0, null],
      ["?since=1&since=0", 0, null],
      ["?since=0x10", 0, 16],
      ["?since=%2B1", 0, 1],
      ["?since=1+", 0, 1],
      ["?since=-0", 1, 1],
      ["?since=1.0", 0, 1],
      ["?since=1e21", 0, 1e21],
      ["?since=.5", 1, 1],
      ["?since=0b1", 0, 1],
      ["?since=1_0", 0, null],
      ["?since[]=1", 1, 1],
      ["?since=%E2%80%831", 0, 1],
      ["?since=-Infinity", 1, 1],
      ["?since=%E2", 0, null],
    ])("handles %s", async (query, count, expectedCursor) => {
      const response = await fresh.request("GET", `/sync/tasks${query}`);
      expect(response.status).toBe(200);
      const body = response.json<{ rows: unknown[]; cursor: number | null }>();
      expect(body.rows).toHaveLength(count);
      expect(body.cursor).toBe(expectedCursor);
    });
  });
});

describe("push", () => {
  it("stores the complete row and assigns a server rev", async () => {
    const before = await cursor();
    const row = syncRow({
      userId: "user-1",
      title: "Full row",
      notes: "Notes",
      priority: "high",
      status: "doing",
      dueAt: "2026-02-01T12:00:00.000Z",
      deletedAt: "2026-01-03T00:00:00.000Z",
      rev: 99_999,
    });

    const result = await push(server, [row]);

    expect(result.cursor).toBe(before + 1);
    expect(result.serverId).toBe((await pull(server)).serverId);
    expect(await stored(row.id)).toEqual({ ...row, rev: before + 1 });
  });

  it("applies optional defaults and drops unknown fields", async () => {
    const row = syncRow();
    const { priority: _priority, notes: _notes, dueAt: _dueAt, ...input } = row;

    await push(server, [{ ...input, unexpected: "ignored" }]);

    const saved = await stored(row.id);
    expect(saved).toMatchObject({
      priority: "medium",
      notes: null,
      dueAt: null,
    });
    expect(saved).not.toHaveProperty("unexpected");
  });

  it("returns the current cursor for an empty push", async () => {
    expect((await push(server, [])).cursor).toBe(await cursor());
  });

  it("assigns unique consecutive revs under concurrent pushes", async () => {
    const fresh = await startServer();
    await Promise.all(
      Array.from({ length: 25 }, () => push(fresh, [syncRow()])),
    );
    const revs = (await pull(fresh)).rows.map((row) => row.rev);
    expect(revs).toEqual(Array.from({ length: 25 }, (_, index) => index + 1));
  });
});

describe("last-write-wins", () => {
  it("replaces a row with a newer write", async () => {
    const row = syncRow();
    await push(server, [row]);
    const first = await stored(row.id);

    await push(server, [{ ...row, title: "Newer", updatedAt: LATER }]);

    const saved = await stored(row.id);
    expect(saved?.title).toBe("Newer");
    expect(saved?.rev).toBeGreaterThan(first?.rev ?? 0);
  });

  it("gives ties to the incoming write", async () => {
    const row = syncRow();
    await push(server, [row]);
    await push(server, [{ ...row, title: "Tie" }]);
    expect((await stored(row.id))?.title).toBe("Tie");
  });

  it("rejects an older write without consuming a rev", async () => {
    const row = syncRow();
    await push(server, [row]);
    const before = await cursor();

    const result = await push(server, [
      { ...row, title: "Older", updatedAt: EARLIER },
    ]);

    expect(result.cursor).toBe(before);
    expect((await stored(row.id))?.title).toBe("A task");
    expect(await cursor()).toBe(before);
  });

  it("compares timestamps as strings", async () => {
    const row = syncRow({ updatedAt: "2026-01-01T00:00:00Z" });
    await push(server, [row]);
    await push(server, [
      { ...row, title: "Same instant", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect((await stored(row.id))?.title).toBe("A task");
  });

  it("carries deletes through the same rule", async () => {
    const row = syncRow();
    await push(server, [row]);
    await push(server, [{ ...row, deletedAt: LATER, updatedAt: LATER }]);
    expect((await stored(row.id))?.deletedAt).toBe(LATER);
  });
});

describe("validation", () => {
  const emoji = (count: number) => "😀".repeat(count);

  it.each([
    ["title at the UTF-16 limit", { title: emoji(100) }],
    ["notes at the limit", { notes: "n".repeat(10_000) }],
    ["no fractional seconds", { updatedAt: "2026-01-01T00:00:00Z" }],
    ["long fractional seconds", { updatedAt: "2026-01-01T00:00:00.123456Z" }],
  ])("accepts %s", async (_name, change) => {
    await push(server, [syncRow(change)]);
  });

  it.each([
    ["an empty title", { title: "" }],
    ["a title over the UTF-16 limit", { title: emoji(101) }],
    ["notes over the limit", { notes: "n".repeat(10_001) }],
    ["an unknown priority", { priority: "urgent" }],
    ["an unknown status", { status: "blocked" }],
    ["a numeric id", { id: 1 }],
    ["a fractional rev", { rev: 1.5 }],
    ["a timestamp offset", { updatedAt: "2026-01-01T00:00:00+00:00" }],
    ["a timestamp with no zone", { updatedAt: "2026-01-01T00:00:00" }],
    ["a date-only timestamp", { createdAt: "2026-01-01" }],
    ["an invalid dueAt", { dueAt: "tomorrow" }],
    ["an invalid deletedAt", { deletedAt: "yesterday" }],
  ])("rejects %s", async (_name, change) => {
    const before = await cursor();
    const response = await server.request("POST", "/sync/tasks", {
      json: { rows: [syncRow(), { ...syncRow(), ...change }] },
    });
    expect(response.status).toBe(400);
    expect(await cursor()).toBe(before);
  });

  it.each([
    "id",
    "userId",
    "title",
    "status",
    "createdAt",
    "updatedAt",
    "deletedAt",
    "rev",
  ])("requires %s", async (field) => {
    const row: Record<string, unknown> = { ...syncRow() };
    delete row[field];
    const response = await server.request("POST", "/sync/tasks", {
      json: { rows: [row] },
    });
    expect(response.status).toBe(400);
  });

  it.each([
    ["missing rows", { json: {} }, 400],
    ["non-array rows", { json: { rows: "none" } }, 400],
    [
      "malformed JSON",
      { body: "{", headers: { "content-type": "application/json" } },
      400,
    ],
    [
      "an empty JSON body",
      { headers: { "content-type": "application/json" } },
      400,
    ],
    [
      "a declared length over 16 MiB",
      {
        body: '{"rows":[]}',
        headers: {
          "content-length": String(16 * 1024 * 1024 + 1),
          "content-type": "application/json",
        },
      },
      413,
    ],
  ])("rejects %s", async (_name, options, status) => {
    const response = await server.request("POST", "/sync/tasks", options);
    expect(response.status).toBe(status);
  });
});
