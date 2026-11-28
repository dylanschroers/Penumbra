# Penumbra: Finances module

## Planned

Nothing here is built yet. Each slice below is meant to be useful on its own
and fit one session. The order matters: each one builds on the one before.

### Goal

See where money goes and whether spending is on track, from any device,
offline. No bank connection until the manual version earns its place.

### Data planes

- **Plane A (owned):** accounts, transactions entered or imported by the user,
  categories, budgets. Local SQLite is the source of truth, synced like tasks.
- **Plane B (external):** balances and transactions fetched from a bank or
  aggregator. Read-only, cached for offline reading, never acted on when
  stale (docs/ARCHITECTURE.md). Only slice 6 touches this.

Money is stored as integer minor units (`amount_minor`, cents) plus a
`currency` code. Never floats. Sign: negative is money out.

### Slice 1: a second synced table

Sync today is tasks-only: one table, one `/sync/tasks` route, one outbox
kind. Generalize it so a new table is a schema entry plus a registration,
not a copy of the tasks path. Move tasks onto it with no wire change
(conformance must stay green on both servers).

Done when: a throwaway second table syncs between two browsers in a
headless test, and `/sync/tasks` behaves exactly as before.

### Slice 2: transactions by hand

Tables `fin_accounts` (id, name, currency, kind) and `fin_transactions`
(id, account_id, occurred_on, amount_minor, payee, category_id, notes),
both with `deletedAt`/`rev`. A Finances module: add, edit, delete a
transaction; list by month with a running total per account.

Done when: a transaction entered on the Mac shows on the MSI after sync,
and a delete propagates.

### Slice 3: categories and a month view

`fin_categories` (id, name, parent_id). Assign on entry. Month view: spend
per category, this month against last month. Compact dock view shows month
to date spend.

### Slice 4: budgets

`fin_budgets` (category_id, month, limit_minor). Month view shows each
category against its limit; the dock card flags any over budget.

### Slice 5: CSV import

Import a bank's CSV export: map columns once per account (saved), preview,
then insert. Dedupe on (account, date, amount, payee) so re-importing an
overlapping export adds nothing. Still Plane A: the user owns imported rows.

### Slice 6: assistant tools (optional)

One read tool, `finance_summary(month)`, for the assistant to answer "how
much did I spend on food this month". Read-only: no tool writes
transactions. Adding a tool needs a tool-eval run (docs/EVAL.md), since the
small model degrades as tools are added.

### Later, only if wanted

- Bank sync through an aggregator (Plane B). Needs a decision on which one,
  where its credentials live (server only, never a client), and the LAN/TLS
  work that is deferred today.
- Recurring transactions, multi-currency totals.

### Open questions

- One currency, or per-account currencies from the start? The schema allows
  both; the totals UI is simpler with one.
- Does the server need finance data at all beyond relaying sync, or should
  slice 6's tool run on the client only?
