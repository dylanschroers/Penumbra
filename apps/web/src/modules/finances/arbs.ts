import { ApiError, api, getServerUrl } from "../../api";
import { type Bet, formatOdds, toAmerican } from "./bets";

export interface ArbLeg {
  book: string;
  bookTitle: string;
  outcome: string;
  point: number | null;
  /** Decimal odds, as the book shows them. */
  price: number;
  /** Decimal odds after the book's fee. */
  effective: number;
  /** Share of the total stake. */
  weight: number;
  updated: string | null;
}

export interface Arb {
  id: string;
  eventId: string;
  sport: string;
  event: string;
  commence: string;
  market: "h2h" | "spreads" | "totals";
  /** Return on the total stake, whichever outcome wins. */
  margin: number;
  legs: ArbLeg[];
}

/** What `GET /finances/odds` returns. */
export interface OddsSnapshot {
  asOf: string;
  sports: string[];
  books: string[];
  markets: string[];
  events: number;
  quota: { remaining: number | null; used: number | null };
  skipped: { sport: string; reason: string }[];
  arbs: Arb[];
  lines: Line[];
}

export interface BookPrice {
  book: string;
  bookTitle: string;
  /** Decimal odds, as the book shows them. */
  price: number;
  /** Decimal odds after the book's fee. */
  effective: number;
  updated: string | null;
  /** Dollars the venue will take at this price; exchanges report it. */
  limit: number | null;
}

/** Every book's price for one outcome, best after fees first. */
export interface LineOutcome {
  name: string;
  point: number | null;
  prices: BookPrice[];
}

/** One market and line of a game that has not started. */
export interface Line {
  id: string;
  eventId: string;
  sport: string;
  event: string;
  commence: string;
  market: Arb["market"];
  outcomes: LineOutcome[];
}

export type OddsFetched =
  | { kind: "ready"; snapshot: OddsSnapshot }
  | { kind: "off" }
  | { kind: "error"; message: string };

export async function fetchOdds(refresh: boolean): Promise<OddsFetched> {
  try {
    const snapshot = await api<OddsSnapshot>(
      `/finances/odds${refresh ? "?refresh=1" : ""}`,
    );
    return { kind: "ready", snapshot };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      return { kind: "off" };
    if (error instanceof ApiError)
      return { kind: "error", message: error.message };
    return {
      kind: "error",
      message: `can't reach the server at ${getServerUrl()}`,
    };
  }
}

/** Above this the price is more likely a feed error than an arb. */
export const SUSPECT_MARGIN = 0.05;

export interface LegStake {
  leg: ArbLeg;
  stakeCents: number;
  payoutCents: number;
}

export interface Split {
  legs: LegStake[];
  totalCents: number;
  /** The smallest payout less the total staked. */
  profitCents: number;
}

/** Splits a total so each outcome pays about the same, rounded per leg. */
export function splitStake(
  arb: Arb,
  totalCents: number,
  roundToCents: number,
): Split {
  const step = Math.max(1, Math.round(roundToCents));
  const legs = arb.legs.map((leg) => {
    const stakeCents = Math.max(
      step,
      Math.round((totalCents * leg.weight) / step) * step,
    );
    return {
      leg,
      stakeCents,
      payoutCents: Math.floor(stakeCents * leg.effective),
    };
  });
  const staked = legs.reduce((sum, l) => sum + l.stakeCents, 0);
  const worst = Math.min(...legs.map((l) => l.payoutCents));
  return { legs, totalCents: staked, profitCents: worst - staked };
}

const MARKET_LABEL: Record<Arb["market"], string> = {
  h2h: "Moneyline",
  spreads: "Spread",
  totals: "Total",
};

export const marketLabel = (market: Arb["market"]) =>
  MARKET_LABEL[market] ?? market;

export function outcomeLabel(
  market: Arb["market"],
  name: string,
  point: number | null,
): string {
  if (point === null) return name;
  if (market === "spreads") return `${name} ${point > 0 ? "+" : ""}${point}`;
  return `${name} ${point}`;
}

export const pickLabel = (arb: Arb, leg: ArbLeg) =>
  outcomeLabel(arb.market, leg.outcome, leg.point);

/** One pending bet per leg, as placed. */
export function legBets(
  arb: Arb,
  split: Split,
  date: string,
): Omit<Bet, "id">[] {
  return split.legs.map(({ leg, stakeCents }) => ({
    date,
    sport: arb.sport,
    event: arb.event,
    pick: pickLabel(arb, leg),
    market: marketLabel(arb.market),
    book: leg.bookTitle,
    odds: toAmerican(leg.effective),
    stakeCents,
    status: "pending",
    kind: "cash",
    notes:
      leg.effective === leg.price
        ? `Arb ${(arb.margin * 100).toFixed(2)}%`
        : `Arb ${(arb.margin * 100).toFixed(2)}% · ${formatOdds(toAmerican(leg.price))} at the book, odds here after its fee`,
  }));
}
