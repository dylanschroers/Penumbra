import {
  createContext,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  byDay,
  centsToInput,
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

type Draft = Omit<Transaction, "id">;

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
    () =>
      [...new Set(transactions.map((t) => t.category).filter(Boolean))].sort(),
    [transactions],
  );
  return {
    month,
    setMonth,
    inMonth,
    categories,
    add: (t: Draft) =>
      setTransactions((prev) => [...prev, { ...t, id: crypto.randomUUID() }]),
    update: (id: string, t: Draft) =>
      setTransactions((prev) =>
        prev.map((old) => (old.id === id ? { ...t, id } : old)),
      ),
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
        <dd>{formatCents(t.inCents)}</dd>
      </div>
      <div>
        <dt>Out</dt>
        <dd>{formatCents(t.outCents)}</dd>
      </div>
      <div>
        <dt>Net</dt>
        <dd className={t.netCents >= 0 ? "fin__in" : undefined}>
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
          <span className="fin__cat-amount">{formatCents(r.cents)}</span>
          <span className="fin__cat-bar" aria-hidden="true">
            <span style={{ width: `${(r.cents / top) * 100}%` }} />
          </span>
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

function TransactionForm({
  initial,
  categories,
  submitLabel,
  onSubmit,
  onCancel,
  onDelete,
}: {
  initial?: Transaction;
  categories: string[];
  submitLabel: string;
  onSubmit: (t: Draft) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [date, setDate] = useState(initial?.date ?? today());
  const [payee, setPayee] = useState(initial?.payee ?? "");
  const [category, setCategory] = useState(initial?.category ?? "");
  const [amount, setAmount] = useState(
    initial ? centsToInput(initial.amountCents) : "",
  );
  const [income, setIncome] = useState((initial?.amountCents ?? -1) > 0);
  const cents = parseCents(amount);
  const valid = cents !== null && payee.trim() !== "";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    onSubmit({
      date,
      amountCents: income ? cents : -cents,
      payee: payee.trim(),
      category: category.trim(),
      notes: initial?.notes ?? null,
    });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") onCancel();
  }

  return (
    <form className="fin__form" onSubmit={submit} onKeyDown={onKeyDown}>
      <input
        type="date"
        aria-label="Date"
        className="fin__f-date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <input
        aria-label="Payee"
        placeholder="Payee"
        className="fin__f-payee"
        value={payee}
        onChange={(e) => setPayee(e.target.value)}
        // biome-ignore lint/a11y/noAutofocus: the form opens on an explicit click
        autoFocus
      />
      <input
        aria-label="Category"
        placeholder="Category"
        className="fin__f-cat"
        list="fin-categories"
        value={category}
        onChange={(e) => setCategory(e.target.value)}
      />
      <datalist id="fin-categories">
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <span className="fin__f-amount">
        <button
          type="button"
          className={`fin__sign${income ? " fin__in" : ""}`}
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
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </span>
      <span className="fin__f-actions">
        {onDelete && (
          <button
            type="button"
            className="fin__link fin__link--danger"
            onClick={onDelete}
          >
            Delete
          </button>
        )}
        <button type="button" className="fin__link" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary" disabled={!valid}>
          {submitLabel}
        </button>
      </span>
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
  const { month, setMonth, inMonth, categories, add, update, remove } =
    useFinancesState();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const days = byDay(inMonth);

  return (
    <div className="fin">
      <header className="fin__head">
        <div className="fin__nav">
          <button
            type="button"
            className="fin__icon"
            aria-label="Previous month"
            onClick={() => setMonth(shiftMonth(month, -1))}
          >
            ‹
          </button>
          <h3 className="fin__month-name">{monthLabel(month)}</h3>
          <button
            type="button"
            className="fin__icon"
            aria-label="Next month"
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            ›
          </button>
        </div>
        {!adding && (
          <button
            type="button"
            className="fin__link"
            onClick={() => {
              setEditing(null);
              setAdding(true);
            }}
          >
            + Add
          </button>
        )}
      </header>

      <Totals list={inMonth} />

      {adding && (
        <TransactionForm
          categories={categories}
          submitLabel="Add"
          onSubmit={(t) => {
            add(t);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      )}

      <div className="fin__body">
        <section className="fin__side" aria-label="Spending by category">
          <h4 className="fin__label">Spending</h4>
          <Categories list={inMonth} />
        </section>

        <section className="fin__list" aria-label="Transactions">
          {days.length === 0 && (
            <p className="fin__empty">Nothing in {monthLabel(month)}.</p>
          )}
          {days.map((day) => (
            <div key={day.date} className="fin__day">
              <h4 className="fin__label">{dayLabel(day.date)}</h4>
              <ul>
                {day.items.map((t) =>
                  editing === t.id ? (
                    <li key={t.id} className="fin__editing">
                      <TransactionForm
                        initial={t}
                        categories={categories}
                        submitLabel="Save"
                        onSubmit={(next) => {
                          update(t.id, next);
                          setEditing(null);
                        }}
                        onCancel={() => setEditing(null)}
                        onDelete={() => {
                          remove(t.id);
                          setEditing(null);
                        }}
                      />
                    </li>
                  ) : (
                    <li key={t.id}>
                      <button
                        type="button"
                        className="fin__tx"
                        aria-label={`Edit ${t.payee} on ${t.date}`}
                        onClick={() => {
                          setAdding(false);
                          setEditing(t.id);
                        }}
                      >
                        <span className="fin__payee">{t.payee}</span>
                        <span className="fin__cat-text">{t.category}</span>
                        <span
                          className={`fin__amount${t.amountCents > 0 ? " fin__in" : ""}`}
                        >
                          {formatCents(t.amountCents, true)}
                        </span>
                      </button>
                    </li>
                  ),
                )}
              </ul>
            </div>
          ))}
        </section>
      </div>

      <p className="fin__sample">Sample data, changes are not saved.</p>
    </div>
  );
}
