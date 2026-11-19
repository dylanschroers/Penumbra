import type { IssuedDevice } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import {
  pull,
  push,
  REFERENCE_COMMAND,
  startServer,
  syncRow,
  type TestServer,
  temporaryDbPath,
} from "./harness";

const REMOTE_PROXY = { PENUMBRA_TRUST_PROXY: "1" };

async function expectToken(server: TestServer, token: string) {
  const response = await server.request("GET", "/auth/devices", {
    headers: {
      authorization: `Bearer ${token}`,
      "x-forwarded-for": "203.0.113.9",
    },
  });
  expect(response.status).toBe(200);
}

describe("database compatibility", () => {
  it("keeps data and identity across restarts", async () => {
    const dbPath = temporaryDbPath();
    const first = await startServer({ dbPath });
    const row = syncRow();
    const { serverId } = await push(first, [row]);
    await first.stop();

    const second = await startServer({ dbPath });
    const pulled = await pull(second);
    expect(pulled.serverId).toBe(serverId);
    expect(pulled.rows.map((saved) => saved.id)).toEqual([row.id]);
    expect((await push(second, [syncRow()])).cursor).toBe(2);
  });

  it("gives a new database a new identity", async () => {
    const first = await pull(await startServer());
    const second = await pull(await startServer());
    expect(second.serverId).not.toBe(first.serverId);
  });

  it("can take over from and hand back to the reference server", async () => {
    const dbPath = temporaryDbPath();
    const env = REMOTE_PROXY;
    const reference = await startServer({
      command: REFERENCE_COMMAND,
      dbPath,
      env,
    });
    const referenceRow = syncRow();
    const { serverId } = await push(reference, [referenceRow]);
    const issued = await reference.request("POST", "/auth/devices", {
      json: { label: "Phone" },
    });
    const { token } = issued.json<IssuedDevice>();
    await reference.stop();

    const target = await startServer({ dbPath, env });
    const seen = await pull(target);
    expect(seen.serverId).toBe(serverId);
    expect(seen.rows.map((row) => row.id)).toEqual([referenceRow.id]);
    await expectToken(target, token);
    const targetRow = syncRow();
    expect((await push(target, [targetRow])).cursor).toBe(2);
    await target.stop();

    const rollback = await startServer({
      command: REFERENCE_COMMAND,
      dbPath,
      env,
    });
    const final = await pull(rollback);
    expect(final.serverId).toBe(serverId);
    expect(final.rows.map((row) => row.id)).toEqual([
      referenceRow.id,
      targetRow.id,
    ]);
    await expectToken(rollback, token);
  });
});
