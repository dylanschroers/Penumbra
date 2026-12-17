import { describe, expect, it } from "vitest";
import type { BookPrice, Line } from "./arbs";
import { conversionBets, conversions, convert, type Promo } from "./convert";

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
});

const line = (home: BookPrice[], away: BookPrice[]): Line => ({
  id: "e1:h2h:",
  eventId: "e1",
  sport: "NBA",
  event: "Knicks at Celtics",
  commence: "2026-12-17T00:00:00Z",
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
      conversions([line([price("nv", 5)], [price("px", 1.25)])], bonus, noTax),
    ).toEqual([]);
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
