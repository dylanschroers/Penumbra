/** Quantities are integers in 1e-8 units, so 0.5 BTC is 50_000_000. */
export const QTY = 100_000_000;

export type AssetKind = "stock" | "crypto";

export type TradeSide = "buy" | "sell" | "in" | "out";

export interface Trade {
  id: string;
  kind: AssetKind;
  /** YYYY-MM-DD */
  date: string;
  symbol: string;
  /** `in` and `out` are transfers: quantity moves, nothing is bought or sold. */
  side: TradeSide;
  qtyE8: number;
  /** Per whole unit. A rate, so it may be a fraction of a cent. */
  priceCents: number;
  feeCents: number;
  account: string;
  notes: string | null;
}

/** Trades that came from a connected account, not typed in. */
export const isLinked = (t: Trade) => t.id.startsWith("cb:");

export interface Position {
  symbol: string;
  qtyE8: number;
  /** Units that arrived by transfer, so their cost is not known. */
  unknownQtyE8: number;
  /** Cost of the units whose cost is known, fees included. */
  costCents: number;
  /** Average cost of the units whose cost is known. */
  avgCents: number;
  realizedCents: number;
  priceCents: number | null;
  valueCents: number | null;
  /** Gain on the units whose cost is known. */
  unrealizedCents: number | null;
  trades: Trade[];
}

const byDate = (a: Trade, b: Trade) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : 0;

/**
 * Average cost. A sale realizes proceeds minus fees minus the average cost of
 * the units sold. Units that came in by transfer have no known cost: they are
 * held and sold in proportion with the rest, and their share of a sale's
 * proceeds is left out of realized gain. A transfer out takes its share of
 * cost with it and realizes nothing. Selling more than is held only sells
 * what is held. Same-day trades keep the order they were given in.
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
    let unknown = 0;
    let cost = 0;
    let realized = 0;
    for (const t of list) {
      if (t.side === "buy" || t.side === "in") {
        qty += t.qtyE8;
        if (t.side === "in") unknown += t.qtyE8;
        else cost += (t.qtyE8 * t.priceCents) / QTY + t.feeCents;
        continue;
      }
      const moved = Math.min(t.qtyE8, qty);
      if (moved <= 0) continue;
      const known = qty - unknown;
      const movedUnknown = (moved * unknown) / qty;
      const movedKnown = moved - movedUnknown;
      const basis = known > 0 ? (cost * movedKnown) / known : 0;
      if (t.side === "sell") {
        const proceeds = (moved * t.priceCents) / QTY - t.feeCents;
        realized += (proceeds * movedKnown) / moved - basis;
      }
      cost -= basis;
      unknown -= movedUnknown;
      qty -= moved;
    }
    const known = qty - unknown;
    const price = prices[symbol] ?? null;
    const value = price === null ? null : (qty * price) / QTY;
    out.push({
      symbol,
      qtyE8: qty,
      unknownQtyE8: Math.round(unknown),
      costCents: Math.round(cost),
      avgCents: known > 0 ? Math.round((cost * QTY) / known) : 0,
      realizedCents: Math.round(realized),
      priceCents: price,
      valueCents: value === null ? null : Math.round(value),
      unrealizedCents:
        value === null || qty === 0
          ? null
          : Math.round((value * known) / qty - cost),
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
  let unrealized = 0;
  let realized = 0;
  let unpriced = 0;
  for (const p of list) {
    realized += p.realizedCents;
    if (p.qtyE8 === 0) continue;
    cost += p.costCents;
    if (p.valueCents === null || p.unrealizedCents === null) {
      unpriced++;
      value += p.costCents;
    } else {
      value += p.valueCents;
      unrealized += p.unrealizedCents;
    }
  }
  return {
    valueCents: value,
    costCents: cost,
    unrealizedCents: unrealized,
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

/** A unit price, with more digits when it is under a dollar. */
export function formatPrice(cents: number): string {
  const dollars = cents / 100;
  const digits = dollars >= 1 ? 2 : dollars >= 0.01 ? 4 : 8;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(dollars);
}
