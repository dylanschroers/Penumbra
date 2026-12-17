import { useState } from "react";
import { formatOdds } from "./bets";
import { PROMO_LABEL, type PromoKind } from "./convert";
import { GuidedConvert, kindOf, targetFrom } from "./GuidedConvert";
import { centsToInput, formatCents, parseCents } from "./model";
import { useOdds } from "./odds-feed";
import {
  BOOKS,
  type Book,
  expiringSoon,
  formatIn,
  nextAction,
  type Promo,
  progressFor,
  promoFor,
  STAGES,
  type Stage,
  unhedged,
} from "./promos";
import { useFinancesState } from "./state";
import { Field } from "./ui";

const ORDER: Record<Stage, number> = {
  bonus: 0,
  qualify: 1,
  withdraw: 2,
  fund: 3,
  done: 4,
  skipped: 5,
};

/** The hedge account: only its deposits and withdrawals. */
const NOVIG_KEY = "novig";

type Open = {
  book: Book;
  kind: PromoKind;
  amountCents: number;
  resume?: string;
} | null;

type Form = "deposit" | "withdraw" | "bonuses" | null;

function MoneyForm({
  label,
  initialCents,
  onSave,
  onCancel,
}: {
  label: string;
  initialCents: number;
  onSave: (cents: number) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(centsToInput(initialCents));
  const cents = parseCents(value);
  return (
    <div className="fin__promo-form">
      <Field label={label}>
        <input
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      <button
        type="button"
        className="btn btn--primary"
        disabled={cents === null || cents <= 0}
        onClick={() => cents !== null && onSave(cents)}
      >
        Save
      </button>
      <button type="button" className="fin__link" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function BonusForm({
  onSave,
  onCancel,
}: {
  onSave: (count: number, cents: number, expiry: string | null) => void;
  onCancel: () => void;
}) {
  const [count, setCount] = useState("1");
  const [total, setTotal] = useState("");
  const [expiry, setExpiry] = useState("");
  const n = Number(count);
  const cents = parseCents(total);
  const at = expiry ? new Date(expiry) : null;
  const ok =
    Number.isInteger(n) &&
    n > 0 &&
    cents !== null &&
    cents > 0 &&
    (at === null || !Number.isNaN(at.getTime()));
  return (
    <div className="fin__promo-form">
      <Field label="Bonus bets received">
        <input
          inputMode="numeric"
          value={count}
          onChange={(e) => setCount(e.target.value)}
        />
      </Field>
      <Field label="Worth in all">
        <input
          inputMode="decimal"
          value={total}
          onChange={(e) => setTotal(e.target.value)}
        />
      </Field>
      <Field label="Soonest expiry">
        <input
          type="datetime-local"
          value={expiry}
          onChange={(e) => setExpiry(e.target.value)}
        />
      </Field>
      <button
        type="button"
        className="btn btn--primary"
        disabled={!ok}
        onClick={() =>
          cents !== null && onSave(n, cents, at ? at.toISOString() : null)
        }
      >
        Save
      </button>
      <button type="button" className="fin__link" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function PromoCard({
  book,
  promo,
  onConvert,
}: {
  book: Book;
  promo: Promo;
  onConvert: (kind: PromoKind, amountCents: number) => void;
}) {
  const { bets, promos } = useFinancesState();
  const [form, setForm] = useState<Form>(null);
  const [stakeInput, setStakeInput] = useState(centsToInput(book.qualifyCents));
  const progress = progressFor(book, promo, bets.items);
  const action = nextAction(book, promo, progress);
  const save = (next: Partial<Promo>) =>
    void promos.save({ ...promo, ...next });
  const current = STAGES.findIndex((s) => s.stage === promo.stage);
  const closed = promo.stage === "done" || promo.stage === "skipped";

  return (
    <li
      aria-label={book.title}
      className={`fin__arb fin__promo${closed ? " fin__promo--closed" : ""}`}
    >
      <div className="fin__arb-head">
        <span className="fin__row-main">
          <span className="fin__payee">{book.title}</span>
          <span className="fin__sub">{book.offer}</span>
        </span>
        <button
          type="button"
          className="fin__link"
          onClick={() =>
            save({ stage: promo.stage === "skipped" ? "fund" : "skipped" })
          }
        >
          {promo.stage === "skipped" ? "Undo skip" : "Skip book"}
        </button>
      </div>
      {promo.stage !== "skipped" && (
        <>
          <ol className="fin__stages" aria-label={`${book.title} stages`}>
            {STAGES.map((s, i) => (
              <li
                key={s.stage}
                className={
                  i < current
                    ? "fin__stage--past"
                    : i === current
                      ? "fin__stage--now"
                      : ""
                }
              >
                {s.stage === "bonus" && promo.bonusCount > 0
                  ? `Convert ${progress.converted}/${promo.bonusCount}`
                  : s.label}
              </li>
            ))}
          </ol>
          <p className="fin__promo-next">
            <strong>Next:</strong> {action.text}
            {promo.stage === "bonus" && promo.nextExpiry && (
              <span className="fin__sub">
                {" "}
                · next expiry in{" "}
                {formatIn(Date.parse(promo.nextExpiry) - Date.now())}
              </span>
            )}
          </p>
          <div className="fin__promo-actions">
            {action.kind === "deposit" && (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => setForm("deposit")}
              >
                Record deposit
              </button>
            )}
            {action.kind === "qualify" && (
              <>
                <Field
                  label={
                    action.promo === "second_chance"
                      ? "First bet"
                      : "Qualifying bet"
                  }
                >
                  <input
                    inputMode="decimal"
                    value={stakeInput}
                    onChange={(e) => setStakeInput(e.target.value)}
                  />
                </Field>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={parseCents(stakeInput) === null}
                  onClick={() =>
                    onConvert(
                      action.promo,
                      parseCents(stakeInput) ?? action.amountCents,
                    )
                  }
                >
                  Start
                </button>
                <button
                  type="button"
                  className="fin__link"
                  onClick={() => save({ stage: "bonus" })}
                >
                  Already placed
                </button>
              </>
            )}
            {action.kind === "convert" && (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => onConvert("bonus", action.amountCents)}
              >
                Convert
              </button>
            )}
            {promo.stage === "bonus" && (
              <>
                <button
                  type="button"
                  className="fin__link"
                  onClick={() => setForm("bonuses")}
                >
                  Record bonus bets
                </button>
                <button
                  type="button"
                  className="fin__link"
                  onClick={() => save({ stage: "withdraw" })}
                >
                  Move to withdraw
                </button>
              </>
            )}
            {action.kind === "withdraw" && (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => setForm("withdraw")}
              >
                Record withdrawal
              </button>
            )}
            {(promo.stage === "qualify" || promo.stage === "bonus") && (
              <button
                type="button"
                className="fin__link"
                onClick={() => setForm("deposit")}
              >
                Add deposit
              </button>
            )}
          </div>
          {form === "deposit" && (
            <MoneyForm
              label={`Deposited at ${book.title}`}
              initialCents={book.qualifyCents}
              onCancel={() => setForm(null)}
              onSave={(cents) => {
                save({
                  depositedCents: promo.depositedCents + cents,
                  stage: promo.stage === "fund" ? "qualify" : promo.stage,
                });
                setForm(null);
              }}
            />
          )}
          {form === "withdraw" && (
            <MoneyForm
              label={`Withdrawn from ${book.title}`}
              initialCents={0}
              onCancel={() => setForm(null)}
              onSave={(cents) => {
                save({
                  withdrawnCents: promo.withdrawnCents + cents,
                  stage: "done",
                });
                setForm(null);
              }}
            />
          )}
          {form === "bonuses" && (
            <BonusForm
              onCancel={() => setForm(null)}
              onSave={(count, cents, expiry) => {
                save({
                  bonusCount: promo.bonusCount + count,
                  bonusCents: promo.bonusCents + cents,
                  nextExpiry: expiry ?? promo.nextExpiry,
                  stage: "bonus",
                });
                setForm(null);
              }}
            />
          )}
          <p className="fin__sub fin__promo-ledger">
            Deposited {formatCents(promo.depositedCents)} · withdrawn{" "}
            {formatCents(promo.withdrawnCents)} · promo profit{" "}
            <span
              className={progress.profitCents >= 0 ? "fin__in" : "fin__out"}
            >
              {formatCents(progress.profitCents, true)}
            </span>
            {progress.pendingPairs > 0 && ` · ${progress.pendingPairs} pending`}{" "}
            · set aside {formatCents(progress.setAsideCents)} for tax
          </p>
        </>
      )}
    </li>
  );
}

function NovigLedger() {
  const { promos } = useFinancesState();
  const [form, setForm] = useState<"deposit" | "withdraw" | null>(null);
  const row: Promo = promos.rows[NOVIG_KEY] ?? {
    book: NOVIG_KEY,
    offer: "Hedge account",
    offerKind: "bet_and_get",
    stage: "bonus",
    depositedCents: 0,
    withdrawnCents: 0,
    bonusCount: 0,
    bonusCents: 0,
    nextExpiry: null,
    notes: null,
  };
  return (
    <div className="fin__promo-novig">
      <span className="fin__sub">
        Novig (hedges): deposited {formatCents(row.depositedCents)} · withdrawn{" "}
        {formatCents(row.withdrawnCents)}
      </span>
      <button
        type="button"
        className="fin__link"
        onClick={() => setForm("deposit")}
      >
        Record deposit
      </button>
      <button
        type="button"
        className="fin__link"
        onClick={() => setForm("withdraw")}
      >
        Record withdrawal
      </button>
      {form && (
        <MoneyForm
          label={
            form === "deposit" ? "Deposited at Novig" : "Withdrawn from Novig"
          }
          initialCents={form === "deposit" ? 150_000 : 0}
          onCancel={() => setForm(null)}
          onSave={(cents) => {
            void promos.save(
              form === "deposit"
                ? { ...row, depositedCents: row.depositedCents + cents }
                : { ...row, withdrawnCents: row.withdrawnCents + cents },
            );
            setForm(null);
          }}
        />
      )}
    </div>
  );
}

export function PromosView() {
  const { bets, promos } = useFinancesState();
  const odds = useOdds();
  const [open, setOpen] = useState<Open>(null);
  const loose = unhedged(bets.items);
  const rows = promos.rows;
  const expiring = expiringSoon(Object.values(rows));
  const books = BOOKS.map((book) => ({
    book,
    promo: promoFor(book, rows),
  })).sort((a, b) => ORDER[a.promo.stage] - ORDER[b.promo.stage]);
  const totals = books.reduce(
    (t, { book, promo }) => {
      const p = progressFor(book, promo, bets.items);
      return {
        profit: t.profit + p.profitCents,
        setAside: t.setAside + p.setAsideCents,
        deposited: t.deposited + promo.depositedCents,
        withdrawn: t.withdrawn + promo.withdrawnCents,
      };
    },
    { profit: 0, setAside: 0, deposited: 0, withdrawn: 0 },
  );
  const first = books.find(
    ({ promo }) => promo.stage !== "done" && promo.stage !== "skipped",
  );

  if (open) {
    const promo = promoFor(open.book, rows);
    const bet = open.resume
      ? bets.items.find((b) => b.id === open.resume)
      : undefined;
    const resume = bet
      ? targetFrom(bet, odds.snapshot?.lines ?? [])
      : undefined;
    return (
      <section className="fin__list" aria-label="Promos">
        <GuidedConvert
          book={open.book}
          promo={promo}
          kind={open.kind}
          amountCents={open.amountCents}
          resume={resume ?? undefined}
          onClose={() => setOpen(null)}
        />
      </section>
    );
  }

  return (
    <section className="fin__list" aria-label="Promos">
      {loose.map(({ bet, startsInMs }) => {
        const book = BOOKS.find((b) => b.title === bet.book);
        return (
          <div
            key={bet.id}
            className="fin__banner fin__banner--danger"
            role="alert"
          >
            <span>
              <strong>Unhedged:</strong> {bet.pick} at {bet.book}{" "}
              {formatOdds(bet.odds)}, {formatCents(bet.stakeCents)}
              {startsInMs !== null &&
                (startsInMs > 0
                  ? ` · game starts in ${formatIn(startsInMs)}`
                  : " · game has started")}
            </span>
            {book && (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() =>
                  setOpen({
                    book,
                    kind: kindOf(bet, promoFor(book, rows)),
                    amountCents: bet.stakeCents,
                    resume: bet.id,
                  })
                }
              >
                Hedge now
              </button>
            )}
          </div>
        );
      })}
      {expiring.map(({ promo, inMs }) => {
        const book = BOOKS.find((b) => b.key === promo.book);
        return (
          <div
            key={promo.book}
            className="fin__banner fin__banner--warn"
            role="note"
          >
            {book?.title ?? promo.book}: a bonus bet expires in {formatIn(inMs)}
            .
          </div>
        );
      })}
      <p className="fin__sub">
        {first
          ? `Next: ${first.book.title}, ${nextAction(first.book, first.promo, progressFor(first.book, first.promo, bets.items)).text}.`
          : "Every offer is done or skipped."}{" "}
        Promo profit {formatCents(totals.profit, true)} · set aside{" "}
        {formatCents(totals.setAside)} for tax · deposited at books{" "}
        {formatCents(totals.deposited)}, withdrawn{" "}
        {formatCents(totals.withdrawn)}.
      </p>
      <NovigLedger />
      <ul className="fin__arbs">
        {books.map(({ book, promo }) => (
          <PromoCard
            key={book.key}
            book={book}
            promo={promo}
            onConvert={(kind, amountCents) =>
              setOpen({ book, kind, amountCents })
            }
          />
        ))}
      </ul>
      <p className="fin__sub">
        {PROMO_LABEL.bonus}s stake the book's money; a promo bet always gets its
        hedge on Novig before the game starts. Offers are from review sites in
        December 2026: check each book's terms.
      </p>
    </section>
  );
}
