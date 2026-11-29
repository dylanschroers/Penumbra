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
