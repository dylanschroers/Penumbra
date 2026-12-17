import { z } from "zod";
import { AMOUNT_CENTS_MAX, isoDate } from "./transaction";

/** A billion dollars per unit. */
export const PRICE_CENTS_MAX = 100_000_000_000;
/** The largest quantity JavaScript holds exactly, in 1e-8 units. */
export const QTY_E8_MAX = Number.MAX_SAFE_INTEGER;
export const ODDS_MAX = 1_000_000;

const label = (max: number) => z.string().max(max).default("");

export const tickerSymbol = z.string().regex(/^[A-Z0-9.\-/]{1,20}$/);

export const tradeInput = z.object({
  kind: z.enum(["stock", "crypto"]),
  date: isoDate,
  symbol: tickerSymbol,
  side: z.enum(["buy", "sell", "in", "out"]),
  qtyE8: z.number().int().min(1).max(QTY_E8_MAX),
  priceCents: z.number().int().min(0).max(PRICE_CENTS_MAX),
  feeCents: z.number().int().min(0).max(AMOUNT_CENTS_MAX).default(0),
  account: label(100),
  notes: z.string().max(10_000).nullish(),
});

export const priceInput = z.object({
  symbol: tickerSymbol,
  priceCents: z.number().int().min(1).max(PRICE_CENTS_MAX),
});

/** American odds: at least 100 either way. */
export const americanOdds = z
  .number()
  .int()
  .refine(
    (value) => Math.abs(value) >= 100 && Math.abs(value) <= ODDS_MAX,
    "Invalid odds",
  );

export const betInput = z.object({
  date: isoDate,
  sport: label(100),
  event: label(200),
  pick: z.string().min(1).max(200),
  market: label(100),
  book: label(100),
  odds: americanOdds,
  stakeCents: z.number().int().min(1).max(AMOUNT_CENTS_MAX),
  status: z.enum(["pending", "won", "lost", "push", "void"]),
  kind: z.enum(["cash", "bonus"]).default("cash"),
  pair: z.string().min(1).max(64).nullish(),
  startsAt: z.string().datetime().nullish(),
  notes: z.string().max(10_000).nullish(),
});

const owned = {
  id: z.string(),
  userId: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable(),
  rev: z.number().int().nullable(),
};

/** A checklist step's key. */
export const stepKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const checkInput = z.object({
  step: stepKey,
  status: z.enum(["done", "skipped"]),
});

export const promoStages = [
  "fund",
  "qualify",
  "bonus",
  "withdraw",
  "done",
  "skipped",
] as const;

const cents = z.number().int().min(0).max(AMOUNT_CENTS_MAX).default(0);

export const promoInput = z.object({
  book: stepKey,
  offer: label(200),
  offerKind: z.enum(["bet_and_get", "second_chance"]).default("bet_and_get"),
  stage: z.enum(promoStages),
  depositedCents: cents,
  withdrawnCents: cents,
  bonusCount: z.number().int().min(0).max(1_000).default(0),
  bonusCents: cents,
  nextExpiry: z.string().datetime().nullish(),
  notes: z.string().max(10_000).nullish(),
});

export const syncTrade = tradeInput.extend(owned);
export const syncBet = betInput.extend(owned);
/** `id` is the symbol. */
export const syncPrice = z.object({
  ...owned,
  id: tickerSymbol,
  priceCents: priceInput.shape.priceCents,
});

/** `id` is the book's feed key. */
export const syncPromo = promoInput
  .omit({ book: true })
  .extend({ ...owned, id: stepKey });

/** `id` is the step's key. */
export const syncCheck = z.object({
  ...owned,
  id: stepKey,
  status: checkInput.shape.status,
});

export type TradeInput = z.input<typeof tradeInput>;
export type CheckInput = z.input<typeof checkInput>;
export type PromoInput = z.input<typeof promoInput>;
export type SyncPromo = z.infer<typeof syncPromo>;
export type SyncCheck = z.infer<typeof syncCheck>;
export type PriceInput = z.input<typeof priceInput>;
export type BetInput = z.input<typeof betInput>;
export type SyncTrade = z.infer<typeof syncTrade>;
export type SyncBet = z.infer<typeof syncBet>;
export type SyncPrice = z.infer<typeof syncPrice>;
