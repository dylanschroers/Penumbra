export type BetStatus = "pending" | "won" | "lost" | "push" | "void";
/** A bonus bet is staked with the book's money: losing it costs nothing. */
export type BetKind = "cash" | "bonus";

export const BET_STATUSES: BetStatus[] = [
  "pending",
  "won",
  "lost",
  "push",
  "void",
];

export interface Bet {
  id: string;
  /** YYYY-MM-DD, when the bet was placed. */
  date: string;
  sport: string;
  event: string;
  /** What was bet on, e.g. "Chiefs -3.5". */
  pick: string;
  market: string;
  book: string;
  /** American odds, e.g. -110 or +150. */
  odds: number;
  stakeCents: number;
  status: BetStatus;
  kind: BetKind;
  /** Shared by a promo bet and its hedge. */
  pair?: string | null;
  /** When the game starts. */
  startsAt?: string | null;
  notes: string | null;
}

/** Profit on a winning bet, stake not included. */
export function winProfitCents(odds: number, stakeCents: number): number {
  return Math.round(
    odds > 0 ? (stakeCents * odds) / 100 : (stakeCents * 100) / -odds,
  );
}

/** Settled profit or loss; zero while pending, on push or void, and on a lost bonus bet. */
export function betProfitCents(bet: Bet): number {
  if (bet.status === "won") return winProfitCents(bet.odds, bet.stakeCents);
  if (bet.status === "lost" && bet.kind !== "bonus") return -bet.stakeCents;
  return 0;
}

export const toDecimal = (odds: number) =>
  odds > 0 ? 1 + odds / 100 : 1 + 100 / -odds;

export const toAmerican = (decimal: number) =>
  Math.round(decimal >= 2 ? (decimal - 1) * 100 : -100 / (decimal - 1));

/** Break-even win rate implied by the odds, 0 to 1. */
export const impliedProbability = (odds: number) =>
  odds > 0 ? 100 / (odds + 100) : -odds / (-odds + 100);

export interface BetSummary {
  won: number;
  lost: number;
  push: number;
  pending: number;
  /** Your own stake on won and lost bets; bonus bets stake none. */
  settledStakeCents: number;
  pendingStakeCents: number;
  profitCents: number;
  /** What settled bonus bets paid. */
  bonusProfitCents: number;
  /** Profit over settled stake, or null with nothing settled. */
  roi: number | null;
  winRate: number | null;
  avgOdds: number | null;
}

export function summarizeBets(list: readonly Bet[]): BetSummary {
  const s: BetSummary = {
    won: 0,
    lost: 0,
    push: 0,
    pending: 0,
    settledStakeCents: 0,
    pendingStakeCents: 0,
    profitCents: 0,
    bonusProfitCents: 0,
    roi: null,
    winRate: null,
    avgOdds: null,
  };
  let oddsSum = 0;
  for (const b of list) {
    const own = b.kind === "bonus" ? 0 : b.stakeCents;
    if (b.status === "pending") {
      s.pending++;
      s.pendingStakeCents += own;
      continue;
    }
    if (b.status === "push") s.push++;
    if (b.status !== "won" && b.status !== "lost") continue;
    if (b.status === "won") s.won++;
    else s.lost++;
    s.settledStakeCents += own;
    s.profitCents += betProfitCents(b);
    if (b.kind === "bonus") s.bonusProfitCents += betProfitCents(b);
    oddsSum += toDecimal(b.odds);
  }
  const decided = s.won + s.lost;
  if (decided > 0) {
    s.winRate = s.won / decided;
    s.roi =
      s.settledStakeCents > 0 ? s.profitCents / s.settledStakeCents : null;
    s.avgOdds = toAmerican(oddsSum / decided);
  }
  return s;
}

/** "-110" or "+150" or "150". At least 100 either way. */
export function parseOdds(text: string): number | null {
  const m = /^\s*([+-]?)(\d{3,6})\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[2]);
  if (n < 100) return null;
  return m[1] === "-" ? -n : n;
}

export const formatOdds = (odds: number) => (odds > 0 ? `+${odds}` : `${odds}`);
