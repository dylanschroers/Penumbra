import { STORAGE_NAMESPACE } from "@penumbra/shared";
import { ApiError, api, getServerUrl } from "../../api";
import { positions, type Trade } from "./holdings";

/** What `GET /finances/coinbase` returns. Plane B: Coinbase holds the truth. */
export interface CoinbaseSnapshot {
  asOf: string;
  balances: { symbol: string; qtyE8: number }[];
  trades: Trade[];
  /** Cents per whole unit, possibly fractional. */
  prices: Record<string, number>;
}

export type CoinbaseStatus =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "off" }
  | { kind: "error"; message: string };

const CACHE_KEY = `${STORAGE_NAMESPACE}.finances.coinbase.v1`;

/** The last snapshot, only if it came from the server in use now. */
export function readCache(): CoinbaseSnapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const cached = raw
      ? (JSON.parse(raw) as { server?: string; snapshot?: CoinbaseSnapshot })
      : null;
    return cached?.server === getServerUrl() ? (cached.snapshot ?? null) : null;
  } catch {
    return null;
  }
}

export function writeCache(snapshot: CoinbaseSnapshot | null): void {
  try {
    if (snapshot)
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ server: getServerUrl(), snapshot }),
      );
    else localStorage.removeItem(CACHE_KEY);
  } catch {}
}

export type Fetched =
  | { kind: "ready"; snapshot: CoinbaseSnapshot }
  | { kind: "off" }
  | { kind: "denied"; message: string }
  | { kind: "error"; message: string };

export async function fetchCoinbase(refresh: boolean): Promise<Fetched> {
  try {
    const snapshot = await api<CoinbaseSnapshot>(
      `/finances/coinbase${refresh ? "?refresh=1" : ""}`,
    );
    return { kind: "ready", snapshot };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      return { kind: "off" };
    if (
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403)
    )
      return { kind: "denied", message: error.message };
    if (error instanceof ApiError)
      return { kind: "error", message: error.message };
    return {
      kind: "error",
      message: `can't reach the server at ${getServerUrl()}`,
    };
  }
}

/** Where Coinbase's balance and the quantity its history adds up to differ. */
export function balanceGaps(
  snapshot: CoinbaseSnapshot,
): Map<string, { balanceE8: number; historyE8: number }> {
  const history = new Map(
    positions(snapshot.trades, {}).map((p) => [p.symbol, p.qtyE8]),
  );
  const gaps = new Map<string, { balanceE8: number; historyE8: number }>();
  const symbols = new Set([
    ...history.keys(),
    ...snapshot.balances.map((b) => b.symbol),
  ]);
  for (const symbol of symbols) {
    const balanceE8 =
      snapshot.balances.find((b) => b.symbol === symbol)?.qtyE8 ?? 0;
    const historyE8 = history.get(symbol) ?? 0;
    if (balanceE8 !== historyE8) gaps.set(symbol, { balanceE8, historyE8 });
  }
  return gaps;
}

export const asOfLabel = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
