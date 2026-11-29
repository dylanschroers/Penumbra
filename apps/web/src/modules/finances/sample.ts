import type { Bet } from "./bets";
import { QTY, type Trade } from "./holdings";
import type { Transaction } from "./model";

const RECURRING: [
  day: number,
  payee: string,
  category: string,
  cents: number,
][] = [
  [1, "Rent", "Housing", -145000],
  [3, "Electric company", "Utilities", -8640],
  [5, "Paycheck", "Income", 284500],
  [8, "Internet provider", "Utilities", -6500],
  [12, "Phone plan", "Utilities", -4500],
  [15, "Streaming service", "Subscriptions", -1549],
  [19, "Paycheck", "Income", 284500],
  [21, "Gym", "Health", -3999],
  [26, "Cloud storage", "Subscriptions", -299],
];

const EVERYDAY: [payee: string, category: string, min: number, max: number][] =
  [
    ["Grocery store", "Groceries", 3500, 14000],
    ["Farmers market", "Groceries", 1200, 4000],
    ["Coffee shop", "Eating out", 450, 1200],
    ["Taco place", "Eating out", 1400, 3200],
    ["Pizza delivery", "Eating out", 2200, 4100],
    ["Gas station", "Transport", 3000, 6500],
    ["Transit card", "Transport", 2000, 4000],
    ["Hardware store", "Home", 1500, 9000],
    ["Bookstore", "Shopping", 1200, 4500],
    ["Online order", "Shopping", 1800, 12000],
    ["Pharmacy", "Health", 800, 3500],
  ];

/** Deterministic, so the preview looks the same on every load. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** About three months of made-up activity, ending today. */
export function sampleTransactions(today = new Date()): Transaction[] {
  const rand = rng(42);
  const out: Transaction[] = [];
  const end = today.toISOString().slice(0, 10);
  for (let back = 2; back >= 0; back--) {
    const first = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1),
    );
    const days = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
    for (let day = 1; day <= days; day++) {
      const date = new Date(
        Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), day),
      )
        .toISOString()
        .slice(0, 10);
      if (date > end) break;
      for (const [d, payee, category, cents] of RECURRING) {
        if (d === day) {
          out.push({
            id: `s${out.length}`,
            date,
            amountCents: cents,
            payee,
            category,
            notes: null,
          });
        }
      }
      const count = rand() < 0.35 ? 0 : rand() < 0.7 ? 1 : 2;
      for (let i = 0; i < count; i++) {
        const pick = EVERYDAY[Math.floor(rand() * EVERYDAY.length)];
        if (!pick) continue;
        const [payee, category, min, max] = pick;
        out.push({
          id: `s${out.length}`,
          date,
          amountCents: -Math.round(min + rand() * (max - min)),
          payee,
          category,
          notes: null,
        });
      }
    }
  }
  return out;
}

/** Sample trades step aside once a real account is connected. */
export const SAMPLE = "sample:";

const daysAgo = (today: Date, n: number) =>
  new Date(today.getTime() - n * 86_400_000).toISOString().slice(0, 10);

const TRADES: [
  kind: Trade["kind"],
  daysAgo: number,
  symbol: string,
  side: Trade["side"],
  qty: number,
  priceCents: number,
  feeCents: number,
  account: string,
][] = [
  ["stock", 340, "VTI", "buy", 20, 24812, 0, "Brokerage"],
  ["stock", 310, "AAPL", "buy", 15, 18740, 0, "Brokerage"],
  ["stock", 280, "MSFT", "buy", 8, 41265, 0, "Brokerage"],
  ["stock", 250, "VTI", "buy", 10, 26130, 0, "Roth IRA"],
  ["stock", 210, "NVDA", "buy", 25, 9875, 0, "Brokerage"],
  ["stock", 160, "AAPL", "sell", 5, 22410, 0, "Brokerage"],
  ["stock", 120, "VTI", "buy", 10, 27905, 0, "Roth IRA"],
  ["stock", 90, "NVDA", "sell", 10, 13220, 0, "Brokerage"],
  ["stock", 60, "SCHD", "buy", 40, 2788, 0, "Roth IRA"],
  ["stock", 25, "MSFT", "buy", 4, 43810, 0, "Brokerage"],
  ["crypto", 330, "BTC", "buy", 0.05, 6_215_000, 1550, "Coinbase"],
  ["crypto", 300, "ETH", "buy", 1.2, 318_000, 950, "Coinbase"],
  ["crypto", 240, "SOL", "buy", 15, 14_250, 530, "Kraken"],
  ["crypto", 200, "BTC", "buy", 0.03, 7_020_000, 1050, "Coinbase"],
  ["crypto", 140, "ETH", "sell", 0.4, 362_500, 725, "Coinbase"],
  ["crypto", 95, "SOL", "sell", 5, 18_840, 470, "Kraken"],
  ["crypto", 40, "BTC", "buy", 0.012, 9_480_000, 570, "Coinbase"],
];

export function sampleTrades(today = new Date()): Trade[] {
  return TRADES.map(
    ([kind, back, symbol, side, qty, priceCents, feeCents, account], i) => ({
      id: `${SAMPLE}t${i}`,
      kind,
      date: daysAgo(today, back),
      symbol,
      side,
      qtyE8: Math.round(qty * QTY),
      priceCents,
      feeCents,
      account,
      notes: null,
    }),
  );
}

/** Entered by hand; there is no price feed. */
export const samplePrices: Record<string, number> = {
  VTI: 30148,
  AAPL: 23415,
  MSFT: 42290,
  NVDA: 14630,
  SCHD: 2851,
  BTC: 9_125_000,
  ETH: 341_250,
  SOL: 16_870,
};

const BETS: [
  daysAgo: number,
  sport: string,
  event: string,
  pick: string,
  market: string,
  book: string,
  odds: number,
  stakeCents: number,
  status: Bet["status"],
][] = [
  [
    62,
    "NFL",
    "Bills at Dolphins",
    "Bills -2.5",
    "Spread",
    "DraftKings",
    -110,
    2200,
    "won",
  ],
  [
    55,
    "NFL",
    "Packers at Bears",
    "Over 44.5",
    "Total",
    "FanDuel",
    -105,
    2100,
    "lost",
  ],
  [
    49,
    "NBA",
    "Celtics at Knicks",
    "Knicks ML",
    "Moneyline",
    "DraftKings",
    135,
    1500,
    "won",
  ],
  [
    47,
    "NFL",
    "Chiefs at Raiders",
    "Chiefs -7",
    "Spread",
    "FanDuel",
    -110,
    3300,
    "push",
  ],
  [
    41,
    "NBA",
    "Lakers at Suns",
    "Under 228.5",
    "Total",
    "BetMGM",
    -110,
    1100,
    "lost",
  ],
  [
    34,
    "NFL",
    "3-leg Sunday parlay",
    "Eagles ML, Lions -3, Over 47",
    "Parlay",
    "DraftKings",
    595,
    1000,
    "lost",
  ],
  [
    30,
    "NHL",
    "Rangers at Bruins",
    "Bruins ML",
    "Moneyline",
    "FanDuel",
    -145,
    2900,
    "won",
  ],
  [
    27,
    "NFL",
    "Cowboys at Giants",
    "Cowboys -4",
    "Spread",
    "BetMGM",
    -108,
    2160,
    "won",
  ],
  [
    20,
    "NBA",
    "Nuggets at Warriors",
    "Jokic over 27.5 pts",
    "Player prop",
    "DraftKings",
    -120,
    1200,
    "won",
  ],
  [
    16,
    "NFL",
    "Ravens at Steelers",
    "Steelers +3.5",
    "Spread",
    "FanDuel",
    -115,
    2300,
    "lost",
  ],
  [
    12,
    "NCAAF",
    "Michigan at Ohio State",
    "Ohio State -6.5",
    "Spread",
    "DraftKings",
    -110,
    1650,
    "won",
  ],
  [
    9,
    "NBA",
    "Bucks at Heat",
    "Heat ML",
    "Moneyline",
    "BetMGM",
    160,
    1000,
    "lost",
  ],
  [
    5,
    "NFL",
    "49ers at Seahawks",
    "Under 45.5",
    "Total",
    "FanDuel",
    -110,
    2200,
    "won",
  ],
  [
    2,
    "NFL",
    "Bengals at Browns",
    "Bengals -3",
    "Spread",
    "DraftKings",
    -118,
    2360,
    "pending",
  ],
  [
    1,
    "NBA",
    "Mavericks at Thunder",
    "Thunder -5.5",
    "Spread",
    "FanDuel",
    -110,
    1100,
    "pending",
  ],
  [
    0,
    "NHL",
    "Oilers at Flames",
    "Over 6.5",
    "Total",
    "BetMGM",
    105,
    1000,
    "pending",
  ],
];

export function sampleBets(today = new Date()): Bet[] {
  return BETS.map(
    (
      [back, sport, event, pick, market, book, odds, stakeCents, status],
      i,
    ) => ({
      id: `b${i}`,
      date: daysAgo(today, back),
      sport,
      event,
      pick,
      market,
      book,
      odds,
      stakeCents,
      status,
      notes: null,
    }),
  );
}
