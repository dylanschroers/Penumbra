import { useMemo, useState } from "react";
import type { Line } from "./arbs";
import { type Bet, formatOdds, parseOdds, toAmerican, toDecimal } from "./bets";
import { asOfLabel } from "./coinbase";
import {
  type Conversion,
  type Promo as ConvertPromo,
  conversions,
  convert,
  DEFAULT_TAX,
  PROMO_LABEL,
  type PromoKind,
} from "./convert";
import { formatCents } from "./model";
import { OddsNotes, OddsStatus, useOdds } from "./odds-feed";
import { type Book, formatIn, otherTeam, type Promo } from "./promos";
import { today, useFinancesState } from "./state";
import { Field } from "./ui";

const NOVIG = "novig";
/** Most offers refuse a qualifying bet shorter than this; a book's own minimum wins. */
const QUALIFY_MIN_ODDS = -500;

/** Where the hedge goes: the promo bet is placed, its hedge is not yet. */
interface HedgeTarget {
  pair: string;
  event: string;
  sport: string;
  startsAt: string | null;
  promoTeam: string;
  hedgeTeam: string;
  /** Decimal odds the promo bet got. */
  bookPrice: number;
  /** Novig's posted price for the hedge team, when the feed has it. */
  novigPrice: number | null;
  novigLimit: number | null;
}

type Step =
  | { step: "check" }
  | { step: "book"; c: Conversion }
  | { step: "hedge"; target: HedgeTarget }
  | { step: "done"; lockedCents: number };

/** The promo kind a logged promo bet was placed as. */
export function kindOf(bet: Bet, promo: Promo): PromoKind {
  if (bet.kind === "bonus") return "bonus";
  return promo.offerKind === "second_chance" ? "second_chance" : "qualifying";
}

function novigFor(
  lines: Line[],
  event: string,
  team: string,
): { price: number; limit: number | null } | null {
  for (const line of lines) {
    if (line.market !== "h2h" || line.event !== event) continue;
    const outcome = line.outcomes.find((o) => o.name === team);
    const p = outcome?.prices.find((x) => x.book === NOVIG);
    if (p) return { price: p.effective, limit: p.limit ?? null };
  }
  return null;
}

/** Resumes at the hedge for a promo bet already placed. */
export function targetFrom(bet: Bet, lines: Line[]): HedgeTarget | null {
  const hedgeTeam = otherTeam(bet.event, bet.pick);
  if (!bet.pair || !hedgeTeam) return null;
  const novig = novigFor(lines, bet.event, hedgeTeam);
  return {
    pair: bet.pair,
    event: bet.event,
    sport: bet.sport,
    startsAt: bet.startsAt ?? null,
    promoTeam: bet.pick,
    hedgeTeam,
    bookPrice: toDecimal(bet.odds),
    novigPrice: novig?.price ?? null,
    novigLimit: novig?.limit ?? null,
  };
}

function CheckStep({
  book,
  promo,
  onPick,
}: {
  book: Book;
  promo: ConvertPromo;
  onPick: (c: Conversion) => void;
}) {
  const odds = useOdds();
  const picks = useMemo(
    () =>
      odds.snapshot
        ? conversions(odds.snapshot.lines, promo, DEFAULT_TAX).slice(0, 5)
        : [],
    [odds.snapshot, promo],
  );
  return (
    <div className="fin__guide-step">
      <h5 className="fin__guide-title">1. Check</h5>
      <p className="fin__sub">
        Moneylines only, no draws, games at least 2 hours away, and Novig must
        have the depth to take the whole hedge.
        {!book.feedKey &&
          ` ${book.title} isn't on the odds feed: its odds here are the best other book's, so check what ${book.title} shows.`}
      </p>
      <OddsStatus odds={odds} />
      <OddsNotes odds={odds} />
      {odds.snapshot && picks.length === 0 && (
        <p className="fin__empty">
          Nothing passes the checks right now. Refresh later.
        </p>
      )}
      <ul className="fin__guide-picks">
        {picks.map((c) => (
          <li key={c.id} className="fin__guide-pick">
            <span className="fin__row-main">
              <span className="fin__payee">{c.line.event}</span>
              <span className="fin__sub">
                {c.line.sport} · starts in{" "}
                {formatIn(Date.parse(c.line.commence) - Date.now())} ·{" "}
                {asOfLabel(c.line.commence)}
              </span>
              <span>
                ON <strong>{c.promoOutcome.name}</strong> at {book.title}{" "}
                {formatOdds(toAmerican(c.promoPrice.price))}
                {c.estimated && " (estimate)"} · hedge ON{" "}
                <strong>{c.hedgeOutcome.name}</strong> at Novig{" "}
                {formatOdds(toAmerican(c.hedgePrice.price))},{" "}
                {formatCents(c.hedgeStakeCents)}
              </span>
              <span className="fin__sub">
                Locks {formatCents(c.lockedCents, true)} · about{" "}
                {formatCents(c.afterTaxCents, true)} after tax · Novig depth{" "}
                {c.hedgeLimit === null
                  ? "unknown: check it"
                  : `$${Math.floor(c.hedgeLimit)}`}
              </span>
            </span>
            <button
              type="button"
              className="fin__link"
              onClick={() => onPick(c)}
            >
              Use this
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GuidedConvert({
  book,
  promo,
  kind,
  amountCents,
  resume,
  onClose,
}: {
  book: Book;
  promo: Promo;
  kind: PromoKind;
  amountCents: number;
  /** Start at the hedge for this placed promo bet. */
  resume?: HedgeTarget;
  onClose: () => void;
}) {
  const { bets, promos } = useFinancesState();
  const [state, setState] = useState<Step>(
    resume ? { step: "hedge", target: resume } : { step: "check" },
  );
  const [bookOdds, setBookOdds] = useState("");
  const [novigOdds, setNovigOdds] = useState(
    resume?.novigPrice ? String(toAmerican(resume.novigPrice)) : "",
  );
  const [matched, setMatched] = useState(false);
  const scan: ConvertPromo = useMemo(
    () => ({
      kind,
      book: book.feedKey ?? book.key,
      amountCents,
      minPrice:
        kind === "bonus" ? null : toDecimal(book.minOdds ?? QUALIFY_MIN_ODDS),
      hedgeBooks: [NOVIG],
    }),
    [kind, book, amountCents],
  );
  const label = PROMO_LABEL[kind];

  if (state.step === "check")
    return (
      <section className="fin__guide" aria-label={`Convert at ${book.title}`}>
        <GuideHead
          title={`${label}, ${formatCents(amountCents)} at ${book.title}`}
          onClose={onClose}
        />
        <CheckStep
          book={book}
          promo={scan}
          onPick={(c) => {
            setBookOdds(String(toAmerican(c.promoPrice.price)));
            setNovigOdds(String(toAmerican(c.hedgePrice.price)));
            setState({ step: "book", c });
          }}
        />
      </section>
    );

  if (state.step === "book") {
    const { c } = state;
    const got = parseOdds(bookOdds);
    const b = got === null ? null : toDecimal(got);
    const preview =
      b === null ? null : convert(scan, b, c.hedgePrice.effective);
    const minOdds = book.minOdds ?? QUALIFY_MIN_ODDS;
    const belowMin = got !== null && kind !== "bonus" && got < minOdds;
    function placed() {
      if (got === null || b === null) return;
      const pair = crypto.randomUUID();
      bets.add({
        date: today(),
        sport: c.line.sport,
        event: c.line.event,
        pick: c.promoOutcome.name,
        market: "Moneyline",
        book: book.title,
        odds: got,
        stakeCents: amountCents,
        status: "pending",
        kind: kind === "bonus" ? "bonus" : "cash",
        pair,
        startsAt: c.line.commence,
        notes: `${label}; hedge on Novig`,
      });
      setState({
        step: "hedge",
        target: {
          pair,
          event: c.line.event,
          sport: c.line.sport,
          startsAt: c.line.commence,
          promoTeam: c.promoOutcome.name,
          hedgeTeam: c.hedgeOutcome.name,
          bookPrice: b,
          novigPrice: c.hedgePrice.effective,
          novigLimit: c.hedgeLimit,
        },
      });
    }
    return (
      <section className="fin__guide" aria-label={`Convert at ${book.title}`}>
        <GuideHead
          title={`${label}, ${formatCents(amountCents)} at ${book.title}`}
          onClose={onClose}
        />
        <div className="fin__guide-step">
          <h5 className="fin__guide-title">2. Book</h5>
          <p className="fin__guide-do">
            Open {book.title}. Bet ON <strong>{c.promoOutcome.name}</strong> to
            win ({c.line.event}), {formatCents(amountCents)}{" "}
            {kind === "bonus" ? "using the bonus bet" : "cash"}, at{" "}
            {formatOdds(toAmerican(c.promoPrice.price))} or better.
          </p>
          <Field label={`Odds you got at ${book.title}`}>
            <input
              value={bookOdds}
              onChange={(e) => setBookOdds(e.target.value)}
            />
          </Field>
          {belowMin && (
            <p className="fin__out" role="alert">
              Shorter than {formatOdds(minOdds)}: the offer may not count it.
            </p>
          )}
          {preview && (
            <p className="fin__sub">
              At those odds the hedge is {formatCents(preview.hedgeStakeCents)}{" "}
              on {c.hedgeOutcome.name} at Novig, locking about{" "}
              {formatCents(
                Math.min(preview.ifPromoWins, preview.ifHedgeWins),
                true,
              )}
              .
            </p>
          )}
          <button
            type="button"
            className="btn btn--primary"
            disabled={got === null || belowMin}
            onClick={placed}
          >
            Placed at {book.title}
          </button>
          <button
            type="button"
            className="fin__link"
            onClick={() => setState({ step: "check" })}
          >
            Back
          </button>
        </div>
      </section>
    );
  }

  if (state.step === "hedge") {
    const { target } = state;
    const got = parseOdds(novigOdds);
    const h = got === null ? null : toDecimal(got);
    const result =
      h === null ? null : convert({ ...scan }, target.bookPrice, h);
    const short =
      result !== null &&
      target.novigLimit !== null &&
      target.novigLimit * 100 < result.hedgeStakeCents;
    function hedged() {
      if (got === null || !result) return;
      bets.add({
        date: today(),
        sport: target.sport,
        event: target.event,
        pick: target.hedgeTeam,
        market: "Moneyline",
        book: "Novig",
        odds: got,
        stakeCents: result.hedgeStakeCents,
        status: "pending",
        kind: "cash",
        pair: target.pair,
        startsAt: target.startsAt,
        notes: `Hedge for a ${label.toLowerCase()} at ${book.title}`,
      });
      if (kind !== "bonus" && promo.stage === "qualify")
        void promos.save({ ...promo, stage: "bonus" });
      setState({
        step: "done",
        lockedCents: Math.min(result.ifPromoWins, result.ifHedgeWins),
      });
    }
    return (
      <section className="fin__guide" aria-label={`Hedge at Novig`}>
        <GuideHead
          title={`${label} at ${book.title}: hedge`}
          onClose={onClose}
        />
        <div className="fin__guide-step">
          <h5 className="fin__guide-title">3. Hedge</h5>
          <p className="fin__guide-do">
            Open Novig. Bet ON <strong>{target.hedgeTeam}</strong> to win (
            {target.event})
            {result && <>, {formatCents(result.hedgeStakeCents)}</>}
            {target.novigPrice !== null &&
              ` at ${formatOdds(toAmerican(target.novigPrice))} or better`}
            . Take the posted price; don't leave an order waiting.
            {target.startsAt &&
              ` Game starts in ${formatIn(Date.parse(target.startsAt) - Date.now())}.`}
          </p>
          <Field label="Novig price now">
            <input
              value={novigOdds}
              onChange={(e) => setNovigOdds(e.target.value)}
            />
          </Field>
          {short && (
            <p className="fin__out" role="alert">
              Novig showed only ${Math.floor(target.novigLimit ?? 0)} at this
              price: check it fills in full.
            </p>
          )}
          <label className="fin__check">
            <input
              type="checkbox"
              checked={matched}
              onChange={(e) => setMatched(e.target.checked)}
            />
            Matched in full on Novig
          </label>
          <button
            type="button"
            className="btn btn--primary"
            disabled={!result || !matched}
            onClick={hedged}
          >
            Hedged
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="fin__guide" aria-label="Converted">
      <GuideHead title={`${label} at ${book.title}: done`} onClose={onClose} />
      <div className="fin__guide-step">
        <h5 className="fin__guide-title">4. Done</h5>
        <p>
          Both bets are logged. This locks about{" "}
          <span className={state.lockedCents >= 0 ? "fin__in" : "fin__out"}>
            {formatCents(state.lockedCents, true)}
          </span>{" "}
          before tax, whichever team wins. Set aside about half of any profit
          for tax.
        </p>
        <button type="button" className="btn btn--primary" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}

function GuideHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <header className="fin__steps-head">
      <h4 className="fin__label fin__steps-title">{title}</h4>
      <button type="button" className="fin__link" onClick={onClose}>
        Cancel
      </button>
    </header>
  );
}
