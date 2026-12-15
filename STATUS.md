# STATUS.md

What's true now. Update the relevant entry before you finish a task: what
landed, what's left, and what you could not verify. Delete entries once merged
and cleaned up.

Last updated: 2026-12-13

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
| `feat/umbra-fit` | The Umbra map keeps the fleet in view (refits on resize and when machines join or leave, glides back when every machine is off screen, counts dragged machines in its fit), and says when the server is unreachable instead of showing an empty live fleet | Ready for review, not merged. Lint, typecheck, tests (463 web) pass; checked in headless Chromium against the dev build: the fleet came back after being panned out of sight, refit after a resize, and an unreachable server shows the "unreachable" badge and notice. Not seen in the desktop app. |
| `feat/umbra-tls` | Umbra slice 2, TLS: with `PENUMBRA_TLS_PORT` the server also serves HTTPS on a self-signed certificate made on first start (`tls/` beside the database, key refused if others can read it); `POST /umbra/codes` returns the key pin; `umbra enroll --pin` trusts only that key. Compose publishes 3443 | Ready for review, not merged. fmt, clippy and tests for all three crates, lint, typecheck and conformance (337) pass; conformance checks the served key against the pin from Node, a wrong pin failing before the code is spent, a pin refused over HTTP, and the release agent enrolling and reporting over HTTPS. Not verified: the Docker image (no Docker here) and an agent on another machine over HTTPS. Merging changes production on its next deploy: port 3443 opens and a certificate is made in the data volume. |
| `docs/umbra` | The first Umbra plan | Superseded: docs/UMBRA.md on `main` carries it forward. Delete when convenient. |
| `feat/rust-server` | The MSI runs the server natively with systemd and self-updates; releases publish only after every platform builds | 3 commits ahead of main, pushed, not merged. The MSI already runs it. |
| `feat/trading` | Coinbase candle seeding, backtester, and a Paper tab in Finances; no keys, no orders | 5 commits, not pushed. Test stack on serverbox (:3300, :3301). The default EMA strategy loses to fees in backtest. |
| `feat/voice` | Speech in and out for the assistant | Benchmarks only: fully local misses latency on an 8 GB M1, so the model stays on a GPU host. |
| `feat/claude-loop` | `claude -p` for planning and review, free models for bulk work | Parked. Far behind main. |
| `feat/task-projects` | Task projects and completion times | Pre-rewrite history; needs porting to Rust. |

## On main, not released

Since v0.2.4: `chore/lean` (removes the Node server and the Model Lab),
then, merged 2026-12-13, `feat/finance-sync`, `feat/finance-holdings`,
`feat/fleet-contract`, `feat/umbra-agent` and `feat/umbra-map`. On the merged result, lint, typecheck, tests (458 web, 144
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
1. Umbra: TLS is on `feat/umbra-tls`; next, service units (systemd,
   launchd), the install script, and enrolling a machine from the module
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
