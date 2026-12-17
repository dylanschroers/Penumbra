import {
  type BookPrice,
  type Line,
  type LineOutcome,
  marketLabel,
  outcomeLabel,
} from "./arbs";
import { type Bet, formatOdds, toAmerican } from "./bets";

/**
 * A bonus bet stakes the book's money and returns only the winnings. A
 * qualifying bet is your own cash, placed to unlock a promo.
 */
export type PromoKind = "bonus" | "qualifying";

export interface Promo {
  kind: PromoKind;
  /** Feed key of the book holding the promo. */
  book: string;
  amountCents: number;
  /** Decimal; lines priced below it at the promo book are left out. */
  minPrice: number | null;
}

/** Rates as fractions. */
export interface TaxSettings {
  federal: number;
  state: number;
  /** Itemizing lets 90% of gambling losses offset winnings federally (2026+). */
  itemize: boolean;
}

export const DEFAULT_TAX: TaxSettings = {
  federal: 0.22,
  state: 0.05525,
  itemize: false,
};

/** Federal share of gambling losses deductible from 2026 (IRC 165(d)). */
const LOSS_SHARE = 0.9;

interface Outcome {
  /** Taxable winnings if this side wins. */
  winsCents: number;
  /** Stake lost on the other side; a bonus bet's costs nothing. */
  lossCents: number;
  /** Chance it wins, from the best prices on both sides. */
  chance: number;
}

export interface Conversion {
  id: string;
  line: Line;
  promoOutcome: LineOutcome;
  promoPrice: BookPrice;
  hedgeOutcome: LineOutcome;
  hedgePrice: BookPrice;
  promoStakeCents: number;
  hedgeStakeCents: number;
  /** Profit whichever side wins, before tax; the smaller of the two. */
  lockedCents: number;
  /** Expected profit after the tax estimate. */
  afterTaxCents: number;
}

const taxOn = (o: Outcome, tax: TaxSettings) => {
  const deductible = tax.itemize ? o.lossCents * LOSS_SHARE : 0;
  return (
    tax.federal * Math.max(0, o.winsCents - deductible) +
    tax.state * Math.max(0, o.winsCents - o.lossCents)
  );
};

/** Hedge the promo side at `hedge` so both outcomes pay about the same. */
export function convert(
  promo: Promo,
  promoPrice: number,
  hedge: number,
): { hedgeStakeCents: number; ifPromoWins: number; ifHedgeWins: number } {
  const s = promo.amountCents;
  const returned =
    promo.kind === "bonus" ? s * (promoPrice - 1) : s * promoPrice;
  const hedgeStakeCents = Math.round(returned / hedge);
  const promoWinnings = Math.floor(s * (promoPrice - 1));
  const hedgeWinnings = Math.floor(hedgeStakeCents * (hedge - 1));
  const promoCost = promo.kind === "bonus" ? 0 : s;
  return {
    hedgeStakeCents,
    ifPromoWins: promoWinnings - hedgeStakeCents,
    ifHedgeWins: hedgeWinnings - promoCost,
  };
}

/**
 * Every two-way line where the promo book prices a side, hedged at the best
 * other book on the opposite side, best expected after-tax profit first.
 */
export function conversions(
  lines: Line[],
  promo: Promo,
  tax: TaxSettings,
): Conversion[] {
  const out: Conversion[] = [];
  for (const line of lines) {
    if (line.outcomes.length !== 2) continue;
    for (const [i, promoOutcome] of line.outcomes.entries()) {
      const hedgeOutcome = line.outcomes[1 - i];
      const promoPrice = promoOutcome.prices.find((p) => p.book === promo.book);
      const hedgePrice = hedgeOutcome?.prices.find(
        (p) => p.book !== promo.book,
      );
      const bestPromo = promoOutcome.prices[0];
      const bestHedge = hedgeOutcome?.prices[0];
      if (!hedgeOutcome || !promoPrice || !hedgePrice) continue;
      if (!bestPromo || !bestHedge) continue;
      if (promo.minPrice !== null && promoPrice.price < promo.minPrice)
        continue;
      const b = promoPrice.price;
      const h = hedgePrice.effective;
      const result = convert(promo, b, h);
      const promoChance =
        1 /
        bestPromo.effective /
        (1 / bestPromo.effective + 1 / bestHedge.effective);
      const sides: [Outcome, number][] = [
        [
          {
            winsCents: Math.floor(promo.amountCents * (b - 1)),
            lossCents: result.hedgeStakeCents,
            chance: promoChance,
          },
          result.ifPromoWins,
        ],
        [
          {
            winsCents: Math.floor(result.hedgeStakeCents * (h - 1)),
            lossCents: promo.kind === "bonus" ? 0 : promo.amountCents,
            chance: 1 - promoChance,
          },
          result.ifHedgeWins,
        ],
      ];
      const afterTax = sides.reduce(
        (sum, [o, profit]) => sum + o.chance * (profit - taxOn(o, tax)),
        0,
      );
      out.push({
        id: `${line.id}:${promoOutcome.name}`,
        line,
        promoOutcome,
        promoPrice,
        hedgeOutcome,
        hedgePrice,
        promoStakeCents: promo.amountCents,
        hedgeStakeCents: result.hedgeStakeCents,
        lockedCents: Math.min(result.ifPromoWins, result.ifHedgeWins),
        afterTaxCents: Math.round(afterTax),
      });
    }
  }
  return out.sort((a, b) => b.afterTaxCents - a.afterTaxCents);
}

/** The promo bet and its hedge, as placed. */
export function conversionBets(
  c: Conversion,
  promo: Promo,
  date: string,
): Omit<Bet, "id">[] {
  const what = promo.kind === "bonus" ? "Bonus bet" : "Qualifying bet";
  const shared = {
    date,
    sport: c.line.sport,
    event: c.line.event,
    market: marketLabel(c.line.market),
    status: "pending" as const,
  };
  const pick = (o: LineOutcome) => outcomeLabel(c.line.market, o.name, o.point);
  const hedgeFee =
    c.hedgePrice.effective === c.hedgePrice.price
      ? ""
      : ` · ${formatOdds(toAmerican(c.hedgePrice.price))} at the book, odds here after its fee`;
  return [
    {
      ...shared,
      pick: pick(c.promoOutcome),
      book: c.promoPrice.bookTitle,
      odds: toAmerican(c.promoPrice.price),
      stakeCents: c.promoStakeCents,
      kind: promo.kind === "bonus" ? "bonus" : "cash",
      notes: `${what}, hedged at ${c.hedgePrice.bookTitle}`,
    },
    {
      ...shared,
      pick: pick(c.hedgeOutcome),
      book: c.hedgePrice.bookTitle,
      odds: toAmerican(c.hedgePrice.effective),
      stakeCents: c.hedgeStakeCents,
      kind: "cash",
      notes: `Hedge for a ${what.toLowerCase()} at ${c.promoPrice.bookTitle}${hedgeFee}`,
    },
  ];
}
