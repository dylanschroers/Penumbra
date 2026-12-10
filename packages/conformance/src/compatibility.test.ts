import { describe, expect, it } from "vitest";
import { pull, push, startServer, syncRow, temporaryDbPath } from "./harness";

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
});
