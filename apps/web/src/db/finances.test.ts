/**
 * @vitest-environment node
 */
// Finances: the synced trades, prices and bets tables, on real SQLite.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./testing";

const buy = {
  kind: "stock" as const,
  date: "2026-03-01",
  symbol: "VTI",
  side: "buy" as const,
  qtyE8: 10 * 100_000_000,
  priceCents: 30_000,
};

const bet = {
  date: "2026-03-01",
  pick: "Chiefs -3.5",
  odds: -110,
  stakeCents: 2_200,
  status: "pending" as const,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-01T12:00:00.000Z"));
});
afterEach(() => vi.useRealTimers());

describe("trades", () => {
  it("creates with defaults and lists oldest first", async () => {
    const { api } = createTestDb();
    const later = await api.createTrade({ ...buy, date: "2026-03-05" });
    const first = await api.createTrade(buy);
    expect(first).toMatchObject({ feeCents: 0, account: "", notes: null });
    expect((await api.listTrades()).map((t) => t.id)).toEqual([
      first.id,
      later.id,
    ]);
    expect((await api.collectOutbox("trades")).rows).toHaveLength(2);
  });

  it("rejects what the schema rejects", async () => {
    const { api } = createTestDb();
    for (const bad of [
      { qtyE8: 0 },
      { qtyE8: 1.5 },
      { priceCents: -1 },
      { symbol: "vti" },
      { symbol: "" },
      { side: "short" },
      { date: "2026-02-30" },
    ]) {
      await expect(
        api.createTrade({ ...buy, ...bad } as typeof buy),
      ).rejects.toThrow();
    }
    expect(await api.listTrades()).toEqual([]);
  });

  it("updates and deletes, queueing each change", async () => {
    const { api } = createTestDb();
    const created = await api.createTrade(buy);
    const updated = await api.updateTrade(created.id, {
      ...buy,
      side: "sell",
      feeCents: 100,
    });
    expect(updated).toMatchObject({ side: "sell", feeCents: 100 });
    await api.deleteTrade(created.id);
    expect(await api.listTrades()).toEqual([]);
    const { rows } = await api.collectOutbox("trades");
    expect(rows[0]?.deletedAt).toBeTruthy();
  });
});

describe("prices", () => {
  it("keeps one row per symbol, keyed by the symbol", async () => {
    const { api } = createTestDb();
    await api.setPrice({ symbol: "VTI", priceCents: 30_000 });
    vi.setSystemTime(new Date("2026-03-01T12:00:01.000Z"));
    const second = await api.setPrice({ symbol: "VTI", priceCents: 31_000 });
    expect(second).toMatchObject({ id: "VTI", priceCents: 31_000 });
    expect(await api.listPrices()).toHaveLength(1);
    expect((await api.collectOutbox("prices")).rows).toHaveLength(1);
  });

  it("rejects a zero price", async () => {
    const { api } = createTestDb();
    await expect(
      api.setPrice({ symbol: "VTI", priceCents: 0 }),
    ).rejects.toThrow();
  });
});

describe("bets", () => {
  it("creates, settles and deletes", async () => {
    const { api } = createTestDb();
    const created = await api.createBet(bet);
    expect(created).toMatchObject({ sport: "", book: "", status: "pending" });
    const settled = await api.updateBet(created.id, { ...bet, status: "won" });
    expect(settled.status).toBe("won");
    expect(settled.updatedAt > created.updatedAt).toBe(true);
    await api.deleteBet(created.id);
    expect(await api.listBets()).toEqual([]);
  });

  it("stores a bet as cash unless it says bonus", async () => {
    const { api } = createTestDb();
    expect((await api.createBet(bet)).kind).toBe("cash");
    const bonus = await api.createBet({ ...bet, kind: "bonus" });
    expect(bonus.kind).toBe("bonus");
    const { rows } = await api.collectOutbox("bets");
    expect(rows.map((r) => r.kind).sort()).toEqual(["bonus", "cash"]);
  });

  it("rejects odds under 100 either way and a zero stake", async () => {
    const { api } = createTestDb();
    for (const bad of [{ odds: 99 }, { odds: -50 }, { stakeCents: 0 }]) {
      await expect(api.createBet({ ...bet, ...bad })).rejects.toThrow();
    }
  });

  it("marks, changes and clears checklist steps, syncing each change", async () => {
    const { api } = createTestDb();
    await api.setCheck("novig", "done");
    await api.setCheck("fanduel-join", "skipped");
    await api.setCheck("fanduel-join", "done");
    expect(
      Object.fromEntries((await api.listChecks()).map((r) => [r.id, r.status])),
    ).toEqual({ novig: "done", "fanduel-join": "done" });
    await api.setCheck("novig", null);
    expect((await api.listChecks()).map((r) => r.id)).toEqual(["fanduel-join"]);
    await api.setCheck("novig", "skipped");
    expect(await api.listChecks()).toHaveLength(2);
    const { rows } = await api.collectOutbox("checks");
    expect(rows).toHaveLength(2);
    await expect(api.setCheck("Bad Key", "done")).rejects.toThrow();
  });

  it("re-offers every finance table to a new server", async () => {
    const { api } = createTestDb();
    await api.createBet(bet);
    await api.createTrade(buy);
    await api.setPrice({ symbol: "VTI", priceCents: 30_000 });
    for (const name of ["bets", "trades", "prices"] as const) {
      const { seqs } = await api.collectOutbox(name);
      await api.clearOutbox(seqs);
    }
    await api.adoptServer("new");
    for (const name of ["bets", "trades", "prices"] as const) {
      expect((await api.collectOutbox(name)).rows).toHaveLength(1);
    }
  });
});
