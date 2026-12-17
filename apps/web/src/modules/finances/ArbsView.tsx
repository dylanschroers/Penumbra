import { useState } from "react";
import {
  type Arb,
  legBets,
  marketLabel,
  pickLabel,
  SUSPECT_MARGIN,
  splitStake,
} from "./arbs";
import { formatOdds, toAmerican } from "./bets";
import { asOfLabel } from "./coinbase";
import { centsToInput, formatCents, parseCents } from "./model";
import { OddsNotes, OddsStatus, useOdds } from "./odds-feed";
import { today, useFinancesState } from "./state";
import { Field, formatPct } from "./ui";

const ROUNDING = [
  { cents: 1, label: "Cents" },
  { cents: 100, label: "$1" },
  { cents: 500, label: "$5" },
];

function ArbCard({
  arb,
  totalCents,
  roundCents,
  logged,
  onLog,
}: {
  arb: Arb;
  totalCents: number;
  roundCents: number;
  logged: boolean;
  onLog: () => void;
}) {
  const split = splitStake(arb, totalCents, roundCents);
  const starts = asOfLabel(arb.commence);
  return (
    <li className="fin__arb">
      <div className="fin__arb-head">
        <span className="fin__in fin__arb-margin">
          {formatPct(arb.margin * 100)}
        </span>
        <span className="fin__row-main">
          <span className="fin__payee">{arb.event}</span>
          <span className="fin__sub">
            {[arb.sport, marketLabel(arb.market), `starts ${starts}`].join(
              " · ",
            )}
          </span>
        </span>
      </div>
      {arb.margin > SUSPECT_MARGIN && (
        <p className="fin__sub fin__out" role="note">
          Check both prices at the book first: a margin this big is usually a
          stale or wrong price.
        </p>
      )}
      <table className="fin__arb-legs">
        <thead>
          <tr>
            <th>Book</th>
            <th>Pick</th>
            <th>Odds</th>
            <th>Stake</th>
            <th>Pays</th>
          </tr>
        </thead>
        <tbody>
          {split.legs.map(({ leg, stakeCents, payoutCents }) => (
            <tr key={`${leg.book}:${leg.outcome}`}>
              <td>{leg.bookTitle}</td>
              <td>{pickLabel(arb, leg)}</td>
              <td>
                {formatOdds(toAmerican(leg.price))}
                {leg.effective !== leg.price && (
                  <span className="fin__sub">
                    {" "}
                    {formatOdds(toAmerican(leg.effective))} after fee
                  </span>
                )}
              </td>
              <td>{formatCents(stakeCents)}</td>
              <td>{formatCents(payoutCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="fin__arb-foot">
        <span className="fin__sub">
          Stake {formatCents(split.totalCents)} · locks in{" "}
          <span className={split.profitCents > 0 ? "fin__in" : "fin__out"}>
            {formatCents(split.profitCents, true)}
          </span>
        </span>
        {logged ? (
          <span className="fin__muted">Logged</span>
        ) : (
          <button type="button" className="fin__link" onClick={onLog}>
            Log as placed
          </button>
        )}
      </div>
    </li>
  );
}

export function ArbsView() {
  const { bets } = useFinancesState();
  const odds = useOdds();
  const [total, setTotal] = useState(centsToInput(10_000));
  const [roundCents, setRoundCents] = useState(100);
  const [logged, setLogged] = useState<Set<string>>(new Set());

  const totalCents = parseCents(total);

  function log(arb: Arb) {
    if (totalCents === null) return;
    for (const bet of legBets(
      arb,
      splitStake(arb, totalCents, roundCents),
      today(),
    ))
      bets.add(bet);
    setLogged((prev) => new Set(prev).add(arb.id));
  }

  const { snapshot } = odds;
  return (
    <section className="fin__list" aria-label="Arbs">
      <div className="fin__form fin__form--fields fin__arb-controls">
        <Field label="Total stake">
          <input
            inputMode="decimal"
            value={total}
            onChange={(e) => setTotal(e.target.value)}
          />
        </Field>
        <Field label="Round to">
          <select
            value={roundCents}
            onChange={(e) => setRoundCents(Number(e.target.value))}
          >
            {ROUNDING.map((r) => (
              <option key={r.cents} value={r.cents}>
                {r.label}
              </option>
            ))}
          </select>
        </Field>
        <OddsStatus odds={odds} />
      </div>

      <OddsNotes odds={odds} />
      {snapshot && totalCents === null && (
        <p className="fin__empty" role="alert">
          Enter a total stake.
        </p>
      )}
      {snapshot && snapshot.arbs.length === 0 && (
        <p className="fin__empty">No arbs right now.</p>
      )}
      {snapshot && totalCents !== null && snapshot.arbs.length > 0 && (
        <ul className="fin__arbs">
          {snapshot.arbs.map((arb) => (
            <ArbCard
              key={arb.id}
              arb={arb}
              totalCents={totalCents}
              roundCents={roundCents}
              logged={logged.has(arb.id)}
              onLog={() => log(arb)}
            />
          ))}
        </ul>
      )}
      <p className="fin__sub">
        Prices move. Confirm each leg at the book before placing it, place the
        harder-to-get leg first, and log only what you placed.
      </p>
    </section>
  );
}
