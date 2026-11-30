# Penumbra: Finances module

## Planned

Nothing here is built. Build one slice at a time, use it for a while, and
only then decide the next one. Add a table or field when a slice needs it,
not before.

### Fundamentals

- Owned data (Plane A): stored locally, synced like tasks, works offline.
- Money is an integer in cents (`amount_cents`), never a float. Negative is
  money out. One currency, set once.
- No bank connection. Data gets in by hand, later by CSV.

### Slice 1: sync more than one table

Sync handles only tasks today. Make adding a table a schema entry plus a
registration, with tasks moved onto it and no change on the wire
(conformance green on the Rust server).

Done when: tasks sync exactly as before, and a second table could be added
without copying the tasks code.

### Slice 2: a transaction list

One table, `transactions`: `id`, `date`, `amount_cents`, `payee`,
`category` (free text), `notes`, plus the sync columns. A Finances module to
add, edit and delete them, grouped by month with a month total.

Done when: a transaction entered on the Mac shows on the MSI after sync, and
a delete propagates.

### After that, candidates (pick when slice 2 shows the need)

- Spend per category for a month, from the free-text `category`.
- A monthly limit per category.
- CSV import from a bank export, with dedupe.
- Accounts, if one list stops being enough.
- Stocks and crypto: a `trades` table (`kind` stock or crypto, `date`,
  `symbol`, `side`, `qty_e8` as integer 1e-8 units, `price_cents`,
  `fee_cents`, `account`, `notes`) and a `prices` table (`symbol`,
  `price_cents`, `as_of`) entered by hand. Positions, average cost, realized
  and unrealized gain are derived, never stored.
- Bets: a `bets` table (`date`, `sport`, `event`, `pick`, `market`, `book`,
  American `odds`, `stake_cents`, `status` pending/won/lost/push/void,
  `notes`). Profit, record, ROI, win rate and open stake are derived.

The module already shows Spending, Stocks, Crypto and Bets tabs on sample
data (`apps/web/src/modules/finances`), with the derivations above in
`holdings.ts` and `bets.ts`, so these tables can be picked in any order.

## Coinbase

The Crypto tab shows your Coinbase account, read-only. It is Plane B:
Coinbase holds the truth, so nothing about it syncs between devices.

- **Key.** `PENUMBRA_COINBASE_KEY_FILE` on the server names the JSON file
  Coinbase hands out (`name` and an ECDSA `privateKey`). The key never
  reaches a browser, the database or sync. The server will not start if the
  variable is set and the file is unusable.
- **View only.** Before its first read the server asks Coinbase what the key
  may do (`/api/v3/brokerage/key_permissions`) and refuses, for as long as it
  runs, a key that can trade or transfer. Penumbra never places orders or
  moves funds.
- **Route.** `GET /finances/coinbase` (gated like every route) returns
  `{ asOf, balances, trades, prices }`. Each Coinbase request carries a fresh
  ES256 JWT that lasts two minutes. Results are cached in memory for five
  minutes; `?refresh=1` asks Coinbase again. Without a key the route answers
  404 `not_configured` and the tab shows no Coinbase line.
- **Where the numbers come from.** Balances from v3 accounts. History from v2
  transactions for every wallet, because this account's buys never appear as
  v3 fills. Prices are the middle of Coinbase's best bid and ask in USD.
- **How history becomes trades** (`apps/server-rs/src/finances/coinbase.rs`):
  `buy`, `sell` and `trade` (a conversion, one row per side) are buys or
  sells at their USD value; rewards (`interest`, anything with `reward` or
  `earn`) are buys at their value that day; anything else that moves an
  amount is a transfer in or out. Cash rows are skipped. Fees are not split
  out.
- **Transfers and unknown cost** (`holdings.ts`). A transfer in adds units
  whose cost is unknown; a transfer out takes its share of cost with it and
  realizes nothing. Unknown-cost units are left out of cost basis, unrealized
  gain and their share of realized gain, and a position shows how many it
  holds.
- **In the tab.** The Crypto tab shows only Coinbase: no sample data and no
  hand entry, and nothing can be edited. Until a snapshot arrives it shows no
  numbers, only why: the server it can't reach, or that the server has no
  Coinbase key. If Coinbase's balance and its history disagree, the position
  says by how much. The browser keeps the last snapshot and shows it, with its
  time, when the server can't be reached.

Checked against the real account on 2026-11-29 (v2 history from 2021, BTC and
ETH held): balances match the history exactly for every coin.

### Planned for Coinbase

- Check one buy against its Coinbase receipt to see whether the USD value
  includes the fee.
- Coins that came from the old Coinbase Pro arrive as transfers with unknown
  cost; their real cost would need Pro's own export.
- A daily value snapshot, for a value-over-time chart (needs storage).
- The same route shape for stocks (Schwab's API or SnapTrade for Fidelity).
