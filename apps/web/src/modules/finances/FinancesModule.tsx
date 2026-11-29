import {
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  byDay,
  formatCents,
  monthLabel,
  monthOf,
  parseCents,
  shiftMonth,
  spendByCategory,
  type Transaction,
  totals,
} from "./model";
import { sampleTransactions } from "./sample";
import "./finances.css";

// Sample data held in memory: edits last until reload. Slice 1 and 2 of
// docs/FINANCES.md replace this with a synced table.

const today = () => new Date().toISOString().slice(0, 10);

function useFinances() {
  const [transactions, setTransactions] = useState<Transaction[]>(() =>
    sampleTransactions(),
  );
  const [month, setMonth] = useState(() => monthOf(today()));
  const inMonth = useMemo(
    () => transactions.filter((t) => monthOf(t.date) === month),
    [transactions, month],
  );
  const categories = useMemo(
    () => [...new Set(transactions.map((t) => t.category))].sort(),
    [transactions],
  );
  return {
    month,
    setMonth,
    inMonth,
    categories,
    add: (t: Omit<Transaction, "id">) =>
      setTransactions((prev) => [...prev, { ...t, id: crypto.randomUUID() }]),
    remove: (id: string) =>
      setTransactions((prev) => prev.filter((t) => t.id !== id)),
  };
}

type FinancesState = ReturnType<typeof useFinances>;
const FinancesContext = createContext<FinancesState | null>(null);

export function FinancesProvider({ children }: { children: ReactNode }) {
  const state = useFinances();
  return (
    <FinancesContext.Provider value={state}>
      {children}
    </FinancesContext.Provider>
  );
}

function useFinancesState(): FinancesState {
  const state = useContext(FinancesContext);
  if (!state)
    throw new Error("Finances views must render inside FinancesProvider");
  return state;
}

function Totals({ list }: { list: readonly Transaction[] }) {
  const t = totals(list);
  return (
    <dl className="fin__totals">
      <div>
        <dt>In</dt>
        <dd className="fin__in">{formatCents(t.inCents)}</dd>
      </div>
      <div>
        <dt>Out</dt>
        <dd>{formatCents(t.outCents)}</dd>
      </div>
      <div>
        <dt>Net</dt>
        <dd className={t.netCents >= 0 ? "fin__in" : "fin__out"}>
          {formatCents(t.netCents, true)}
        </dd>
      </div>
    </dl>
  );
}

function Categories({
  list,
  limit,
}: {
  list: readonly Transaction[];
  limit?: number;
}) {
  const rows = spendByCategory(list);
  const top = rows[0]?.cents ?? 0;
  if (rows.length === 0) return null;
  return (
    <ul className="fin__cats">
      {rows.slice(0, limit).map((r) => (
        <li key={r.category} className="fin__cat">
          <span className="fin__cat-name">{r.category}</span>
          <span className="fin__cat-bar" aria-hidden="true">
            <span style={{ width: `${(r.cents / top) * 100}%` }} />
          </span>
          <span className="fin__cat-amount">{formatCents(r.cents)}</span>
        </li>
      ))}
    </ul>
  );
}

export function FinancesCompact() {
  const { month, inMonth } = useFinancesState();
  return (
    <div className="fin fin--compact">
      <p className="fin__month-name">{monthLabel(month)}</p>
      <Totals list={inMonth} />
      <Categories list={inMonth} limit={3} />
    </div>
  );
}

function AddTransaction({
  categories,
  onAdd,
}: {
  categories: string[];
  onAdd: FinancesState["add"];
}) {
  const [date, setDate] = useState(today);
  const [payee, setPayee] = useState("");
  const [category, setCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [income, setIncome] = useState(false);
  const cents = parseCents(amount);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (cents === null || !payee.trim()) return;
    onAdd({
      date,
      amountCents: income ? cents : -cents,
      payee: payee.trim(),
      category: category.trim(),
      notes: null,
    });
    setPayee("");
    setAmount("");
  }

  return (
    <form className="fin__add" onSubmit={submit}>
      <input
        type="date"
        aria-label="Date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <input
        aria-label="Payee"
        placeholder="Payee"
        value={payee}
        onChange={(e) => setPayee(e.target.value)}
      />
      <input
        aria-label="Category"
        placeholder="Category"
        list="fin-categories"
        value={category}
        onChange={(e) => setCategory(e.target.value)}
      />
      <datalist id="fin-categories">
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <button
        type="button"
        className={`fin__sign${income ? " fin__sign--in" : ""}`}
        onClick={() => setIncome((v) => !v)}
        aria-label={income ? "Money in" : "Money out"}
        title="Switch between money out and money in"
      >
        {income ? "+" : "−"}
      </button>
      <input
        aria-label="Amount"
        placeholder="0.00"
        inputMode="decimal"
        className="fin__amount-input"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <button
        type="submit"
        className="btn btn--primary"
        disabled={cents === null || !payee.trim()}
      >
        Add
      </button>
    </form>
  );
}

const dayLabel = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

export function FinancesExpanded() {
  const { month, setMonth, inMonth, categories, add, remove } =
    useFinancesState();
  const days = byDay(inMonth);

  return (
    <div className="fin">
      <p className="fin__sample">Sample data. Changes are not saved.</p>

      <header className="fin__head">
        <button
          type="button"
          className="btn btn--ghost"
          aria-label="Previous month"
          onClick={() => setMonth(shiftMonth(month, -1))}
        >
          ‹
        </button>
        <h3 className="fin__month-name">{monthLabel(month)}</h3>
        <button
          type="button"
          className="btn btn--ghost"
          aria-label="Next month"
          onClick={() => setMonth(shiftMonth(month, 1))}
        >
          ›
        </button>
        <Totals list={inMonth} />
      </header>

      <AddTransaction categories={categories} onAdd={add} />

      <div className="fin__body">
        <section className="fin__side" aria-label="Spending by category">
          <h4 className="fin__side-title">Where it went</h4>
          <Categories list={inMonth} />
        </section>

        <section className="fin__list" aria-label="Transactions">
          {days.length === 0 && (
            <p className="notice">Nothing in {monthLabel(month)}.</p>
          )}
          {days.map((day) => (
            <div key={day.date} className="fin__day">
              <h4 className="fin__day-name">
                <span>{dayLabel(day.date)}</span>
                <span>{formatCents(totals(day.items).netCents, true)}</span>
              </h4>
              <ul>
                {day.items.map((t) => (
                  <li key={t.id} className="fin__tx">
                    <span className="fin__payee">{t.payee}</span>
                    {t.category && (
                      <span className="fin__chip">{t.category}</span>
                    )}
                    <span
                      className={`fin__amount${t.amountCents >= 0 ? " fin__in" : ""}`}
                    >
                      {formatCents(t.amountCents, true)}
                    </span>
                    <button
                      type="button"
                      className="fin__remove"
                      aria-label={`Delete ${t.payee} on ${t.date}`}
                      onClick={() => remove(t.id)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
