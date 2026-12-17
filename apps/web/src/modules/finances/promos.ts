import { type Bet, betProfitCents } from "./bets";
import type { PromoKind } from "./convert";

export type Stage =
  | "fund"
  | "qualify"
  | "bonus"
  | "withdraw"
  | "done"
  | "skipped";
export type OfferKind = "bet_and_get" | "second_chance";

/** A promo's stored state, as the `promos` table holds it. */
export interface Promo {
  book: string;
  offer: string;
  offerKind: OfferKind;
  stage: Stage;
  depositedCents: number;
  withdrawnCents: number;
  bonusCount: number;
  bonusCents: number;
  nextExpiry: string | null;
  notes: string | null;
}

export interface Book {
  /** The `promos` row id. */
  key: string;
  title: string;
  /** The odds feed's key; absent for a book the feed doesn't carry. */
  feedKey?: string;
  offer: string;
  offerKind: OfferKind;
  /** Stake of the bet that unlocks the offer, in cents. */
  qualifyCents: number;
  /** American; the promo's own minimum odds, where it has one. */
  minOdds?: number;
}

/** New Jersey's books, in the order the checklist works them. Offers from review sites, December 2026: check the current terms. */
export const BOOKS: Book[] = [
  {
    key: "fanduel",
    title: "FanDuel",
    feedKey: "fanduel",
    offer:
      "Bet $5, get $20 in bonus bets a day for 10 days, each lasting 24 hours",
    offerKind: "bet_and_get",
    qualifyCents: 500,
  },
  {
    key: "draftkings",
    title: "DraftKings",
    feedKey: "draftkings",
    offer:
      "Bet $5 at −500 or longer, get $150 in three $50 bonus bets over 14 days",
    offerKind: "bet_and_get",
    qualifyCents: 500,
    minOdds: -500,
  },
  {
    key: "caesars",
    title: "Caesars",
    feedKey: "williamhill_us",
    offer: "Up to $250 in bonus bets",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
  {
    key: "fanatics",
    title: "Fanatics",
    feedKey: "fanatics",
    offer: "$350 in FanCash over 7 days, or a bet match up to $1,000",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
  {
    key: "bet365",
    title: "bet365",
    offer:
      "Bet $10, get $200 in bonus bets and 50 spins; claim by Dec 30, 6:30 PM",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
  {
    key: "betmgm",
    title: "BetMGM",
    feedKey: "betmgm",
    offer: "First bet back as bonus bets if it loses, up to $1,500",
    offerKind: "second_chance",
    qualifyCents: 50_000,
  },
  {
    key: "hardrock",
    title: "Hard Rock",
    feedKey: "hardrockbet",
    offer: "Up to $500 in no-sweat bets over 10 days",
    offerKind: "second_chance",
    qualifyCents: 10_000,
  },
  {
    key: "betrivers",
    title: "BetRivers",
    feedKey: "betrivers",
    offer: "Second-chance first bet, $250 to $500",
    offerKind: "second_chance",
    qualifyCents: 25_000,
  },
  {
    key: "thescore",
    title: "theScore Bet",
    feedKey: "espnbet",
    offer: "Smaller first-bet offer",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
  {
    key: "bally",
    title: "Bally Bet",
    feedKey: "ballybet",
    offer: "Smaller first-bet offer",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
  {
    key: "betparx",
    title: "betPARX",
    feedKey: "betparx",
    offer: "Smaller first-bet offer",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
  {
    key: "borgata",
    title: "Borgata",
    offer: "Smaller first-bet offer",
    offerKind: "bet_and_get",
    qualifyCents: 1_000,
  },
];

export const STAGES: { stage: Stage; label: string }[] = [
  { stage: "fund", label: "Fund" },
  { stage: "qualify", label: "Qualify" },
  { stage: "bonus", label: "Bonus" },
  { stage: "withdraw", label: "Withdraw" },
  { stage: "done", label: "Done" },
];

/** A book's promo row, or the empty one it starts from. */
export function promoFor(book: Book, rows: Record<string, Promo>): Promo {
  return (
    rows[book.key] ?? {
      book: book.key,
      offer: book.offer,
      offerKind: book.offerKind,
      stage: "fund",
      depositedCents: 0,
      withdrawnCents: 0,
      bonusCount: 0,
      bonusCents: 0,
      nextExpiry: null,
      notes: null,
    }
  );
}

/** Share of promo profit to keep for tax: worst case, gross winnings taxed at about 22% plus NJ. */
export const SET_ASIDE = 0.5;

export interface BookProgress {
  /** Bonus bets converted: logged bonus-kind promo legs at this book. */
  converted: number;
  /** Bonus bets received and not yet converted. */
  left: number;
  /** Settled profit of every pair started at this book, both legs. */
  profitCents: number;
  /** Profit locked by pairs still pending, before tax. */
  pendingPairs: number;
  setAsideCents: number;
  /** Withdrawn less deposited: what the book has paid back so far. */
  netCashCents: number;
}

export function progressFor(
  book: Book,
  promo: Promo,
  bets: Bet[],
): BookProgress {
  const legs = bets.filter((b) => b.pair && b.book === book.title);
  const pairs = new Set(legs.map((b) => b.pair));
  const inPairs = bets.filter((b) => b.pair && pairs.has(b.pair));
  const converted = legs.filter((b) => b.kind === "bonus").length;
  const profitCents = inPairs.reduce((sum, b) => sum + betProfitCents(b), 0);
  return {
    converted,
    left: Math.max(0, promo.bonusCount - converted),
    profitCents,
    pendingPairs: new Set(
      inPairs.filter((b) => b.status === "pending").map((b) => b.pair),
    ).size,
    setAsideCents: Math.max(0, Math.round(profitCents * SET_ASIDE)),
    netCashCents: promo.withdrawnCents - promo.depositedCents,
  };
}

export type NextAction =
  | { kind: "deposit"; text: string }
  | { kind: "qualify"; text: string; promo: PromoKind; amountCents: number }
  | { kind: "convert"; text: string; amountCents: number }
  | { kind: "await"; text: string }
  | { kind: "withdraw"; text: string }
  | { kind: "done"; text: string };

const dollars = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function nextAction(
  book: Book,
  promo: Promo,
  progress: BookProgress,
): NextAction {
  switch (promo.stage) {
    case "fund":
      return {
        kind: "deposit",
        text: `Join ${book.title} and deposit at least ${dollars(book.qualifyCents)}`,
      };
    case "qualify":
      return book.offerKind === "second_chance"
        ? {
            kind: "qualify",
            promo: "second_chance",
            amountCents: book.qualifyCents,
            text: `Place the first bet at ${book.title} at long odds and hedge it on Novig`,
          }
        : {
            kind: "qualify",
            promo: "qualifying",
            amountCents: book.qualifyCents,
            text: `Place the ${dollars(book.qualifyCents)} qualifying bet at ${book.title} and hedge it on Novig`,
          };
    case "bonus": {
      if (progress.left > 0) {
        const each = Math.round(
          promo.bonusCents / Math.max(1, promo.bonusCount),
        );
        return {
          kind: "convert",
          amountCents: each,
          text: `Convert a ${dollars(each)} bonus bet (${progress.left} left)`,
        };
      }
      return {
        kind: "await",
        text:
          promo.bonusCount === 0
            ? "Record the bonus bets when they land"
            : "All bonus bets converted: withdraw, or record more if they land",
      };
    }
    case "withdraw":
      return {
        kind: "withdraw",
        text: `Withdraw everything from ${book.title}`,
      };
    case "done":
      return { kind: "done", text: "Done" };
    case "skipped":
      return { kind: "done", text: "Skipped" };
  }
}

export interface Unhedged {
  bet: Bet;
  /** Ms until the game starts, negative once it has. */
  startsInMs: number | null;
}

/** Pending promo bets with no hedge logged beside them, soonest game first. */
export function unhedged(bets: Bet[], now = Date.now()): Unhedged[] {
  const sizes = new Map<string, number>();
  for (const b of bets)
    if (b.pair) sizes.set(b.pair, (sizes.get(b.pair) ?? 0) + 1);
  return bets
    .filter((b) => b.pair && b.status === "pending" && sizes.get(b.pair) === 1)
    .map((bet) => ({
      bet,
      startsInMs: bet.startsAt ? Date.parse(bet.startsAt) - now : null,
    }))
    .sort((a, b) => (a.startsInMs ?? Infinity) - (b.startsInMs ?? Infinity));
}

/** Books whose next bonus expires within a day. */
export function expiringSoon(
  promos: Promo[],
  now = Date.now(),
): { promo: Promo; inMs: number }[] {
  return promos
    .filter((p) => p.stage === "bonus" && p.nextExpiry)
    .map((promo) => ({ promo, inMs: Date.parse(promo.nextExpiry ?? "") - now }))
    .filter(({ inMs }) => inMs < 24 * 3_600_000)
    .sort((a, b) => a.inMs - b.inMs);
}

export function formatIn(ms: number): string {
  if (ms <= 0) return "now";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/** The other team in "Away at Home", given one of them. */
export function otherTeam(event: string, team: string): string | null {
  const [away, home] = event.split(" at ");
  if (!away || !home) return null;
  if (away === team) return home;
  if (home === team) return away;
  return null;
}
