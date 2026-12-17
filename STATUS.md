# STATUS.md

What's true now. Update the relevant entry before you finish a task: what
landed, what's left, and what you could not verify. Delete entries once merged
and cleaned up.

Last updated: 2026-12-16

## Production

serverbox runs the Rust server (release image, ZeroTier only) and a Vulkan
llama.cpp router; its updater deploys each release with a backup and rolls back
on a failed health check ([docs/RELEASES.md](docs/RELEASES.md)). The Mac and
MSI desktop apps update themselves from releases. Latest release: v0.2.4.

Not verified: the MSI desktop app taking an update or syncing to serverbox
(it has never connected); the launch-time update check.

## Branches

| Branch | What | State |
|---|---|---|
| `review/finance-umbra` | Throwaway: `main` plus the finance and Umbra branches, built for review before they merged. Its server runs on serverbox (`/srv/penumbra/review`, :3100) with the Mac's agent reporting to it | Everything it held is now on `main`. Delete it, and take the serverbox stack down with `down -v`, once the review is over. |
| `feat/umbra-install` | Umbra slice 3 minus the signing key: `apps/umbra/install.sh` (download for the OS and CPU, checksum, system user, enrol, systemd or launchd service), release jobs that publish four agent binaries, the script and `umbra-SHA256SUMS`, **+ Add machine** in the module showing the pinned one-line command, and **Revoke agent** in a machine's panel. A revoked agent now exits 0 so its service stays stopped | Ready for review, not merged. Lint, typecheck, tests (468 web, 144 shared), fmt, clippy and tests for all three crates, and conformance (337) pass. Checked on serverbox in containers: the server image builds; shellcheck is clean; in a clean Ubuntu 24.04 the script creates the user, enrolls over HTTPS with the pin, reports, re-runs without a code, refuses a wrong pin, and `systemd-analyze verify` accepts the unit. Checked headless against a local server: the panel's code and pin enroll a real agent, and Revoke removes it. Not verified: the macOS path (needs sudo on a Mac), systemd actually running the unit, and the release jobs (they run only on a tag). |
| `fix/umbra-measure` | On top of `feat/umbra-install`: the Umbra map measures its container instead of the `<svg>`, which older WebKit (the macOS 13 desktop app) sizes by its contents, drawing the fleet thousands of pixels off screen | Ready for review, not merged. Lint and tests (469 web) pass; a test fails on the old code. The cause is inferred from the spec and the symptoms, not reproduced: no Safari 16 here. Confirm in the desktop app. |
| `feat/umbra-agent-account` | `install.sh --agent-key KEY [--agent-from IP]` also creates the key-only `agent` login (locked password, journal access, no sudo) and turns on SSH on Linux; the Add machine panel has fields for the key and source and adds them to the command | Ready for review, not merged. Lint, typecheck and web tests pass; shellcheck is clean. Checked in a Fedora 41 container: the v0.2.6 download, enrol over HTTPS and a report work; both users are created with the right modes; a rerun adds no duplicate key; a bad key is refused; SSH as `agent` works with the key, and a key limited to another source and password login are refused. Checked headless with a mocked server: the panel flags a bad key, adds the key and source to the command, and remembers them after a reload. On Bazzite the v0.2.6 script left the binary with its temp-folder SELinux label, so systemd could not run it; the script now copies it into place and runs restorecon. Not verified: that fix on a real SELinux machine. Needs a release for the one-line command to carry it. |
| `docs/umbra` | The first Umbra plan | Superseded: docs/UMBRA.md on `main` carries it forward. Delete when convenient. |
| `feat/rust-server` | The MSI runs the server natively with systemd and self-updates; releases publish only after every platform builds | 3 commits ahead of main, pushed, not merged. The MSI already runs it. |
| `feat/trading` | Coinbase candle seeding, backtester, and a Paper tab in Finances; no keys, no orders | 5 commits, not pushed. Test stack on serverbox (:3300, :3301). The default EMA strategy loses to fees in backtest. |
| `feat/bets-promos` | A **Promos** view in Bets: one card per NJ book through fund, qualify, convert n/N, withdraw, with deposits, withdrawals, promo profit and a tax set-aside, plus Novig's ledger. A guided convert checks the game (moneyline, no draw, 2 h out, Novig depth), names the team to back at the book, sizes the Novig hedge from the odds actually got, and logs both as a pair. Red banner for an unhedged promo bet with time to kickoff; amber for bonus bets expiring within a day. Second chance (`H = S(b − c)/h`) and estimated prices for books off the feed. Synced `promos` table; bets gain `pair` and `startsAt`; the odds snapshot carries each price's depth | Lint, typecheck, web (508), shared (144), server tests, and conformance (369) pass. Driven headless on live odds (155 games, every Novig price with depth): deposit, qualify, place, the unhedged banner, hedge and done all work. Not merged, not pushed, not deployed. |
| `feat/bets-checklist` | A **Checklist** view in Bets: Plan 1 as 37 ordered steps (get ready, each book's sign-up offer, second-chance offers, smaller books, finish), with tick, Skip and Skip book, a Next marker, and Claude's steps ticked by the release that ships them. Progress syncs through a new `checks` table (`/sync/checks`) | Lint, typecheck, web (496), shared (144), server tests, and conformance (351) pass. Checked headless: ticking a step moves Next. |
| `feat/bets-convert` | Plan 1 (promo conversion), slices P1a and P1b, on top of `docs/bets-plan`. Exchange fees corrected (Novig none pregame, ProphetX 2% of net winnings, Kalshi and Polymarket US per contract). `GET /finances/odds` also returns every book's price per line. Bets get a synced `kind` (`cash` or `bonus`; a lost bonus bet costs $0, promo profit shows apart). A **Convert** view hedges a bonus or qualifying bet at the best other book, ranked by expected profit after a tax estimate (federal and state rate, itemizing), and **Log both** records the pair. New bets date by the local day, not UTC. Tax findings in docs/FINANCES.md | Lint, typecheck, web finance and db tests, server fmt, clippy and tests (48 lib), and conformance (340) pass. Checked headless with a live snapshot (10 credits, 458 left): $100 DraftKings bonus bets convert at $70 to $76 before tax, about $40 after; logging adds the bonus bet and its hedge. Not merged, not pushed, not deployed. |
| `feat/bets-arbs` | Arbitrage slice 1: `GET /finances/odds` reads The Odds API with a server-only key file (`PENUMBRA_ODDS_KEY_FILE`, chmod 600), caches 10 minutes, refreshes at most once a minute, skips a sport the feed fails on, and returns two- and three-way arbs across New Jersey's books and the US exchanges, worked out after each exchange's taker fee. The Bets tab gets a Log / Arbs switch: each arb shows its margin, legs, a stake split for a total rounded to cents, $1 or $5, and **Log as placed** adds each leg as a pending bet. Nothing places bets | Lint, typecheck, finance web tests (29), server fmt, clippy and tests, and conformance (337) pass. Checked headless with a mocked server: the view lists arbs with splits and logging adds both legs. Checked against the live feed from the Mac (key in `~/.penumbra/odds/`): 160 games, 39 arbs before fees, 6 after; the key never reaches the log or the response. Not verified: Novig, ProphetX and Polymarket US fee schedules (assumed equal to Kalshi's). |
| `feat/voice` | Speech in and out for the assistant | Benchmarks only: fully local misses latency on an 8 GB M1, so the model stays on a GPU host. |
| `feat/claude-loop` | `claude -p` for planning and review, free models for bulk work | Parked. Far behind main. |
| `feat/task-projects` | Task projects and completion times | Pre-rewrite history; needs porting to Rust. |

## On main, not released

Since v0.2.4: `chore/lean` (removes the Node server and the Model Lab),
then, merged 2026-12-13, `feat/finance-sync`, `feat/finance-holdings`,
`feat/fleet-contract`, `feat/umbra-agent` and `feat/umbra-map`; on
2026-12-15, `feat/umbra-fit` (the map keeps the fleet in view and says when
the server is unreachable) and `feat/umbra-tls` (HTTPS with a pinned key for
agents, on 3443 in compose). On the merged result, lint, typecheck, tests (458 web, 144
shared), fmt, clippy and `cargo test` for all three crates, and conformance
(334) pass.

- Finances: Spending, Stocks and Bets keep their data in synced tables.
- Umbra: the agent (`apps/umbra`) enrolls and reports to `/umbra/*` on the
  server, and the Devices module, now titled Umbra, opens on a network map of
  the fleet. The Mac has reported to the review server since 2026-12-13.

Not verified: finance data syncing between two real devices; the map's
animation and interaction in the desktop app (static headless renders only);
the agent on Linux; the server Docker image with `crates/` (built on serverbox
for review, not by CI). Not built: Umbra TLS and pinning (agents need
`--allow-http` over ZeroTier) and service units, so the Mac's agent runs by
hand.

## Next

Finances, one slice per session ([docs/FINANCES.md](docs/FINANCES.md)):
every tab keeps its data. Candidates next: CSV import, fetched prices.

Then, in order:
1. Umbra: TLS is on `main`; install, service units, Add machine and Revoke
   are on `feat/umbra-install`. Left in slice 3: the signing key pinned at
   install, which the signed actions of slice 4 need
   ([docs/UMBRA.md](docs/UMBRA.md)).
2. Umbra reachability probes between agents, so the map draws measured
   links instead of only reports and sync.
3. Mutation testing, important: `cargo-mutants` on apps/server-rs with
   conformance as the test command, then Stryker on the TS packages. Rust
   has ~20 unit tests, so server behavior rests almost entirely on
   conformance; surviving mutants show where it doesn't really check.

## Known gaps

- No end-to-end smoke test; "runs in the app" is checked by hand.
- No Content Security Policy; no Coinbase IP allowlist.
- Failover: clients switch servers when theirs stops answering, but servers
  don't replicate to each other yet.
- The README screenshot still shows the removed Model Lab.
- The server still supports Unsloth Studio (and a Colab Studio) as chat
  endpoints, set by env or stored settings; no client UI configures them now.
