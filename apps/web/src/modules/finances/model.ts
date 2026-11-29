/** Matches the `transactions` table planned in docs/FINANCES.md, slice 2. */
export interface Transaction {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** Negative is money out. */
  amountCents: number;
  payee: string;
  category: string;
  notes: string | null;
}

/** YYYY-MM */
export const monthOf = (date: string) => date.slice(0, 7);

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)).toLocaleDateString(
    undefined,
    { month: "long", year: "numeric", timeZone: "UTC" },
  );
}

export interface Totals {
  inCents: number;
  outCents: number;
  netCents: number;
}

export function totals(list: readonly Transaction[]): Totals {
  let inCents = 0;
  let outCents = 0;
  for (const t of list) {
    if (t.amountCents >= 0) inCents += t.amountCents;
    else outCents -= t.amountCents;
  }
  return { inCents, outCents, netCents: inCents - outCents };
}

/** Money out per category, largest first. */
export function spendByCategory(
  list: readonly Transaction[],
): { category: string; cents: number }[] {
  const sums = new Map<string, number>();
  for (const t of list) {
    if (t.amountCents >= 0) continue;
    const key = t.category.trim() || "Uncategorized";
    sums.set(key, (sums.get(key) ?? 0) - t.amountCents);
  }
  return [...sums]
    .map(([category, cents]) => ({ category, cents }))
    .sort((a, b) => b.cents - a.cents);
}

/** Newest day first; within a day, newest entry first. */
export function byDay(
  list: readonly Transaction[],
): { date: string; items: Transaction[] }[] {
  const days = new Map<string, Transaction[]>();
  for (const t of [...list].reverse()) {
    const day = days.get(t.date);
    if (day) day.push(t);
    else days.set(t.date, [t]);
  }
  return [...days]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([date, items]) => ({ date, items }));
}

/** "12.50" or "12" → 1250. Null for anything that isn't a positive amount. */
export function parseCents(text: string): number | null {
  const m = /^\s*(\d{1,9})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

const money = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
});

export function formatCents(cents: number, signed = false): string {
  const text = money.format(Math.abs(cents) / 100);
  if (!signed || cents === 0) return cents < 0 ? `−${text}` : text;
  return cents < 0 ? `−${text}` : `+${text}`;
}

/** 1250 → "12.50", for editing an amount. Sign is dropped. */
export function centsToInput(cents: number): string {
  const abs = Math.abs(cents);
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
