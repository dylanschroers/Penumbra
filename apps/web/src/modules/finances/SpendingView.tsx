import { transactionInput } from "@penumbra/shared";
import { type FormEvent, useState } from "react";
import {
  byDay,
  centsToInput,
  formatCents,
  monthLabel,
  parseCents,
  shiftMonth,
  spendByCategory,
  type Transaction,
  totals,
} from "./model";
import { today, useFinancesState } from "./state";
import { Datalist, dayLabel, FormActions, Stats } from "./ui";

type Draft = Omit<Transaction, "id">;

function Totals({ list }: { list: readonly Transaction[] }) {
  const t = totals(list);
  return (
    <Stats
      items={[
        { label: "In", value: formatCents(t.inCents) },
        { label: "Out", value: formatCents(t.outCents) },
        {
          label: "Net",
          value: formatCents(t.netCents, true),
          tone: t.netCents >= 0 ? "in" : null,
        },
      ]}
    />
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

export function SpendingCompact() {
  const { month, inMonth } = useFinancesState();
  return (
    <>
      <p className="fin__month-name">{monthLabel(month)}</p>
      <Totals list={inMonth} />
      <Categories list={inMonth} limit={3} />
    </>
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
  const draft: Draft | null =
    cents === null
      ? null
      : {
          date,
          amountCents: income ? cents : -cents,
          payee: payee.trim(),
          category: category.trim(),
          notes: initial?.notes ?? null,
        };
  const valid = draft !== null && transactionInput.safeParse(draft).success;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || !draft) return;
    onSubmit(draft);
  }

  return (
    <form
      className="fin__form"
      onSubmit={submit}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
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
        // biome-ignore lint/a11y/noAutofocus: the form opens on an explicit click
        autoFocus
      />
      <input
        aria-label="Category"
        placeholder="Category"
        list="fin-categories"
        value={category}
        onChange={(e) => setCategory(e.target.value)}
      />
      <Datalist id="fin-categories" values={categories} />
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
      <FormActions
        submitLabel={submitLabel}
        valid={valid}
        onCancel={onCancel}
        onDelete={onDelete}
      />
    </form>
  );
}

export function SpendingView() {
  const { month, setMonth, inMonth, categories, transactions } =
    useFinancesState();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const days = byDay(inMonth);

  return (
    <>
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
            transactions.add(t);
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
          {transactions.error && (
            <p className="fin__empty" role="alert">
              Couldn't save or load transactions: {transactions.error}
            </p>
          )}
          {days.length === 0 && !transactions.loading && (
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
                          transactions.update(t.id, next);
                          setEditing(null);
                        }}
                        onCancel={() => setEditing(null)}
                        onDelete={() => {
                          transactions.remove(t.id);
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
    </>
  );
}
