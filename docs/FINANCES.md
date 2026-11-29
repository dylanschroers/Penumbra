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
