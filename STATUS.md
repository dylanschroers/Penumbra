# STATUS.md

What's true now. Update the relevant entry before you finish a task: what
landed, what's left, and what you could not verify. Delete entries once merged
and cleaned up.

Last updated: 2026-12-10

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
| `chore/lean` | Removes the Node server and the Model Lab, dead code they left, and docs that described them | Ready for review. Lint, typecheck, tests, conformance (248, none skipped) and `cargo check` pass. |
| `feat/finance-sync` | Sync handles any number of tables (`/sync/<table>`, tasks unchanged on the wire), and the Spending tab is a synced `transactions` table (FINANCES.md slices 1 and 2) | Ready for review, not merged. Lint, typecheck, tests, clippy, `cargo test` and conformance (280, none skipped) pass. Checked headless in the web app: add, edit and delete survive reload. Not verified: a transaction syncing between two real devices (covered by conformance and unit tests only), and the Tauri desktop app. |
| `feat/finance-holdings` | On top of `feat/finance-sync`: the Stocks and Bets tabs store synced `trades`, `prices` and `bets` tables instead of sample data, and their forms check the shared schemas | Ready for review, not merged; merge after `feat/finance-sync`. Lint, typecheck, tests (421 web), clippy, `cargo test` and conformance (326) pass. A component test drives the real module against a real database: a trade, its price and a bet are stored and survive a remount. Not verified: in a browser (the headless dev server was blocked this session) and between two devices. |
| `feat/fleet-contract` | Devices fleet view: the read contract (`packages/shared/src/fleet`), a sample fleet, and Overview, Network, Events and Clients tabs with a dock summary | Done on sample data; Clients is the real token list. Not merged. |
| `feat/rust-server` | The MSI runs the server natively with systemd and self-updates; releases publish only after every platform builds | 3 commits ahead of main, pushed, not merged. The MSI already runs it. |
| `feat/trading` | Coinbase candle seeding, backtester, and a Paper tab in Finances; no keys, no orders | 5 commits, not pushed. Test stack on serverbox (:3300, :3301). The default EMA strategy loses to fees in backtest. |
| `feat/umbra-map` | On top of `feat/umbra-agent`: the Devices module becomes Umbra and opens on a network map, every host on one plane around the server, a line per kind of traffic with moving packets, pan, zoom, drag, a details panel and legend filters | Ready for review, not merged. Lint, typecheck, tests (434 web) pass. Checked visually as a static headless render of the sample fleet; not yet seen animated in the app. |
| `feat/umbra-agent` | Umbra slices 1 and most of 2: `apps/umbra` agent (`snapshot`, `enroll`, `run`), `crates/umbra-proto`, and server routes `/umbra/codes`, `/umbra/enroll`, `/umbra/ingest`, `/umbra/fleet`, `/umbra/agents/{id}` on a separate `umbra.db`. Includes `feat/fleet-contract` (merged in) and carries docs/UMBRA.md forward from `docs/umbra` | Ready for review, not merged. fmt, clippy and tests pass for all three crates; lint, typecheck, tests (425 web) and conformance (256) pass. Conformance runs the release agent binary against the release server: enrol, report, fleet parsed with the shared schema, revoke. The Devices module reads `/umbra/fleet`, falling back to its labelled sample on a server without Umbra. Not built: TLS and pinning (agents need `--allow-http` over ZeroTier), service units. Not verified on Linux or on a real second machine. The server Dockerfile now copies `crates/`; no Docker here to build it. |
| `feat/voice` | Speech in and out for the assistant | Benchmarks only: fully local misses latency on an 8 GB M1, so the model stays on a GPU host. |
| `feat/claude-loop` | `claude -p` for planning and review, free models for bulk work | Parked. Far behind main. |
| `feat/task-projects` | Task projects and completion times | Pre-rewrite history; needs porting to Rust. |

## Next

Finances, one slice per session ([docs/FINANCES.md](docs/FINANCES.md)):
Spending syncs on `feat/finance-sync`; stocks, prices and bets on
`feat/finance-holdings`. Every finance tab now keeps its data.

Then, in order:
1. Devices module visualization: done on `feat/fleet-contract`; on
   `feat/umbra-agent` it reads `GET /umbra/fleet`, which conformance parses
   with the fleet schemas. Metric history charts wait for real data.
2. Umbra: on-device and network monitoring that feeds the Devices module.
   Slices 1 and most of 2 are on `feat/umbra-agent`; left in slice 2:
   service units, TLS.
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
