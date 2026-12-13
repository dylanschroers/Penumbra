import type { TransactionRow } from "@penumbra/shared";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getDb } from "../../db/client";
import { requestSync, SYNC_EVENT } from "../../sync/SyncClient";
import type { Bet } from "./bets";
import {
  type CoinbaseSnapshot,
  type CoinbaseStatus,
  fetchCoinbase,
  readCache,
  writeCache,
} from "./coinbase";
import type { Trade } from "./holdings";
import { monthOf, type Transaction } from "./model";
import { sampleBets, samplePrices, sampleTrades } from "./sample";

// Transactions live in the local database and sync. Trades, bets and prices are
// still sample data held in memory (docs/FINANCES.md).

export const today = () => new Date().toISOString().slice(0, 10);

export type Tab = "spending" | "stock" | "crypto" | "bets";

function useList<T extends { id: string }>(initial: () => T[]) {
  const [items, setItems] = useState<T[]>(initial);
  return {
    items,
    add: (item: Omit<T, "id">) =>
      setItems((prev) => [...prev, { ...item, id: crypto.randomUUID() } as T]),
    update: (id: string, item: Omit<T, "id">) =>
      setItems((prev) =>
        prev.map((old) => (old.id === id ? ({ ...item, id } as T) : old)),
      ),
    remove: (id: string) =>
      setItems((prev) => prev.filter((old) => old.id !== id)),
  };
}

export type ListOf<T extends { id: string }> = ReturnType<typeof useList<T>>;

const toTransaction = (row: TransactionRow): Transaction => ({
  id: row.id,
  date: row.date,
  amountCents: row.amountCents,
  payee: row.payee,
  category: row.category,
  notes: row.notes,
});

/** The synced transactions table, oldest entry first as `byDay` expects. */
function useTransactions() {
  const [items, setItems] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const rows = await getDb().listTransactions();
      setItems(rows.reverse().map(toTransaction));
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onSynced = () => void refresh();
    window.addEventListener(SYNC_EVENT, onSynced);
    return () => window.removeEventListener(SYNC_EVENT, onSynced);
  }, [refresh]);

  const write = useCallback(
    async (change: () => Promise<unknown>) => {
      try {
        await change();
      } catch (err) {
        setError(String(err));
        return;
      }
      await refresh();
      requestSync();
    },
    [refresh],
  );

  return {
    items,
    loading,
    error,
    add: (item: Omit<Transaction, "id">) =>
      write(() => getDb().createTransaction(item)),
    update: (id: string, item: Omit<Transaction, "id">) =>
      write(() => getDb().updateTransaction(id, item)),
    remove: (id: string) => write(() => getDb().deleteTransaction(id)),
  };
}

function useCoinbase() {
  const [snapshot, setSnapshot] = useState<CoinbaseSnapshot | null>(readCache);
  const [status, setStatus] = useState<CoinbaseStatus>({ kind: "loading" });
  const busy = useRef(false);
  const load = useCallback(async (refresh: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setStatus({ kind: "loading" });
    const result = await fetchCoinbase(refresh);
    busy.current = false;
    if (result.kind === "ready") {
      setSnapshot(result.snapshot);
      writeCache(result.snapshot);
      setStatus({ kind: "ready" });
    } else if (result.kind === "off" || result.kind === "denied") {
      setSnapshot(null);
      writeCache(null);
      setStatus(
        result.kind === "off"
          ? { kind: "off" }
          : { kind: "error", message: result.message },
      );
    } else setStatus(result);
  }, []);
  useEffect(() => {
    void load(false);
  }, [load]);
  return { snapshot, status, refresh: () => load(true) };
}

function useFinances() {
  const [tab, setTab] = useState<Tab>("spending");
  const transactions = useTransactions();
  const trades = useList<Trade>(() => sampleTrades());
  const bets = useList<Bet>(() => sampleBets());
  const [prices, setPrices] = useState<Record<string, number>>(samplePrices);
  const [month, setMonth] = useState(() => monthOf(today()));
  const coinbase = useCoinbase();

  const inMonth = useMemo(
    () => transactions.items.filter((t) => monthOf(t.date) === month),
    [transactions.items, month],
  );
  const categories = useMemo(
    () =>
      [
        ...new Set(transactions.items.map((t) => t.category).filter(Boolean)),
      ].sort(),
    [transactions.items],
  );

  return {
    tab,
    setTab,
    month,
    setMonth,
    inMonth,
    categories,
    transactions,
    trades,
    coinbase,
    bets,
    prices,
    setPrice: (symbol: string, cents: number) =>
      setPrices((prev) => ({ ...prev, [symbol]: cents })),
  };
}

export type FinancesState = ReturnType<typeof useFinances>;
const FinancesContext = createContext<FinancesState | null>(null);

export function FinancesProvider({ children }: { children: ReactNode }) {
  const state = useFinances();
  return (
    <FinancesContext.Provider value={state}>
      {children}
    </FinancesContext.Provider>
  );
}

export function useFinancesState(): FinancesState {
  const state = useContext(FinancesContext);
  if (!state)
    throw new Error("Finances views must render inside FinancesProvider");
  return state;
}

/** Distinct non-empty values, sorted, for a datalist. */
export const distinct = (values: Iterable<string>) =>
  [...new Set(values)].filter(Boolean).sort();
