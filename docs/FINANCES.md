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

## Connected accounts: Coinbase first

Coinbase goes first because it is Plane B, not Plane A: Coinbase holds the
truth, so there is nothing to sync between devices and slices 1 and 2 above
are not needed for it. It also has an official read-only API for your own
account. Fidelity (no API, aggregator or CSV only) and bet365 (no API at all)
come later or stay manual.

### Rules

- The key lives only on the server (serverbox), never in the browser, the
  sync tables or the database. Two env vars: `PENUMBRA_COINBASE_KEY_NAME` and
  `PENUMBRA_COINBASE_KEY_FILE` (path to the private key, mode 600).
- The key is a CDP key with only the `view` permission, made as ECDSA
  (ES256), since Coinbase says Ed25519 can fail on these endpoints. On
  startup the server asks Coinbase for the key's permissions
  (`/api/v3/brokerage/key_permissions`) and turns the integration off,
  loudly, if the key can trade or transfer.
- Read only. Penumbra never places orders or moves funds.
- Plane B: the browser caches the last snapshot to show offline, always with
  its "as of" time, and never treats it as current.

### Step 0: check what Coinbase returns (no code merged)

Make the view-only key, then call three endpoints from a throwaway script on
the Mac: accounts (`/api/v3/brokerage/accounts`), fills
(`/api/v3/brokerage/orders/historical/fills`) and transactions
(`/v2/accounts/:id/transactions`). The docs don't say whether buys made in
the regular Coinbase app show up as fills or only as transactions, so this
decides which one is the trade history.

Done when: we know which endpoint lists every buy and sell on the account.

Result (2026-11-29, against the real account with a view-only ECDSA key):
the key reports view only. Fills (v3) are empty: nothing was ever bought
through Advanced Trade. All history is in v2 transactions (180 from 2021 to
2026): `buy`, `sell`, `trade` (a crypto-to-crypto conversion, one row per
side, linked by `trade.id`), `interest` (rewards), and transfers (`send`,
`pro_withdrawal`, `exchange_deposit`, fiat deposits and withdrawals). Each
row has `amount` in the asset and `native_amount` in USD. v3 accounts give
current balances. So the server reads v2 transactions for history and v3
accounts for balances.

How rows map to trades in step 1:

- `buy` / `sell`: a trade at `native_amount`.
- `trade`: a sell of one asset and a buy of the other, both at the same USD
  value.
- `interest`: a buy at its USD value on the day (income, so that is its
  cost).
- Transfers: not trades. They move quantity without a price, which shows as
  the balance gap in step 2. Coins that came from the old Coinbase Pro have no
  buy history here.
- Unverified: whether `native_amount` on a buy includes Coinbase's fee. Check
  one buy against the Coinbase receipt before trusting cost basis to the cent.

### Step 1: one server route

`GET /finances/coinbase`, behind the existing device auth, returns one
snapshot:

```
{ asOf, balances: [{ symbol, qtyE8 }],
  trades: [Trade with kind "crypto", account "Coinbase", id "cb:<id>"],
  prices: { BTC: cents, ... } }
```

The server signs a short-lived JWT per request (ES256, 2-minute expiry, the
method and path in the `uri` claim), pages through v2 transactions for every
account, and maps them to the web's `Trade` shape in integer units (cents, 1e-8). Prices come from
Coinbase's best bid/ask for each held asset in USD. No storage: each call
asks Coinbase. Tests use a fixed key and recorded responses, no network.

Done when: the route on serverbox returns real balances and trades, and a
key with trade permission is refused.

### Step 2: show it in the Crypto tab

The Crypto tab loads the snapshot (and a Refresh button reloads it).
Coinbase trades join the hand-entered ones in the same position maths but are
read-only, marked "Coinbase". Coinbase prices replace hand prices for those
symbols. Where the Coinbase balance and the quantity from trades disagree
(transfers in or out, staking rewards), the position shows the gap instead of
guessing a cost for it. Offline, the cached snapshot shows with its time.

Done when: the Crypto tab on the Mac and the MSI shows the same Coinbase
positions, and a buy made on Coinbase shows up after Refresh.

### Later

- A daily value snapshot, for a value-over-time chart (needs storage).
- Handling transfers in and staking rewards as cost-basis events.
- The same route shape for stocks (Schwab's API or SnapTrade for Fidelity).
