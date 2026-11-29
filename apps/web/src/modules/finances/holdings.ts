/** Quantities are integers in 1e-8 units, so 0.5 BTC is 50_000_000. */
export const QTY = 100_000_000;

export type AssetKind = "stock" | "crypto";

export interface Trade {
  id: string;
  kind: AssetKind;
  /** YYYY-MM-DD */
  date: string;
  symbol: string;
  side: "buy" | "sell";
  qtyE8: number;
  /** Per whole unit. */
  priceCents: number;
  feeCents: number;
  account: string;
  notes: string | null;
}

export interface Position {
  symbol: string;
  qtyE8: number;
  /** What is still held cost, fees included, average cost method. */
  costCents: number;
  avgCents: number;
  realizedCents: number;
  priceCents: number | null;
  valueCents: number | null;
  unrealizedCents: number | null;
  trades: Trade[];
}

const byDate = (a: Trade, b: Trade) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : 0;

/**
 * Average cost: a sale realizes proceeds minus fees minus the average cost of
 * the units sold. Selling more than is held only sells what is held.
 */
export function positions(
  trades: readonly Trade[],
  prices: Readonly<Record<string, number>>,
): Position[] {
  const groups = new Map<string, Trade[]>();
  for (const t of trades) {
    const list = groups.get(t.symbol);
    if (list) list.push(t);
    else groups.set(t.symbol, [t]);
  }
  const out: Position[] = [];
  for (const [symbol, list] of groups) {
    list.sort(byDate);
    let qty = 0;
    let cost = 0;
    let realized = 0;
    for (const t of list) {
      const gross = (t.qtyE8 * t.priceCents) / QTY;
      if (t.side === "buy") {
        qty += t.qtyE8;
        cost += gross + t.feeCents;
      } else {
        const sold = Math.min(t.qtyE8, qty);
        const basis = qty > 0 ? (cost * sold) / qty : 0;
        const proceeds = (sold * t.priceCents) / QTY - t.feeCents;
        realized += proceeds - basis;
        cost -= basis;
        qty -= sold;
      }
    }
    const price = prices[symbol] ?? null;
    const value = price === null ? null : (qty * price) / QTY;
    out.push({
      symbol,
      qtyE8: qty,
      costCents: Math.round(cost),
      avgCents: qty > 0 ? Math.round((cost * QTY) / qty) : 0,
      realizedCents: Math.round(realized),
      priceCents: price,
      valueCents: value === null ? null : Math.round(value),
      unrealizedCents: value === null ? null : Math.round(value - cost),
      trades: [...list].reverse(),
    });
  }
  return out.sort(
    (a, b) =>
      (b.valueCents ?? b.costCents) - (a.valueCents ?? a.costCents) ||
      a.symbol.localeCompare(b.symbol),
  );
}

export interface PortfolioSummary {
  valueCents: number;
  costCents: number;
  unrealizedCents: number;
  realizedCents: number;
  /** Open positions with no price entered: their cost stands in for value. */
  unpriced: number;
}

export function summarize(list: readonly Position[]): PortfolioSummary {
  let value = 0;
  let cost = 0;
  let realized = 0;
  let unpriced = 0;
  for (const p of list) {
    realized += p.realizedCents;
    if (p.qtyE8 === 0) continue;
    cost += p.costCents;
    if (p.valueCents === null) {
      unpriced++;
      value += p.costCents;
    } else value += p.valueCents;
  }
  return {
    valueCents: value,
    costCents: cost,
    unrealizedCents: value - cost,
    realizedCents: realized,
    unpriced,
  };
}

/** "1.5" → 150_000_000. Up to 8 decimals, positive only. */
export function parseQty(text: string): number | null {
  const m = /^\s*(\d{1,12})(?:\.(\d{1,8}))?\s*$/.exec(text);
  if (!m) return null;
  const q = Number(m[1]) * QTY + Number((m[2] ?? "").padEnd(8, "0"));
  return q > 0 ? q : null;
}

export function formatQty(qtyE8: number): string {
  const whole = Math.floor(qtyE8 / QTY);
  const frac = String(qtyE8 % QTY)
    .padStart(8, "0")
    .replace(/0+$/, "");
  return `${whole.toLocaleString()}${frac ? `.${frac}` : ""}`;
}

/** Percent change of `delta` against `base`, or null when base is zero. */
export const pct = (delta: number, base: number) =>
  base === 0 ? null : (delta / base) * 100;
