# Penumbra: Finances module

## Transactions

The Spending tab is the `transactions` table: owned data (Plane A), stored in
the local database, synced like tasks ([SYNC.md](SYNC.md)) through
`/sync/transactions`, and working offline.

- **Columns.** `id`, `date` (the day, `YYYY-MM-DD`, no time zone),
  `amount_cents` (integer, negative is money out, never zero, at most ten
  million dollars either way), `payee` (1 to 200 characters), `category`
  (free text, up to 100, may be empty), `notes`, plus `user_id`,
  `created_at`, `updated_at` and the sync columns. One currency, USD.
- **Rules** live once in `transactionInput` (`packages/shared`); the client
  checks them before writing, and the server's `SyncTransaction` mirrors them,
  checked by conformance.
- **In the tab.** Add, edit and delete, grouped by day within a month, with
  the month's in, out and net and spend per category. A delete is a tombstone,
  so it reaches every device.
- No bank connection: data gets in by hand.

## Stocks and bets

Also owned, synced data, each table at `/sync/<table>`, its rules once in
`packages/shared/src/validation/finances.ts` and mirrored by the server
(`apps/server-rs/src/finances`).

- **`trades`**: `kind` (stock or crypto), `date`, `symbol` (1 to 20 of
  `A-Z 0-9 . - /`), `side` (buy, sell, or a transfer `in` or `out`), `qty_e8`
  (integer 1e-8 units, at least one), `price_cents` per whole unit, `fee_cents`
  and `account`. Positions, average cost, realized and unrealized gain are
  derived (`holdings.ts`), never stored. The Stocks tab enters trades by hand;
  the Crypto tab shows only Coinbase.
- **`prices`**: one row per symbol, its `id` the symbol, so two devices
  pricing the same symbol write the same row and last write wins. Entered by
  hand from an open position.
- **`bets`**: `date`, `sport`, `event`, `pick`, `market`, `book`, American
  `odds` (at least 100 either way), `stake_cents` and `status`
  (pending, won, lost, push, void). Profit, record, ROI, win rate and open
  stake are derived (`bets.ts`).

## Planned

### Candidates

- A monthly limit per category.
- CSV import from a bank export, with dedupe.
- Accounts, if one list stops being enough.
- Stock prices fetched instead of typed, through the server (Plane B).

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

### Security

What holds today, checked on 2026-11-30:

- **The key.** Read from a file the server refuses if group or others can
  read it (like ssh); its text is wiped from memory after parsing. Only the
  path is in the environment, so `docker inspect` shows no key. On the Mac it
  is in `~/.penumbra/coinbase/` (mode 700), outside the synced folder.
- **What it can do.** View only: the server checks with Coinbase before its
  first read and refuses a key that can trade or transfer.
- **On the wire to Coinbase.** TLS. Each request carries an ES256 token bound
  to that method and path, valid two minutes, so a captured token can't be
  replayed elsewhere or later.
- **Who can read it from Penumbra.** Only callers that pass the gate: a valid
  device token, or the agent secret. Production sets the secret, so loopback
  gets no free pass there, and trusts no forwarding headers. Device tokens are
  stored hashed and can be revoked.
- **In the browser.** The last snapshot is cached in localStorage for offline
  reading, tied to the server it came from, and wiped when that server
  refuses the device's token.
- **On the network.** Production listens only on serverbox's ZeroTier address
  (`10.144.68.30:3000`), whose traffic ZeroTier encrypts; the LAN address
  `192.168.1.129` gets no answer. On serverbox the key is
  `/srv/penumbra/prod/deploy/secrets/coinbase.json`, uid 1000 (the server's
  user), mode 600, in a mode 700 directory, mounted read-only.

Known gaps, most important first:

1. **Serverbox's `agent` account is in the `docker` group**, which is root
   there, so it can read the key. Accepted for a view key; for a trade key, it
   argues for the Coinbase IP allowlist and a small dedicated portfolio.
2. **No Content Security Policy** in the web app or desktop app. Injected
   script could read the device token and the cached snapshot. Nothing renders
   outside content as HTML today.
3. **The key has no IP allowlist on Coinbase yet.** Serverbox reaches
   Coinbase from the home address `67.80.95.47`, shared with every device at
   home. Allowlisting it makes a copied key useless outside the home network;
   if the ISP changes the address, the key stops working until the allowlist
   is updated.
4. **Two copies of the view key**: serverbox and the Mac
   (`~/.penumbra/coinbase/`, for local testing).
5. **Binding to the ZeroTier address after a reboot** is unverified: if
   Docker starts the container before ZeroTier has its address, the bind can
   fail. The `rust` test stack binds the same way.

### Before any key can trade

A trading key gets its own file and permission check, separate from the view
key, and nothing places an order until all of these exist:

- **Coinbase side.** A trade-only key (never transfer), IP-allowlisted to
  serverbox, scoped to a separate portfolio that holds only what the bot may
  risk.
- **Transport.** Only over ZeroTier or TLS, as production is now.
- **Limits the server enforces**, set in server config, not by any client:
  allowed products, largest single order, most spent per day, most open
  orders, and a daily loss that stops trading.
- **A kill switch** that stops all trading at once, and a dry-run mode that is
  the default.
- **An audit log.** Every order intent, decision, and Coinbase reply in an
  append-only table, with a client order id so a retry can't double-order.
- **Who can change the rules.** Not an ordinary device token: changing limits
  or strategy needs a separate credential, and the assistant has no trading
  tool at all, so a prompt injection can't place or loosen an order.

### Planned for Coinbase

- Check one buy against its Coinbase receipt to see whether the USD value
  includes the fee.
- Coins that came from the old Coinbase Pro arrive as transfers with unknown
  cost; their real cost would need Pro's own export.
- A daily value snapshot, for a value-over-time chart (needs storage).
- The same route shape for stocks (Schwab's API or SnapTrade for Fidelity).
