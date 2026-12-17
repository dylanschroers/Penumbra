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
import type { StepStatus } from "./checklist";
import {
  type CoinbaseSnapshot,
  type CoinbaseStatus,
  fetchCoinbase,
  readCache,
  writeCache,
} from "./coinbase";
import type { Trade } from "./holdings";
import { monthOf, type Transaction } from "./model";
import type { Promo } from "./promos";

// Transactions, trades, prices and bets live in the local database and sync
// (docs/FINANCES.md). Coinbase is read live and cached, never synced.

/** The local calendar day, YYYY-MM-DD. */
export function today(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export type Tab = "spending" | "stock" | "crypto" | "bets";

/** Reloads on every sync that changed local rows. */
function useSyncRefresh(refresh: () => Promise<void>) {
  useEffect(() => {
    void refresh();
    const onSynced = () => void refresh();
    window.addEventListener(SYNC_EVENT, onSynced);
    return () => window.removeEventListener(SYNC_EVENT, onSynced);
  }, [refresh]);
}

interface SyncedStore<T extends { id: string }> {
  load(): Promise<T[]>;
  create(item: Omit<T, "id">): Promise<unknown>;
  update(id: string, item: Omit<T, "id">): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}

/** A synced table as a list: write the local database, reload, then sync. */
function useSyncedList<T extends { id: string }>(store: SyncedStore<T>) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setItems(await store.load());
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [store]);
  useSyncRefresh(refresh);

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
    add: (item: Omit<T, "id">) => write(() => store.create(item)),
    update: (id: string, item: Omit<T, "id">) =>
      write(() => store.update(id, item)),
    remove: (id: string) => write(() => store.remove(id)),
  };
}

export type ListOf<T extends { id: string }> = ReturnType<
  typeof useSyncedList<T>
>;

const transactionStore: SyncedStore<Transaction> = {
  // Oldest entry first, as `byDay` expects.
  load: async () =>
    (await getDb().listTransactions()).reverse().map(
      (row): Transaction => ({
        id: row.id,
        date: row.date,
        amountCents: row.amountCents,
        payee: row.payee,
        category: row.category,
        notes: row.notes,
      }),
    ),
  create: (item) => getDb().createTransaction(item),
  update: (id, item) => getDb().updateTransaction(id, item),
  remove: (id) => getDb().deleteTransaction(id),
};

const tradeStore: SyncedStore<Trade> = {
  load: async () =>
    (await getDb().listTrades()).map(
      (row): Trade => ({
        id: row.id,
        kind: row.kind,
        date: row.date,
        symbol: row.symbol,
        side: row.side,
        qtyE8: row.qtyE8,
        priceCents: row.priceCents,
        feeCents: row.feeCents,
        account: row.account,
        notes: row.notes,
      }),
    ),
  create: (item) => getDb().createTrade(item),
  update: (id, item) => getDb().updateTrade(id, item),
  remove: (id) => getDb().deleteTrade(id),
};

const betStore: SyncedStore<Bet> = {
  load: async () =>
    (await getDb().listBets()).map(
      (row): Bet => ({
        id: row.id,
        date: row.date,
        sport: row.sport,
        event: row.event,
        pick: row.pick,
        market: row.market,
        book: row.book,
        odds: row.odds,
        stakeCents: row.stakeCents,
        status: row.status,
        kind: row.kind,
        pair: row.pair,
        startsAt: row.startsAt,
        notes: row.notes,
      }),
    ),
  create: (item) => getDb().createBet(item),
  update: (id, item) => getDb().updateBet(id, item),
  remove: (id) => getDb().deleteBet(id),
};

/** Hand-entered prices by symbol, synced. */
function usePrices() {
  const [prices, setPrices] = useState<Record<string, number>>({});
  const refresh = useCallback(async () => {
    try {
      const rows = await getDb().listPrices();
      setPrices(Object.fromEntries(rows.map((r) => [r.id, r.priceCents])));
    } catch (err) {
      console.warn("[finances] prices", err);
    }
  }, []);
  useSyncRefresh(refresh);
  const setPrice = useCallback(
    async (symbol: string, cents: number) => {
      try {
        await getDb().setPrice({ symbol, priceCents: cents });
      } catch (err) {
        console.warn("[finances] set price", err);
        return;
      }
      await refresh();
      requestSync();
    },
    [refresh],
  );
  return { prices, setPrice };
}

/** Checklist progress by step key, synced. */
function useChecks() {
  const [marks, setMarks] = useState<Record<string, StepStatus>>({});
  const refresh = useCallback(async () => {
    try {
      const rows = await getDb().listChecks();
      setMarks(Object.fromEntries(rows.map((r) => [r.id, r.status])));
    } catch (err) {
      console.warn("[finances] checks", err);
    }
  }, []);
  useSyncRefresh(refresh);
  const mark = useCallback(
    async (steps: string[], status: StepStatus | null) => {
      setMarks((prev) => {
        const next = { ...prev };
        for (const step of steps) {
          if (status) next[step] = status;
          else delete next[step];
        }
        return next;
      });
      try {
        for (const step of steps) await getDb().setCheck(step, status);
      } catch (err) {
        console.warn("[finances] set check", err);
      }
      await refresh();
      requestSync();
    },
    [refresh],
  );
  return { marks, mark };
}

/** Each book's promo by book key, synced. */
function usePromos() {
  const [rows, setRows] = useState<Record<string, Promo>>({});
  const refresh = useCallback(async () => {
    try {
      const list = await getDb().listPromos();
      setRows(
        Object.fromEntries(
          list.map((r) => [
            r.id,
            {
              book: r.id,
              offer: r.offer,
              offerKind: r.offerKind,
              stage: r.stage,
              depositedCents: r.depositedCents,
              withdrawnCents: r.withdrawnCents,
              bonusCount: r.bonusCount,
              bonusCents: r.bonusCents,
              nextExpiry: r.nextExpiry,
              notes: r.notes,
            },
          ]),
        ),
      );
    } catch (err) {
      console.warn("[finances] promos", err);
    }
  }, []);
  useSyncRefresh(refresh);
  const save = useCallback(
    async (promo: Promo) => {
      setRows((prev) => ({ ...prev, [promo.book]: promo }));
      try {
        await getDb().savePromo(promo);
      } catch (err) {
        console.warn("[finances] save promo", err);
      }
      await refresh();
      requestSync();
    },
    [refresh],
  );
  return { rows, save };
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
  const transactions = useSyncedList(transactionStore);
  const trades = useSyncedList(tradeStore);
  const bets = useSyncedList(betStore);
  const { prices, setPrice } = usePrices();
  const checks = useChecks();
  const promos = usePromos();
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
    setPrice,
    checks,
    promos,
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
