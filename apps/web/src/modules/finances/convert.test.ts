import { describe, expect, it } from "vitest";
import type { BookPrice, Line } from "./arbs";
import {
  conversionBets,
  conversions,
  convert,
  MIN_LEAD_MS,
  type Promo,
} from "./convert";

const price = (
  book: string,
  decimal: number,
  effective = decimal,
): BookPrice => ({
  book,
  bookTitle: book.toUpperCase(),
  price: decimal,
  effective,
  updated: null,
  limit: null,
});

const line = (home: BookPrice[], away: BookPrice[]): Line => ({
  id: "e1:h2h:",
  eventId: "e1",
  sport: "NBA",
  event: "Knicks at Celtics",
  commence: "2030-01-01T00:00:00Z",
  market: "h2h",
  outcomes: [
    { name: "Knicks", point: null, prices: home },
    { name: "Celtics", point: null, prices: away },
  ],
});

const bonus: Promo = {
  kind: "bonus",
  book: "dk",
  amountCents: 10_000,
  minPrice: null,
};
const noTax = { federal: 0, state: 0, itemize: false };

describe("convert", () => {
  it("hedges a bonus bet so both sides lock the same profit", () => {
    expect(convert(bonus, 5, 1.25)).toEqual({
      hedgeStakeCents: 32_000,
      ifPromoWins: 8_000,
      ifHedgeWins: 8_000,
    });
  });

  it("hedges a qualifying bet for the smallest loss", () => {
    const qualifying = { ...bonus, kind: "qualifying" as const };
    expect(convert(qualifying, 2.1, 1.85)).toEqual({
      hedgeStakeCents: 11_351,
      ifPromoWins: -351,
      ifHedgeWins: -352,
    });
  });
});

describe("convert, second chance", () => {
  it("hedges so a loss refunds as bonus bets worth 70%", () => {
    const sc: Promo = { ...bonus, kind: "second_chance" };
    const r = convert(sc, 5, 1.25);
    expect(r.hedgeStakeCents).toBe(Math.round((10_000 * (5 - 0.7)) / 1.25));
    expect(Math.abs(r.ifPromoWins - r.ifHedgeWins)).toBeLessThanOrEqual(1);
    expect(r.ifPromoWins).toBe(40_000 - 34_400);
  });
});

describe("conversions", () => {
  it("hedges at another book and ranks by expected after-tax profit", () => {
    const lines = [
      line(
        [price("dk", 5), price("nv", 4.8)],
        [price("nv", 1.25), price("dk", 1.2)],
      ),
    ];
    const [best, other] = conversions(lines, bonus, noTax);
    expect(best).toMatchObject({
      promoOutcome: { name: "Knicks" },
      hedgePrice: { book: "nv" },
      hedgeStakeCents: 32_000,
      lockedCents: 8_000,
      afterTaxCents: 8_000,
    });
    expect(other?.promoOutcome.name).toBe("Celtics");
    expect(other?.lockedCents).toBeLessThan(8_000);
  });

  it("estimates tax on gross winnings, less losses only when itemizing", () => {
    const lines = [line([price("dk", 5)], [price("nv", 1.25)])];
    const tax = { federal: 0.22, state: 0.05, itemize: false };
    expect(conversions(lines, bonus, tax)[0]?.afterTaxCents).toBe(4_432);
    expect(
      conversions(lines, bonus, { ...tax, itemize: true })[0]?.afterTaxCents,
    ).toBe(5_699);
  });

  it("hedges after the exchange's fee and skips lines under the minimum odds", () => {
    const lines = [line([price("dk", 3)], [price("px", 1.6, 1.588)])];
    const [c] = conversions(lines, bonus, noTax);
    expect(c?.hedgeStakeCents).toBe(Math.round(20_000 / 1.588));
    expect(conversions(lines, { ...bonus, minPrice: 3.5 }, noTax)).toEqual([]);
  });

  it("needs the promo book on one side and another book on the other", () => {
    expect(
      conversions([line([price("dk", 5)], [price("dk", 1.25)])], bonus, noTax),
    ).toEqual([]);
    expect(
      conversions(
        [line([price("novig", 5)], [price("prophetx", 1.25)])],
        bonus,
        noTax,
      ),
    ).toEqual([]);
  });

  it("leaves out games under two hours away", () => {
    const lines = [line([price("dk", 5)], [price("nv", 1.25)])];
    const starts = Date.parse("2030-01-01T00:00:00Z");
    expect(
      conversions(lines, bonus, noTax, { now: starts - MIN_LEAD_MS - 1 }),
    ).toHaveLength(1);
    expect(
      conversions(lines, bonus, noTax, { now: starts - MIN_LEAD_MS + 60_000 }),
    ).toEqual([]);
  });

  it("skips a hedge venue without the depth, and keeps to allowed venues", () => {
    const thin = { ...price("nv", 1.3), limit: 200 };
    const deep = { ...price("px", 1.25), limit: 5_000 };
    const lines = [line([price("dk", 5)], [thin, deep, price("fd", 1.4)])];
    const [c] = conversions(
      lines,
      { ...bonus, hedgeBooks: ["nv", "px"] },
      noTax,
    );
    expect(c?.hedgePrice.book).toBe("px");
    expect(c?.hedgeLimit).toBe(5_000);
  });

  it("prices a book that isn't on the feed at the best other sportsbook", () => {
    const lines = [
      line([price("fd", 4.8), price("nv", 5.2)], [price("nv", 1.25)]),
    ];
    const [c] = conversions(lines, { ...bonus, book: "bet365" }, noTax);
    expect(c).toMatchObject({
      estimated: true,
      promoPrice: { book: "bet365", price: 4.8 },
    });
  });

  it("uses moneylines only", () => {
    const spread = {
      ...line([price("dk", 5)], [price("nv", 1.25)]),
      market: "spreads" as const,
    };
    expect(conversions([spread], bonus, noTax)).toEqual([]);
  });

  it("logs a bonus bet that costs nothing if it loses, and its hedge", () => {
    const lines = [line([price("dk", 5)], [price("px", 1.26, 1.25)])];
    const [c] = conversions(lines, bonus, noTax);
    if (!c) throw new Error("no conversion");
    const [promoBet, hedgeBet] = conversionBets(c, bonus, "2026-12-16");
    expect(promoBet).toMatchObject({
      pick: "Knicks",
      book: "DK",
      odds: 400,
      stakeCents: 10_000,
      kind: "bonus",
      market: "Moneyline",
    });
    expect(hedgeBet).toMatchObject({
      pick: "Celtics",
      book: "PX",
      odds: -400,
      stakeCents: 32_000,
      kind: "cash",
    });
    expect(hedgeBet?.notes).toContain("after its fee");
  });
});
