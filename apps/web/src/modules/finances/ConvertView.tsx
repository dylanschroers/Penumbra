import { useMemo, useState } from "react";
import { marketLabel, outcomeLabel } from "./arbs";
import { formatOdds, parseOdds, toAmerican, toDecimal } from "./bets";
import { asOfLabel } from "./coinbase";
import {
  type Conversion,
  conversionBets,
  conversions,
  DEFAULT_TAX,
  type Promo,
  type PromoKind,
} from "./convert";
import { centsToInput, formatCents, parseCents } from "./model";
import { OddsNotes, OddsStatus, useOdds } from "./odds-feed";
import { today, useFinancesState } from "./state";
import { Field } from "./ui";

const EXCHANGES = new Set(["kalshi", "novig", "prophetx", "polymarket_us"]);
const SHOWN = 15;

function parseRate(text: string): number | null {
  const n = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(n) && n >= 0 && n < 100
    ? n / 100
    : null;
}

function ConversionCard({
  c,
  logged,
  onLog,
}: {
  c: Conversion;
  logged: boolean;
  onLog: () => void;
}) {
  const legs = [
    {
      role: "Promo",
      price: c.promoPrice,
      outcome: c.promoOutcome,
      stake: c.promoStakeCents,
    },
    {
      role: "Hedge",
      price: c.hedgePrice,
      outcome: c.hedgeOutcome,
      stake: c.hedgeStakeCents,
    },
  ];
  return (
    <li className="fin__arb">
      <div className="fin__arb-head">
        <span
          className={`fin__arb-margin ${c.afterTaxCents > 0 ? "fin__in" : "fin__out"}`}
        >
          {formatCents(c.afterTaxCents, true)}
        </span>
        <span className="fin__row-main">
          <span className="fin__payee">{c.line.event}</span>
          <span className="fin__sub">
            {[
              c.line.sport,
              marketLabel(c.line.market),
              `starts ${asOfLabel(c.line.commence)}`,
            ].join(" · ")}
          </span>
        </span>
      </div>
      <table className="fin__arb-legs">
        <thead>
          <tr>
            <th />
            <th>Book</th>
            <th>Pick</th>
            <th>Odds</th>
            <th>Stake</th>
          </tr>
        </thead>
        <tbody>
          {legs.map((leg) => (
            <tr key={leg.role}>
              <td>{leg.role}</td>
              <td>{leg.price.bookTitle}</td>
              <td>
                {outcomeLabel(
                  c.line.market,
                  leg.outcome.name,
                  leg.outcome.point,
                )}
              </td>
              <td>
                {formatOdds(toAmerican(leg.price.price))}
                {leg.price.effective !== leg.price.price && (
                  <span className="fin__sub">
                    {" "}
                    {formatOdds(toAmerican(leg.price.effective))} after fee
                  </span>
                )}
              </td>
              <td>{formatCents(leg.stake)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="fin__arb-foot">
        <span className="fin__sub">
          Locks in{" "}
          <span className={c.lockedCents > 0 ? "fin__in" : "fin__out"}>
            {formatCents(c.lockedCents, true)}
          </span>{" "}
          before tax · about {formatCents(c.afterTaxCents, true)} after
        </span>
        {logged ? (
          <span className="fin__muted">Logged</span>
        ) : (
          <button type="button" className="fin__link" onClick={onLog}>
            Log both
          </button>
        )}
      </div>
    </li>
  );
}

export function ConvertView() {
  const { bets } = useFinancesState();
  const odds = useOdds();
  const { snapshot } = odds;
  const [kind, setKind] = useState<PromoKind>("bonus");
  const [book, setBook] = useState("");
  const [amount, setAmount] = useState(centsToInput(10_000));
  const [minOdds, setMinOdds] = useState("");
  const [federal, setFederal] = useState(String(DEFAULT_TAX.federal * 100));
  const [state, setState] = useState(String(DEFAULT_TAX.state * 100));
  const [itemize, setItemize] = useState(DEFAULT_TAX.itemize);
  const [logged, setLogged] = useState<Set<string>>(new Set());

  const books = useMemo(() => {
    const titles = new Map<string, string>();
    for (const line of snapshot?.lines ?? [])
      for (const outcome of line.outcomes)
        for (const p of outcome.prices)
          if (!EXCHANGES.has(p.book)) titles.set(p.book, p.bookTitle);
    return [...titles].sort((a, b) => a[1].localeCompare(b[1]));
  }, [snapshot]);
  const promoBook =
    book ||
    (books.find(([key]) => key === "draftkings") ?? books[0])?.[0] ||
    "";

  const amountCents = parseCents(amount);
  const min = minOdds.trim() === "" ? null : parseOdds(minOdds);
  const tax = {
    federal: parseRate(federal),
    state: parseRate(state),
    itemize,
  };
  const problem =
    amountCents === null || amountCents <= 0
      ? "Enter the promo amount."
      : minOdds.trim() !== "" && min === null
        ? "Minimum odds should be American, like -200 or +150."
        : tax.federal === null || tax.state === null
          ? "Tax rates should be percents under 100."
          : null;

  const promo: Promo | null =
    problem || amountCents === null
      ? null
      : {
          kind,
          book: promoBook,
          amountCents,
          minPrice: min === null ? null : toDecimal(min),
        };
  const ranked =
    snapshot && promo && tax.federal !== null && tax.state !== null
      ? conversions(snapshot.lines, promo, {
          federal: tax.federal,
          state: tax.state,
          itemize,
        }).slice(0, SHOWN)
      : [];

  function log(c: Conversion) {
    if (!promo) return;
    for (const bet of conversionBets(c, promo, today())) bets.add(bet);
    setLogged((prev) => new Set(prev).add(c.id));
  }

  return (
    <section className="fin__list" aria-label="Convert">
      <div className="fin__form fin__form--fields fin__arb-controls">
        <Field label="Promo">
          <span className="fin__toggle">
            {(["bonus", "qualifying"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
              >
                {k === "bonus" ? "Bonus bet" : "Qualifying bet"}
              </button>
            ))}
          </span>
        </Field>
        <Field label="Book">
          <select value={promoBook} onChange={(e) => setBook(e.target.value)}>
            {books.map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Amount">
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Min odds">
          <input
            placeholder="any"
            value={minOdds}
            onChange={(e) => setMinOdds(e.target.value)}
          />
        </Field>
        <Field label="Federal %">
          <input
            inputMode="decimal"
            value={federal}
            onChange={(e) => setFederal(e.target.value)}
          />
        </Field>
        <Field label="State %">
          <input
            inputMode="decimal"
            value={state}
            onChange={(e) => setState(e.target.value)}
          />
        </Field>
        <label className="fin__check">
          <input
            type="checkbox"
            checked={itemize}
            onChange={(e) => setItemize(e.target.checked)}
          />
          I itemize
        </label>
        <OddsStatus odds={odds} />
      </div>

      <OddsNotes odds={odds} />
      {snapshot && problem && (
        <p className="fin__empty" role="alert">
          {problem}
        </p>
      )}
      {snapshot && !problem && ranked.length === 0 && (
        <p className="fin__empty">Nothing to hedge at this book right now.</p>
      )}
      {ranked.length > 0 && (
        <ul className="fin__arbs">
          {ranked.map((c) => (
            <ConversionCard
              key={c.id}
              c={c}
              logged={logged.has(c.id)}
              onLog={() => log(c)}
            />
          ))}
        </ul>
      )}
      <p className="fin__sub">
        Ranked by expected profit after a tax estimate: winnings taxed in full,
        losses deducted only if you itemize (90% of them federally from 2026),
        and netted for the state. An estimate, not tax advice. Confirm both
        prices before placing, place the promo first, and check the hedge
        exchange has the depth.
      </p>
    </section>
  );
}
