import { describe, expect, it } from "vitest";
import { type Arb, type ArbLeg, legBets, pickLabel, splitStake } from "./arbs";

const celtics: ArbLeg = {
  book: "kalshi",
  bookTitle: "Kalshi",
  outcome: "Celtics",
  point: null,
  price: 2.05,
  effective: 2.05,
  weight: 1 / 2.05 / (1 / 2.2 + 1 / 2.05),
  updated: null,
};

const arb = (over: Partial<Arb> = {}): Arb => ({
  id: "e1:h2h:",
  eventId: "e1",
  sport: "NBA",
  event: "Celtics at Knicks",
  commence: "2026-12-16T20:00:00Z",
  market: "h2h",
  margin: 1 / (1 / 2.2 + 1 / 2.05) - 1,
  legs: [
    {
      book: "kalshi",
      bookTitle: "Kalshi",
      outcome: "Celtics",
      point: null,
      price: 2.05,
      effective: 2.05,
      weight: 1 / 2.05 / (1 / 2.2 + 1 / 2.05),
      updated: null,
    },
    {
      book: "fanduel",
      bookTitle: "FanDuel",
      outcome: "Knicks",
      point: null,
      price: 2.2,
      effective: 2.2,
      weight: 1 / 2.2 / (1 / 2.2 + 1 / 2.05),
      updated: null,
    },
  ],
  ...over,
});

describe("splitStake", () => {
  it("pays about the same whichever side wins", () => {
    const split = splitStake(arb(), 100_000, 1);
    const pays = split.legs.map((l) => l.payoutCents);
    expect(Math.max(...pays) - Math.min(...pays)).toBeLessThanOrEqual(3);
    expect(split.totalCents).toBe(100_000);
    expect(split.profitCents).toBeGreaterThan(3_500);
  });

  it("rounds each leg and reports the worst case after rounding", () => {
    const split = splitStake(arb(), 10_000, 500);
    expect(split.legs.map((l) => l.stakeCents)).toEqual([5_000, 5_000]);
    expect(split.profitCents).toBe(Math.min(10_250, 11_000) - 10_000);
  });

  it("can show a loss when rounding eats a thin margin", () => {
    const thin = arb({
      margin: 0.002,
      legs: arb().legs.map((l) => ({
        ...l,
        price: 2.004,
        effective: 2.004,
        weight: 0.5,
      })),
    });
    expect(splitStake(thin, 1_000, 500).profitCents).toBeLessThanOrEqual(2);
  });
});

describe("legBets", () => {
  it("turns each leg into a pending bet with American odds", () => {
    const a = arb();
    const bets = legBets(a, splitStake(a, 10_000, 100), "2026-12-16");
    expect(bets).toMatchObject([
      {
        book: "Kalshi",
        pick: "Celtics",
        odds: 105,
        stakeCents: 5_200,
        status: "pending",
        market: "Moneyline",
        date: "2026-12-16",
      },
      { book: "FanDuel", pick: "Knicks", odds: 120, stakeCents: 4_800 },
    ]);
  });

  it("logs a fee-charging leg at its odds after the fee", () => {
    const fee = arb({
      legs: [{ ...celtics, price: 2.5, effective: 2.4, weight: 0.4 }],
    });
    const [bet] = legBets(fee, splitStake(fee, 10_000, 100), "2026-12-16");
    expect(bet?.odds).toBe(140);
    expect(bet?.notes).toContain("+150 at the book");
    expect(splitStake(fee, 10_000, 100).legs[0]?.payoutCents).toBe(9_600);
  });

  it("labels spread and total picks with their line", () => {
    const a = arb({ market: "spreads" });
    expect(pickLabel(a, { ...celtics, point: 3.5 })).toBe("Celtics +3.5");
    expect(pickLabel(a, { ...celtics, point: -3.5 })).toBe("Celtics -3.5");
    const t = arb({ market: "totals" });
    expect(pickLabel(t, { ...celtics, outcome: "Over", point: 221.5 })).toBe(
      "Over 221.5",
    );
  });
});
