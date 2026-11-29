import { describe, expect, it } from "vitest";
import {
  byDay,
  centsToInput,
  formatCents,
  parseCents,
  shiftMonth,
  spendByCategory,
  type Transaction,
  totals,
} from "./model";
import { sampleTransactions } from "./sample";

const tx = (date: string, amountCents: number, category = ""): Transaction => ({
  id: `${date}${amountCents}`,
  date,
  amountCents,
  payee: "p",
  category,
  notes: null,
});

describe("finances model", () => {
  it("parses amounts to whole cents", () => {
    expect(parseCents("12")).toBe(1200);
    expect(parseCents("12.5")).toBe(1250);
    expect(parseCents(" 0.07 ")).toBe(7);
    expect(parseCents("0")).toBeNull();
    expect(parseCents("1.234")).toBeNull();
    expect(parseCents("-3")).toBeNull();
    expect(parseCents("abc")).toBeNull();
  });

  it("round-trips amounts through the edit field", () => {
    expect(centsToInput(-1250)).toBe("12.50");
    expect(centsToInput(7)).toBe("0.07");
    expect(parseCents(centsToInput(-145000))).toBe(145000);
  });

  it("totals money in and out", () => {
    expect(totals([tx("2026-11-01", 5000), tx("2026-11-02", -1250)])).toEqual({
      inCents: 5000,
      outCents: 1250,
      netCents: 3750,
    });
  });

  it("ranks spend by category and ignores income", () => {
    const list = [
      tx("2026-11-01", -500, "Food"),
      tx("2026-11-01", -900, "Rent"),
      tx("2026-11-02", -700, "Food"),
      tx("2026-11-02", 9999, "Income"),
      tx("2026-11-03", -100, " "),
    ];
    expect(spendByCategory(list)).toEqual([
      { category: "Food", cents: 1200 },
      { category: "Rent", cents: 900 },
      { category: "Uncategorized", cents: 100 },
    ]);
  });

  it("groups by day, newest first", () => {
    const days = byDay([
      tx("2026-11-01", -1),
      tx("2026-11-03", -2),
      tx("2026-11-01", -3),
    ]);
    expect(days.map((d) => d.date)).toEqual(["2026-11-03", "2026-11-01"]);
    expect(days[1]?.items.map((t) => t.amountCents)).toEqual([-3, -1]);
  });

  it("steps months across a year boundary", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  });

  it("signs formatted amounts", () => {
    expect(formatCents(-1250, true)).toMatch(/^−\$12\.50$/);
    expect(formatCents(1250, true)).toMatch(/^\+\$12\.50$/);
  });

  it("makes the same sample every time, ending today", () => {
    const today = new Date("2026-11-29T12:00:00Z");
    const a = sampleTransactions(today);
    expect(a).toEqual(sampleTransactions(today));
    expect(
      a.every((t) => t.date <= "2026-11-29" && t.date >= "2026-09-01"),
    ).toBe(true);
  });
});
