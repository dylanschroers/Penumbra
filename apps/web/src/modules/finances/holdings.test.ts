import { describe, expect, it } from "vitest";
import {
  type Bet,
  betProfitCents,
  impliedProbability,
  parseOdds,
  summarizeBets,
  winProfitCents,
} from "./bets";
import {
  formatPrice,
  formatQty,
  parseQty,
  positions,
  QTY,
  summarize,
  type Trade,
} from "./holdings";
import { today } from "./state";

const trade = (
  date: string,
  side: Trade["side"],
  qty: number,
  priceCents: number,
  feeCents = 0,
): Trade => ({
  id: `${date}${side}${qty}`,
  kind: "stock",
  date,
  symbol: "ABC",
  side,
  qtyE8: qty * QTY,
  priceCents,
  feeCents,
  account: "",
  notes: null,
});

const bet = (status: Bet["status"], odds: number, stakeCents = 10000): Bet => ({
  id: `${status}${odds}`,
  date: "2026-11-01",
  sport: "",
  event: "",
  pick: "",
  market: "",
  book: "",
  odds,
  stakeCents,
  status,
  kind: "cash",
  notes: null,
});

describe("holdings", () => {
  it("uses average cost and realizes gains on a sale", () => {
    const [p] = positions(
      [
        trade("2026-01-01", "buy", 10, 10000, 100),
        trade("2026-02-01", "buy", 10, 20000, 100),
        trade("2026-03-01", "sell", 5, 30000, 100),
      ],
      { ABC: 25000 },
    );
    expect(p?.qtyE8).toBe(15 * QTY);
    expect(p?.avgCents).toBe(15010);
    expect(p?.costCents).toBe(225150);
    expect(p?.realizedCents).toBe(150000 - 100 - 75050);
    expect(p?.valueCents).toBe(375000);
    expect(p?.unrealizedCents).toBe(375000 - 225150);
  });

  it("tracks transferred-in units as unknown cost", () => {
    const [p] = positions(
      [
        trade("2026-01-01", "buy", 10, 10000),
        trade("2026-01-02", "in", 10, 0),
        trade("2026-01-03", "sell", 10, 20000),
      ],
      { ABC: 30000 },
    );
    expect(p).toMatchObject({
      qtyE8: 10 * QTY,
      unknownQtyE8: 5 * QTY,
      costCents: 50000,
      avgCents: 10000,
      realizedCents: 50000,
      valueCents: 300000,
      unrealizedCents: 100000,
    });
    const [after] = positions(
      [...(p?.trades ?? []).reverse(), trade("2026-01-04", "out", 4, 0)],
      {},
    );
    expect(after).toMatchObject({
      qtyE8: 6 * QTY,
      unknownQtyE8: 3 * QTY,
      costCents: 30000,
      realizedCents: 50000,
    });
  });

  it("orders trades by date even when entered out of order", () => {
    const [p] = positions(
      [
        trade("2026-03-01", "sell", 10, 20000),
        trade("2026-01-01", "buy", 10, 10000),
      ],
      {},
    );
    expect(p?.qtyE8).toBe(0);
    expect(p?.realizedCents).toBe(100000);
  });

  it("counts cost for unpriced positions in the summary", () => {
    const s = summarize(positions([trade("2026-01-01", "buy", 2, 5000)], {}));
    expect(s).toMatchObject({ valueCents: 10000, unpriced: 1 });
  });

  it("parses and formats fractional quantities", () => {
    expect(parseQty("0.5")).toBe(QTY / 2);
    expect(parseQty("0.00000001")).toBe(1);
    expect(parseQty("1.123456789")).toBeNull();
    expect(parseQty("0")).toBeNull();
    expect(formatQty(150_000_000)).toBe("1.5");
    expect(formatQty(12 * QTY)).toBe("12");
    expect(formatPrice(912345)).toMatch(/^\$9,123\.45$/);
    expect(formatPrice(0.0012)).toMatch(/^\$0\.000012$/);
  });
});

describe("bets", () => {
  it("pays American odds", () => {
    expect(winProfitCents(-110, 11000)).toBe(10000);
    expect(winProfitCents(150, 10000)).toBe(15000);
    expect(betProfitCents(bet("lost", -110))).toBe(-10000);
    expect(betProfitCents(bet("push", -110))).toBe(0);
    expect(impliedProbability(100)).toBe(0.5);
  });

  it("summarizes record, ROI and exposure", () => {
    const s = summarizeBets([
      bet("won", 150),
      bet("lost", -110),
      bet("push", -110),
      bet("pending", 200, 5000),
    ]);
    expect(s).toMatchObject({
      won: 1,
      lost: 1,
      push: 1,
      pending: 1,
      profitCents: 5000,
      settledStakeCents: 20000,
      pendingStakeCents: 5000,
      roi: 0.25,
      winRate: 0.5,
      avgOdds: 120,
    });
  });

  it("counts a bonus bet's stake as the book's, not yours", () => {
    const bonus = (status: Bet["status"]) => ({
      ...bet(status, 400, 10000),
      kind: "bonus" as const,
    });
    expect(betProfitCents(bonus("lost"))).toBe(0);
    expect(betProfitCents(bonus("won"))).toBe(40000);
    const s = summarizeBets([bonus("won"), bonus("lost"), bet("lost", -110)]);
    expect(s).toMatchObject({
      profitCents: 30000,
      bonusProfitCents: 40000,
      settledStakeCents: 10000,
      roi: 3,
    });
    expect(summarizeBets([bonus("pending")]).pendingStakeCents).toBe(0);
    expect(summarizeBets([bonus("lost")]).roi).toBeNull();
  });

  it("dates by the local day, not UTC", () => {
    expect(today(new Date(2026, 11, 16, 23, 30))).toBe("2026-12-16");
    expect(today(new Date(2026, 0, 5, 0, 5))).toBe("2026-01-05");
  });

  it("parses odds", () => {
    expect(parseOdds("-110")).toBe(-110);
    expect(parseOdds("+150")).toBe(150);
    expect(parseOdds("150")).toBe(150);
    expect(parseOdds("99")).toBeNull();
    expect(parseOdds("1.91")).toBeNull();
  });
});
