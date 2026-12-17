import { betInput } from "@penumbra/shared";
import { type FormEvent, useState } from "react";
import { ArbsView } from "./ArbsView";
import {
  BET_STATUSES,
  type Bet,
  type BetKind,
  type BetStatus,
  betProfitCents,
  formatOdds,
  impliedProbability,
  parseOdds,
  summarizeBets,
  winProfitCents,
} from "./bets";
import { ChecklistView } from "./ChecklistView";
import { ConvertView } from "./ConvertView";
import { centsToInput, formatCents, parseCents } from "./model";
import { PromosView } from "./PromosView";
import { distinct, type ListOf, today, useFinancesState } from "./state";
import {
  Datalist,
  Field,
  FormActions,
  formatPct,
  Gain,
  type Stat,
  Stats,
  shortDate,
  toneOf,
} from "./ui";

type Draft = Omit<Bet, "id">;

const STATUS_LABEL: Record<BetStatus, string> = {
  pending: "Pending",
  won: "Won",
  lost: "Lost",
  push: "Push",
  void: "Void",
};

const MARKETS = ["Moneyline", "Spread", "Total", "Player prop", "Parlay"];

const record = (s: ReturnType<typeof summarizeBets>) =>
  `${s.won}-${s.lost}${s.push ? `-${s.push}` : ""}`;

export function BetsCompact() {
  const { bets } = useFinancesState();
  const s = summarizeBets(bets.items);
  return (
    <>
      <p className="fin__month-name">Bets</p>
      <Stats
        items={[
          { label: "Record", value: record(s) },
          {
            label: "Profit",
            value: formatCents(s.profitCents, true),
            tone: toneOf(s.profitCents),
          },
          {
            label: "ROI",
            value: formatPct(s.roi === null ? null : s.roi * 100),
          },
        ]}
      />
      {s.pending > 0 && (
        <p className="fin__sub">
          {s.pending} open · {formatCents(s.pendingStakeCents)} at risk
        </p>
      )}
    </>
  );
}

function BetForm({
  initial,
  bets,
  submitLabel,
  onSubmit,
  onCancel,
  onDelete,
}: {
  initial?: Bet;
  bets: ListOf<Bet>;
  submitLabel: string;
  onSubmit: (b: Draft) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [date, setDate] = useState(initial?.date ?? today());
  const [sport, setSport] = useState(initial?.sport ?? "");
  const [event, setEvent] = useState(initial?.event ?? "");
  const [pick, setPick] = useState(initial?.pick ?? "");
  const [market, setMarket] = useState(initial?.market ?? "");
  const [book, setBook] = useState(initial?.book ?? "");
  const [odds, setOdds] = useState(initial ? formatOdds(initial.odds) : "");
  const [stake, setStake] = useState(
    initial ? centsToInput(initial.stakeCents) : "",
  );
  const [status, setStatus] = useState<BetStatus>(initial?.status ?? "pending");
  const [kind, setKind] = useState<BetKind>(initial?.kind ?? "cash");
  const oddsValue = parseOdds(odds);
  const stakeCents = parseCents(stake);
  const draft: Draft | null =
    oddsValue === null || stakeCents === null
      ? null
      : {
          date,
          sport: sport.trim(),
          event: event.trim(),
          pick: pick.trim(),
          market: market.trim(),
          book: book.trim(),
          odds: oddsValue,
          stakeCents,
          status,
          kind,
          pair: initial?.pair ?? null,
          startsAt: initial?.startsAt ?? null,
          notes: initial?.notes ?? null,
        };
  const valid = draft !== null && betInput.safeParse(draft).success;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !draft) return;
    onSubmit(draft);
  }

  const all = bets.items;
  return (
    <form
      className="fin__form fin__form--fields"
      onSubmit={submit}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
      <Field label="Date">
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <Field label="Sport">
        <input
          placeholder="NFL"
          list="fin-sports"
          value={sport}
          onChange={(e) => setSport(e.target.value)}
        />
      </Field>
      <Datalist id="fin-sports" values={distinct(all.map((b) => b.sport))} />
      <Field label="Event" className="fin__field--wide">
        <input
          placeholder="Bills at Dolphins"
          value={event}
          onChange={(e) => setEvent(e.target.value)}
        />
      </Field>
      <Field label="Pick" className="fin__field--wide">
        <input
          placeholder="Bills -2.5"
          value={pick}
          onChange={(e) => setPick(e.target.value)}
          // biome-ignore lint/a11y/noAutofocus: the form opens on an explicit click
          autoFocus
        />
      </Field>
      <Field label="Market">
        <input
          placeholder="Spread"
          list="fin-markets"
          value={market}
          onChange={(e) => setMarket(e.target.value)}
        />
      </Field>
      <Datalist
        id="fin-markets"
        values={distinct([...MARKETS, ...all.map((b) => b.market)])}
      />
      <Field label="Book">
        <input
          placeholder="Sportsbook"
          list="fin-books"
          value={book}
          onChange={(e) => setBook(e.target.value)}
        />
      </Field>
      <Datalist id="fin-books" values={distinct(all.map((b) => b.book))} />
      <Field label="Odds">
        <input
          placeholder="-110"
          value={odds}
          onChange={(e) => setOdds(e.target.value)}
        />
      </Field>
      <Field label="Stake">
        <input
          inputMode="decimal"
          placeholder="0.00"
          value={stake}
          onChange={(e) => setStake(e.target.value)}
        />
      </Field>
      <Field label="Stake from">
        <span className="fin__toggle">
          {(["cash", "bonus"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {k === "cash" ? "Cash" : "Bonus bet"}
            </button>
          ))}
        </span>
      </Field>
      <Field label="Result">
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as BetStatus)}
        >
          {BET_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </Field>
      <p className="fin__sub fin__form-note">
        {oddsValue !== null && stakeCents !== null
          ? `To win ${formatCents(winProfitCents(oddsValue, stakeCents))} · break-even ${formatPct(impliedProbability(oddsValue) * 100, false)}`
          : "Odds are American, like -110 or +150."}
      </p>
      <FormActions
        submitLabel={submitLabel}
        valid={valid}
        onCancel={onCancel}
        onDelete={onDelete}
      />
    </form>
  );
}

const VIEW_LABEL = {
  log: "Log",
  promos: "Promos",
  checklist: "Checklist",
  convert: "Convert",
  arbs: "Arbs",
};

export function BetsView() {
  const { bets } = useFinancesState();
  const [view, setView] = useState<keyof typeof VIEW_LABEL>("log");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const s = summarizeBets(bets.items);
  const promo: Stat[] =
    s.bonusProfitCents === 0
      ? []
      : [
          {
            label: "From bonus bets",
            value: formatCents(s.bonusProfitCents, true),
            tone: toneOf(s.bonusProfitCents),
          },
        ];
  const newest = [...bets.items].sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0,
  );
  const open = newest.filter((b) => b.status === "pending");
  const settled = newest.filter((b) => b.status !== "pending");

  function row(b: Bet) {
    if (editing === b.id)
      return (
        <li key={b.id} className="fin__editing">
          <BetForm
            initial={b}
            bets={bets}
            submitLabel="Save"
            onSubmit={(next) => {
              bets.update(b.id, next);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
            onDelete={() => {
              bets.remove(b.id);
              setEditing(null);
            }}
          />
        </li>
      );
    const meta = [
      shortDate(b.date),
      b.sport,
      b.market,
      b.book,
      b.kind === "bonus" ? "bonus bet" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <li key={b.id}>
        <button
          type="button"
          className="fin__tx fin__tx--two"
          aria-label={`Edit bet ${b.pick}`}
          onClick={() => {
            setAdding(false);
            setEditing(b.id);
          }}
        >
          <span className="fin__row-main">
            <span className="fin__payee">
              {b.pick}
              {b.event && <span className="fin__cat-text"> {b.event}</span>}
            </span>
            <span className="fin__sub">{meta}</span>
          </span>
          <span className="fin__row-end">
            {b.status === "pending" ? (
              <span>
                to win {formatCents(winProfitCents(b.odds, b.stakeCents))}
              </span>
            ) : b.status === "won" || b.status === "lost" ? (
              <Gain cents={betProfitCents(b)} />
            ) : (
              <span className="fin__muted">{STATUS_LABEL[b.status]}</span>
            )}
            <span className="fin__sub">
              {formatCents(b.stakeCents)} at {formatOdds(b.odds)}
            </span>
          </span>
        </button>
      </li>
    );
  }

  return (
    <>
      <header className="fin__head">
        <h3 className="fin__month-name">Bets</h3>
        <span className="fin__toggle fin__view-toggle">
          {(Object.keys(VIEW_LABEL) as (keyof typeof VIEW_LABEL)[]).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              {VIEW_LABEL[v]}
            </button>
          ))}
        </span>
        {view === "log" && !adding && (
          <button
            type="button"
            className="fin__link"
            onClick={() => {
              setEditing(null);
              setAdding(true);
            }}
          >
            + Bet
          </button>
        )}
      </header>

      {view === "arbs" ? (
        <ArbsView />
      ) : view === "convert" ? (
        <ConvertView />
      ) : view === "checklist" ? (
        <ChecklistView />
      ) : view === "promos" ? (
        <PromosView />
      ) : (
        <>
          <Stats
            items={[
              { label: "Record", value: record(s) },
              {
                label: "Profit",
                value: formatCents(s.profitCents, true),
                tone: toneOf(s.profitCents),
              },
              {
                label: "ROI",
                value: formatPct(s.roi === null ? null : s.roi * 100),
                tone: toneOf(s.profitCents),
              },
              {
                label: "Win rate",
                value: formatPct(
                  s.winRate === null ? null : s.winRate * 100,
                  false,
                ),
              },
              { label: "Staked", value: formatCents(s.settledStakeCents) },
              ...promo,
              {
                label: "Avg odds",
                value: s.avgOdds === null ? "–" : formatOdds(s.avgOdds),
              },
              {
                label: "Open",
                value: `${s.pending} · ${formatCents(s.pendingStakeCents)}`,
              },
            ]}
          />

          {adding && (
            <BetForm
              bets={bets}
              submitLabel="Add"
              onSubmit={(b) => {
                bets.add(b);
                setAdding(false);
              }}
              onCancel={() => setAdding(false)}
            />
          )}

          <section className="fin__list" aria-label="Bets">
            {bets.error && (
              <p className="fin__empty" role="alert">
                Couldn't save or load bets: {bets.error}
              </p>
            )}
            {newest.length === 0 && !bets.loading && (
              <p className="fin__empty">No bets yet.</p>
            )}
            {open.length > 0 && (
              <div className="fin__day">
                <h4 className="fin__label">Open</h4>
                <ul>{open.map(row)}</ul>
              </div>
            )}
            {settled.length > 0 && (
              <div className="fin__day">
                <h4 className="fin__label">Settled</h4>
                <ul>{settled.map(row)}</ul>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
