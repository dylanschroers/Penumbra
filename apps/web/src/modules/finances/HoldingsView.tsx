import { type FormEvent, useState } from "react";
import {
  type AssetKind,
  formatQty,
  type Position,
  parseQty,
  pct,
  positions,
  QTY,
  summarize,
  type Trade,
} from "./holdings";
import { centsToInput, formatCents, parseCents } from "./model";
import { distinct, today, useFinancesState } from "./state";
import {
  Datalist,
  Field,
  FormActions,
  formatPct,
  Gain,
  Stats,
  shortDate,
  toneOf,
} from "./ui";

type Draft = Omit<Trade, "id">;

const TITLE: Record<AssetKind, string> = { stock: "Stocks", crypto: "Crypto" };

const units = (p: Position, kind: AssetKind) =>
  `${formatQty(p.qtyE8)} ${kind === "stock" ? "sh" : p.symbol}`;

function usePortfolio(kind: AssetKind) {
  const { trades, prices } = useFinancesState();
  const list = positions(
    trades.items.filter((t) => t.kind === kind),
    prices,
  );
  return { list, summary: summarize(list) };
}

export function HoldingsCompact({ kind }: { kind: AssetKind }) {
  const { list, summary } = usePortfolio(kind);
  return (
    <>
      <p className="fin__month-name">{TITLE[kind]}</p>
      <Stats
        items={[
          { label: "Value", value: formatCents(summary.valueCents) },
          {
            label: "Unrealized",
            value: formatCents(summary.unrealizedCents, true),
            tone: toneOf(summary.unrealizedCents),
          },
        ]}
      />
      <ul className="fin__cats">
        {list
          .filter((p) => p.qtyE8 > 0)
          .slice(0, 3)
          .map((p) => (
            <li key={p.symbol} className="fin__mini">
              <span>{p.symbol}</span>
              <Gain
                cents={p.unrealizedCents}
                pct={
                  p.unrealizedCents === null
                    ? null
                    : pct(p.unrealizedCents, p.costCents)
                }
              />
            </li>
          ))}
      </ul>
    </>
  );
}

function TradeForm({
  kind,
  initial,
  symbols,
  accounts,
  submitLabel,
  onSubmit,
  onCancel,
  onDelete,
}: {
  kind: AssetKind;
  initial?: Partial<Trade>;
  symbols: string[];
  accounts: string[];
  submitLabel: string;
  onSubmit: (t: Draft) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [date, setDate] = useState(initial?.date ?? today());
  const [symbol, setSymbol] = useState(initial?.symbol ?? "");
  const [side, setSide] = useState<Trade["side"]>(initial?.side ?? "buy");
  const [qty, setQty] = useState(
    initial?.qtyE8 ? formatQty(initial.qtyE8).replaceAll(",", "") : "",
  );
  const [price, setPrice] = useState(
    initial?.priceCents ? centsToInput(initial.priceCents) : "",
  );
  const [fee, setFee] = useState(
    initial?.feeCents ? centsToInput(initial.feeCents) : "",
  );
  const [account, setAccount] = useState(initial?.account ?? "");
  const qtyE8 = parseQty(qty);
  const priceCents = parseCents(price);
  const feeCents = fee.trim() === "" ? 0 : parseCents(fee);
  const valid =
    symbol.trim() !== "" &&
    qtyE8 !== null &&
    priceCents !== null &&
    feeCents !== null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    onSubmit({
      kind,
      date,
      symbol: symbol.trim().toUpperCase(),
      side,
      qtyE8,
      priceCents,
      feeCents,
      account: account.trim(),
      notes: initial?.notes ?? null,
    });
  }

  const listId = `fin-${kind}`;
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
      <Field label="Symbol">
        <input
          placeholder={kind === "stock" ? "VTI" : "BTC"}
          list={`${listId}-symbols`}
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          // biome-ignore lint/a11y/noAutofocus: the form opens on an explicit click
          autoFocus
        />
      </Field>
      <Datalist id={`${listId}-symbols`} values={symbols} />
      <Field label="Side">
        <span className="fin__toggle">
          {(["buy", "sell"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={side === s}
              onClick={() => setSide(s)}
            >
              {s === "buy" ? "Buy" : "Sell"}
            </button>
          ))}
        </span>
      </Field>
      <Field label={kind === "stock" ? "Shares" : "Quantity"}>
        <input
          inputMode="decimal"
          placeholder="0"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
        />
      </Field>
      <Field label="Price each">
        <input
          inputMode="decimal"
          placeholder="0.00"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
      </Field>
      <Field label="Fees">
        <input
          inputMode="decimal"
          placeholder="0.00"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
        />
      </Field>
      <Field label="Account">
        <input
          placeholder={kind === "stock" ? "Brokerage" : "Exchange"}
          list={`${listId}-accounts`}
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        />
      </Field>
      <Datalist id={`${listId}-accounts`} values={accounts} />
      <FormActions
        submitLabel={submitLabel}
        valid={valid}
        onCancel={onCancel}
        onDelete={onDelete}
      />
    </form>
  );
}

function PriceInput({
  symbol,
  cents,
}: {
  symbol: string;
  cents: number | null;
}) {
  const { setPrice } = useFinancesState();
  const [text, setText] = useState(cents === null ? "" : centsToInput(cents));
  const commit = () => {
    const next = parseCents(text);
    if (next !== null && next !== cents) setPrice(symbol, next);
  };
  return (
    <input
      className="fin__price-input"
      aria-label={`Current price of ${symbol}`}
      inputMode="decimal"
      placeholder="Enter price"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}

export function HoldingsView({ kind }: { kind: AssetKind }) {
  const { trades } = useFinancesState();
  const { list, summary } = usePortfolio(kind);
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const open = list.filter((p) => p.qtyE8 > 0);
  const closed = list.filter((p) => p.qtyE8 === 0);
  const mine = trades.items.filter((t) => t.kind === kind);
  const symbols = distinct(mine.map((t) => t.symbol));
  const accounts = distinct(mine.map((t) => t.account));

  const formProps = { kind, symbols, accounts };

  function row(p: Position) {
    const isOpen = p.qtyE8 > 0;
    const shown = expanded === p.symbol;
    return (
      <li key={p.symbol} className={shown ? "fin__detail" : undefined}>
        <button
          type="button"
          className="fin__tx fin__tx--two"
          aria-expanded={shown}
          onClick={() => {
            setEditing(null);
            setExpanded(shown ? null : p.symbol);
          }}
        >
          <span className="fin__row-main">
            <span className="fin__payee fin__symbol">{p.symbol}</span>
            <span className="fin__sub">
              {isOpen
                ? `${units(p, kind)} · avg ${formatCents(p.avgCents)}`
                : `${p.trades.length} trades`}
            </span>
          </span>
          <span className="fin__row-end">
            {isOpen ? (
              <>
                <span>{formatCents(p.valueCents ?? p.costCents)}</span>
                <span className="fin__sub">
                  <Gain
                    cents={p.unrealizedCents}
                    pct={
                      p.unrealizedCents === null
                        ? null
                        : pct(p.unrealizedCents, p.costCents)
                    }
                  />
                </span>
              </>
            ) : (
              <>
                <Gain cents={p.realizedCents} />
                <span className="fin__sub">realized</span>
              </>
            )}
          </span>
        </button>

        {shown && (
          <div className="fin__detail-body">
            <Stats
              items={[
                ...(isOpen
                  ? [
                      { label: "Quantity", value: formatQty(p.qtyE8) },
                      { label: "Avg cost", value: formatCents(p.avgCents) },
                      {
                        label: "Price",
                        value: (
                          <PriceInput
                            key={p.priceCents}
                            symbol={p.symbol}
                            cents={p.priceCents}
                          />
                        ),
                      },
                      { label: "Cost basis", value: formatCents(p.costCents) },
                      {
                        label: "Share of value",
                        value: formatPct(
                          pct(p.valueCents ?? p.costCents, summary.valueCents),
                          false,
                        ),
                      },
                    ]
                  : []),
                {
                  label: "Realized",
                  value: formatCents(p.realizedCents, true),
                  tone: toneOf(p.realizedCents),
                },
              ]}
            />
            <h4 className="fin__label">Trades</h4>
            <ul className="fin__trades">
              {p.trades.map((t) =>
                editing === t.id ? (
                  <li key={t.id} className="fin__editing">
                    <TradeForm
                      {...formProps}
                      initial={t}
                      submitLabel="Save"
                      onSubmit={(next) => {
                        trades.update(t.id, next);
                        setEditing(null);
                      }}
                      onCancel={() => setEditing(null)}
                      onDelete={() => {
                        trades.remove(t.id);
                        setEditing(null);
                      }}
                    />
                  </li>
                ) : (
                  <li key={t.id}>
                    <button
                      type="button"
                      className="fin__trade"
                      aria-label={`Edit ${t.side} of ${t.symbol} on ${t.date}`}
                      onClick={() => setEditing(t.id)}
                    >
                      <span className="fin__sub">{shortDate(t.date)}</span>
                      <span
                        className={`fin__trade-side fin__trade-side--${t.side}`}
                      >
                        {t.side === "buy" ? "Buy" : "Sell"}
                      </span>
                      <span>
                        {formatQty(t.qtyE8)} @ {formatCents(t.priceCents)}
                      </span>
                      {t.feeCents > 0 && (
                        <span className="fin__sub">
                          fee {formatCents(t.feeCents)}
                        </span>
                      )}
                      <span className="fin__sub">{t.account}</span>
                      <span className="fin__amount">
                        {formatCents(
                          Math.round((t.qtyE8 * t.priceCents) / QTY),
                        )}
                      </span>
                    </button>
                  </li>
                ),
              )}
            </ul>
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      <header className="fin__head">
        <h3 className="fin__month-name">{TITLE[kind]}</h3>
        {!adding && (
          <button
            type="button"
            className="fin__link"
            onClick={() => setAdding(true)}
          >
            + Trade
          </button>
        )}
      </header>

      <Stats
        items={[
          { label: "Value", value: formatCents(summary.valueCents) },
          { label: "Cost basis", value: formatCents(summary.costCents) },
          {
            label: "Unrealized",
            value: `${formatCents(summary.unrealizedCents, true)} (${formatPct(
              pct(summary.unrealizedCents, summary.costCents),
            )})`,
            tone: toneOf(summary.unrealizedCents),
          },
          {
            label: "Realized",
            value: formatCents(summary.realizedCents, true),
            tone: toneOf(summary.realizedCents),
          },
        ]}
      />

      {adding && (
        <TradeForm
          {...formProps}
          submitLabel="Add"
          onSubmit={(t) => {
            trades.add(t);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      )}

      <section className="fin__list" aria-label="Positions">
        {open.length === 0 && closed.length === 0 && (
          <p className="fin__empty">No trades yet.</p>
        )}
        {open.length > 0 && (
          <div className="fin__day">
            <h4 className="fin__label">Positions</h4>
            <ul>{open.map(row)}</ul>
          </div>
        )}
        {closed.length > 0 && (
          <div className="fin__day">
            <h4 className="fin__label">Closed</h4>
            <ul>{closed.map(row)}</ul>
          </div>
        )}
      </section>

      {summary.unpriced > 0 && (
        <p className="fin__sample">
          {summary.unpriced} position{summary.unpriced > 1 ? "s have" : " has"}{" "}
          no price; its cost counts as its value.
        </p>
      )}
      <p className="fin__sample">
        Prices are entered by hand: open a position to update its price.
      </p>
    </>
  );
}
