import { stepKey } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import type { Bet } from "./bets";
import {
  BOOKS,
  expiringSoon,
  formatIn,
  nextAction,
  otherTeam,
  progressFor,
  promoFor,
  unhedged,
} from "./promos";

const bet = (over: Partial<Bet>): Bet => ({
  id: crypto.randomUUID(),
  date: "2026-12-17",
  sport: "NBA",
  event: "Kings at Thunder",
  pick: "Kings",
  market: "Moneyline",
  book: "DraftKings",
  odds: 554,
  stakeCents: 5_000,
  status: "pending",
  kind: "bonus",
  pair: "p1",
  startsAt: "2026-12-17T20:00:00.000Z",
  notes: null,
  ...over,
});

const dk = BOOKS.find((b) => b.key === "draftkings");
if (!dk) throw new Error("no DraftKings");

describe("promos", () => {
  it("keys every book the server accepts, once", () => {
    const keys = BOOKS.map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(stepKey.safeParse(k).success).toBe(true);
  });

  it("walks a book from deposit to converting", () => {
    const fresh = promoFor(dk, {});
    expect(nextAction(dk, fresh, progressFor(dk, fresh, [])).kind).toBe(
      "deposit",
    );
    const qualify = { ...fresh, stage: "qualify" as const };
    expect(nextAction(dk, qualify, progressFor(dk, qualify, []))).toMatchObject(
      {
        kind: "qualify",
        promo: "qualifying",
        amountCents: 500,
      },
    );
    const bonus = {
      ...fresh,
      stage: "bonus" as const,
      bonusCount: 3,
      bonusCents: 15_000,
    };
    const done = [
      bet({}),
      bet({ book: "Novig", pick: "Thunder", kind: "cash", odds: -625 }),
    ];
    const progress = progressFor(dk, bonus, done);
    expect(progress).toMatchObject({ converted: 1, left: 2, pendingPairs: 1 });
    expect(nextAction(dk, bonus, progress)).toMatchObject({
      kind: "convert",
      amountCents: 5_000,
    });
  });

  it("totals promo profit from both legs and sets half aside", () => {
    const bonus = {
      ...promoFor(dk, {}),
      stage: "bonus" as const,
      bonusCount: 1,
      bonusCents: 5_000,
    };
    const settled = [
      bet({ status: "lost" }),
      bet({
        book: "Novig",
        pick: "Thunder",
        kind: "cash",
        odds: -625,
        stakeCents: 23_880,
        status: "won",
      }),
    ];
    const p = progressFor(dk, bonus, settled);
    expect(p.profitCents).toBe(3_821);
    expect(p.setAsideCents).toBe(1_911);
  });

  it("finds promo bets with no hedge, soonest game first", () => {
    const now = Date.parse("2026-12-17T18:00:00.000Z");
    const later = bet({ pair: "a", startsAt: "2026-12-18T00:00:00.000Z" });
    const soon = bet({ pair: "b" });
    const hedged = [bet({ pair: "c" }), bet({ pair: "c", book: "Novig" })];
    const settled = bet({ pair: "d", status: "won" });
    const found = unhedged([later, soon, ...hedged, settled], now);
    expect(found.map((u) => u.bet.pair)).toEqual(["b", "a"]);
    expect(formatIn(found[0]?.startsInMs ?? 0)).toBe("2h 0m");
  });

  it("warns of bonus bets expiring within a day", () => {
    const now = Date.parse("2026-12-17T18:00:00.000Z");
    const base = promoFor(dk, {});
    const soon = {
      ...base,
      stage: "bonus" as const,
      nextExpiry: "2026-12-18T06:00:00.000Z",
    };
    const far = {
      ...base,
      book: "fanduel",
      stage: "bonus" as const,
      nextExpiry: "2026-12-20T06:00:00.000Z",
    };
    expect(expiringSoon([soon, far], now).map((e) => e.promo.book)).toEqual([
      "draftkings",
    ]);
  });

  it("names the other team", () => {
    expect(otherTeam("Kings at Thunder", "Kings")).toBe("Thunder");
    expect(otherTeam("Kings at Thunder", "Thunder")).toBe("Kings");
    expect(otherTeam("Kings at Thunder", "Lakers")).toBeNull();
  });
});
