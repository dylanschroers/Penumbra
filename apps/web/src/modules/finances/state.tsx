import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import type { Bet } from "./bets";
import type { Trade } from "./holdings";
import { monthOf, type Transaction } from "./model";
import {
  sampleBets,
  samplePrices,
  sampleTrades,
  sampleTransactions,
} from "./sample";

// Sample data held in memory: edits last until reload. docs/FINANCES.md
// replaces this with synced tables, one slice at a time.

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

function useFinances() {
  const [tab, setTab] = useState<Tab>("spending");
  const transactions = useList<Transaction>(() => sampleTransactions());
  const trades = useList<Trade>(() => sampleTrades());
  const bets = useList<Bet>(() => sampleBets());
  const [prices, setPrices] = useState<Record<string, number>>(samplePrices);
  const [month, setMonth] = useState(() => monthOf(today()));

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
