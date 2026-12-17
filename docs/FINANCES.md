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
  `odds` (at least 100 either way), `stake_cents`, `status`
  (pending, won, lost, push, void) and `kind`: `cash`, or `bonus` for a bet
  staked with a book's bonus. A lost bonus bet costs $0, a won one pays only
  its winnings, and its stake counts in neither staked nor open; what bonus
  bets paid shows apart as **From bonus bets**. `kind` is optional on the
  wire and defaults to `cash`, so older clients still sync. `pair` (up to 64)
  is shared by a promo bet and its hedge, and `startsAt` is the game's start;
  both are optional and null on ordinary bets. Profit, record, ROI, win rate
  and open stake are derived (`bets.ts`).
- **`promos`**: one row per sportsbook offer, its `id` the book's key
  (`promos.ts` lists them): `offer`, `offer_kind` (`bet_and_get` or
  `second_chance`), `stage` (fund, qualify, bonus, withdraw, done, skipped),
  `deposited_cents`, `withdrawn_cents`, `bonus_count` and `bonus_cents`
  received, and `next_expiry`. A row `novig` holds only the hedge account's
  deposits and withdrawals. Conversions and promo profit come from the paired
  bets, never stored.
- **`checks`**: progress through the Bets checklist, one row per step that is
  `done` or `skipped`, its `id` the step's key (lowercase letters, digits and
  `-`, up to 64). Clearing a step is a tombstone. The steps themselves live in
  code (`checklist.ts`), so their wording can change without a migration but
  a shipped key never does.

## Arbitrage

The Bets tab has five views: **Log**, the bets table above, **Promos**
(below), each book's offer walked to cash, **Checklist**, Plan 1 as ordered
steps, **Convert**, a scanner of hedges for any promo, and **Arbs**, prices
across books where backing every outcome pays more than it costs.
Plane B: the odds feed holds the truth, so nothing about it syncs; only bets
you log go into `bets`.

- **Feed.** [The Odds API](https://the-odds-api.com), read through the server
  (`apps/server-rs/src/finances/odds.rs`). `PENUMBRA_ODDS_KEY_FILE` names a
  file holding only the key; the server refuses it, and will not start, if
  other users can read it or it holds anything else. The key goes only to the
  feed, never to a client, the database or logs, and errors from the feed
  never repeat the request URL.
- **What it asks for.** `PENUMBRA_ODDS_SPORTS` (default NFL, NCAAF, NBA,
  NCAAB, NHL), `PENUMBRA_ODDS_BOOKMAKERS` (default New Jersey's books on the
  feed: DraftKings, FanDuel, BetMGM, Caesars, BetRivers, Fanatics, theScore
  Bet, Hard Rock, Bally Bet, betPARX, then the exchanges Kalshi, Novig,
  ProphetX and Polymarket US) and `PENUMBRA_ODDS_MARKETS` (`h2h`, `spreads`,
  `totals`; default `h2h`). bet365 and Borgata are not on the feed. Caesars
  and Fanatics come only with a paid plan.
- **Fees.** `PENUMBRA_ODDS_FEES` prices each venue's fee, and every price is
  used after it. `book:rate` is a fee per contract, `rate × p × (1 − p)`, `p`
  the contract's price in dollars: 0.07 for Kalshi (published) and Polymarket
  US (close to it). `book:winnings:rate` takes a share of net winnings, only
  when the bet wins: ProphetX, 0.02. Novig charges nothing on pregame trades,
  so it has no entry. The Novig, ProphetX and Polymarket figures come from
  review sites (2026-12), not the venues' own schedules. Kalshi rounds each
  order's fee up to the cent, which this leaves out.
- **Credits.** One refresh costs, per sport, one credit per market for every
  ten books: the defaults cost 10. The free plan has 500 a month. The server
  logs the cost of a refresh at startup, caches a snapshot for ten minutes,
  and answers a refresh within a minute of the last one from the cache. The
  view shows the credits left.
- **Route.** `GET /finances/odds` (gated) returns `{ asOf, sports, books,
  markets, events, quota: { remaining, used }, skipped, arbs, lines }`, arbs
  best margin first. `lines` is every game, market and line with a price for
  each outcome, and each outcome's prices from every book, best after fees
  first; arbs and conversions are both worked out from it. A sport the feed fails on is skipped and named in `skipped`; 502
  with the feed's reason when every sport fails or it refuses the key, 404
  `not_configured` without a key.
- **What counts as an arb.** For each game that has not started, each market
  and each line (a spread seen from the home side, a total's points), the best
  price for every outcome across books. Moneylines need every outcome the
  feed lists, so a soccer draw must be covered. An arb needs at least two
  books, and the sum of `1 / decimal price after fees` under 1. Margin is
  `1 / sum − 1`: what every outcome returns on the total staked. Prices the
  feed has not seen for 20 minutes are left out.
- **In the view.** Each arb shows its margin, game, market and start, and per
  leg the book, pick, American odds (and after the fee, where there is one),
  stake and payout, for a total stake
  rounded per leg to cents, $1 or $5. The profit shown is the worst outcome
  after rounding, so a thin arb can show a loss. A margin over 5% carries a
  warning: it is more often a stale or wrong price than a real arb. **Log as
  placed** adds one pending bet per leg at its odds after the fee, with the
  book's own odds in its notes.
- **Not in the numbers.** A book's maximum stake, and the odds changing
  before both legs are placed. Nothing places a bet.
- **First live run** (2026-12-16, defaults, 160 games): 39 arbs before fees,
  6 after, from 0.01% to 0.5%. Most paired a heavy favourite at a book with a
  long shot on an exchange.

## Promos

One card per New Jersey book, worked in stages: **Fund** (record the
deposit), **Qualify** (the bet that unlocks the offer, hedged), **Bonus**
(record the bonus bets as they land, then convert each), **Withdraw**, and
**Done**. Each card shows its next action, the stages with `Convert n/N`,
deposits, withdrawals, promo profit from its paired bets, and half of that
to set aside for tax. Novig's deposits and withdrawals sit above the cards.

- **Guided convert**, from **Start** or **Convert** on a card:
  1. *Check*: the best five games for the promo, moneylines only, two
     outcomes (no draws), starting at least two hours out, hedged on Novig
     at its posted price with the depth to take the whole hedge. A qualifying
     or second-chance bet needs odds of −500 or longer unless the book's own
     minimum is known. A book not on the feed (bet365, Borgata) is priced at
     the best other sportsbook, marked as an estimate.
  2. *Book*: which team to back at the book, the stake, and the odds to look
     for. You type the odds you got; **Placed** logs the promo bet with a new
     `pair` and the game's start.
  3. *Hedge*: which team to back on Novig and the stake, recomputed from the
     odds you got and the Novig price you type. **Hedged** needs **Matched in
     full** ticked, and logs the hedge in the same pair. A qualifying or
     first second-chance bet moves the card to Bonus.
  4. *Done*: what the pair locks in, before tax.
- **Second chance.** A cash first bet refunded as bonus bets if it loses is
  hedged with `H = S(b − c) / h`, `c` the refund's value once converted
  (0.7).
- **Banners.** A pending promo bet alone in its pair shows in red at the top,
  with the time to kickoff and **Hedge now**, which reopens step 3. A book
  whose next bonus bet expires within a day shows in amber.
- **Depth.** The snapshot asks the feed for `includeBetLimits`, at no extra
  credits, and each price carries `limit`, the dollars the venue will take;
  the exchanges report it.

## Checklist

Plan 1 from [BETS_PLAN.md](BETS_PLAN.md) as steps in order: get ready (taxes,
books already joined, funding Novig), then each book's sign-up offer (join,
qualify and hedge, convert the bonus), second-chance offers, smaller books,
and finishing up. Each of your steps has a checkbox and **Skip**; a book's
offer has **Skip book**. **Next** marks your first open step. Claude's steps
(features the plan needs) are ticked by the release that ships them, set in
`checklist.ts`, and never block yours. Ticks sync through `checks`.

## Promo conversion

**Convert** finds the hedge that turns a book's promo into the most money,
from the same snapshot (no extra credits). Plan 1 in
[BETS_PLAN.md](BETS_PLAN.md).

- **Promos.** A **bonus bet** stakes the book's money and pays only the
  winnings: back side A at the book for `B` at decimal `b`, back side B
  elsewhere at `h` (after fees) with `H = B(b − 1) / h`, and either way you
  keep about `B(b − 1)(1 − 1/h)`. A **qualifying bet** is your own cash
  placed to unlock a promo: `H = S·b / h`, and the result is the smallest
  loss. Only two-way lines; the hedge is the best other book on the opposite
  side.
- **Ranked after tax.** Each conversion shows what it locks in before tax and
  its expected profit after a tax estimate, and the list is ranked by the
  latter. Federal and state rates default to 22% and New Jersey's 5.525%. The
  estimate taxes each side's winnings, subtracts 90% of losses federally only
  if **I itemize** is on, and nets losses for the state. The chance of each
  side comes from the best prices on both.
- **Log both** adds the promo bet (`kind` bonus for a bonus bet) and the
  hedge as pending bets.
- **Not in the numbers.** Hedge depth on the exchange, a book's limits, a
  promo's own minimum odds (use **Min odds**), and prices moving before both
  are placed. Nothing places a bet.
- **First live run** (2026-12-16, 160 games, DraftKings, $100 bonus bet):
  best hedges on Novig lock in $70 to $76 before tax, about $40 after at 22%
  federal without itemizing.

### Tax

Checked 2026-12-16 before building this; an estimate, not advice.

- **Federal.** Every winning bet's winnings are income. From 2026
  (IRC 165(d) as amended by the One Big Beautiful Bill Act) losses offset
  winnings only up to 90%, and only if you itemize; on the standard deduction
  ($16,100 single in 2026) they offset nothing. A fix to the 90% cap had not
  passed by December 2026.
- **New Jersey.** Gambling winnings are one category, netted against the same
  year's losses but never below zero (TB-20(R)), whether or not you itemize
  federally.
- **Exchange contracts.** Whether Kalshi, Novig, ProphetX or Polymarket US
  contracts are gambling, capital assets or Section 1256 contracts is
  unsettled; if their losses count as capital losses, the hedge leg's loss
  becomes usable and more of the value survives. Novig reportedly issues a
  1099-MISC past $2,000 of net winnings.
- **What it means.** In the worst case (standard deduction, everything treated
  as gambling, 22% bracket) a bonus bet converted at 75% keeps about 50% after
  tax; itemizing keeps about 60%. Still worth doing, but every promo should be
  ranked after tax, every leg logged, and a tax professional consulted before
  volume gets large.

## Planned

Bets: promo conversion, +EV betting and boost arbs, in that order, are
planned in [BETS_PLAN.md](BETS_PLAN.md).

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
