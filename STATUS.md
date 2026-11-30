# STATUS.md

Current state of the work. Update the relevant entry before you finish a task:
what landed, what's left, and what you could not verify. Delete entries once
merged and cleaned up.

Last updated: 2026-11-29

## In review

`feat/coinbase` (merged into main on 2026-11-30, not pushed): the
Crypto tab reads your Coinbase account through a new gated server route,
`GET /finances/coinbase`, with a view-only key named by
`PENUMBRA_COINBASE_KEY_FILE` ([docs/FINANCES.md](docs/FINANCES.md) →
Coinbase). The Crypto tab shows only Coinbase data: no sample coins, no hand
entry, and no numbers at all until a snapshot loads; errors name the server
address tried. Transfers move quantity with unknown cost instead of being
trades. Checked end to end against the real account: a local Rust server with
the key, the web app in headless Chromium, the Crypto tab showing BTC and ETH
open and 8 closed coins, read-only Coinbase rows, Refresh, and the cached copy
shown when the server is stopped. Server tests cover signing, mapping, the
view-only refusal and the cache against a fake Coinbase.

Security pass (docs/FINANCES.md → Security): the server refuses a key file
others can read, the browser cache is tied to its server and wiped when a
token is refused, and the rules for any future trading key are written down
(also in AGENTS.md). Open: no Content Security Policy; no Coinbase IP allowlist
yet; ZeroTier binding across a reboot unverified.

Serverbox, 2026-11-30: production now listens on ZeroTier only and has the
key mounted (backup `manual-20261130-200514-before-zerotier-bind.tar`,
previous config in `deploy/*.bak-20261130`). It still runs release v0.2.2,
which has no Coinbase route, so the Crypto tab says Coinbase is not set up
until a release with this branch ships. Fees in Coinbase buys are unverified.

`fix/sync-integrity` (in `../Penumbra-worktrees/sync-integrity`, not merged):

- Task writes and their outbox entries are atomic.
- Edits and deletes always outrank the version they were made from, on clients
  and in the server's agent task store, so a slow clock can't leave devices
  disagreeing.

Checked in headless Chromium with two devices, one clock an hour behind: the
slow device's edit reaches the other device and the server. The same run on
`main` leaves the devices disagreeing.

Not verified: the transaction path in the desktop app (no Rust changed; it uses
the same `BEGIN`/`COMMIT` route as migrations).

## In progress

`feat/rust-server` (in `../Penumbra-worktrees/rust-server`, based on
`fix/sync-integrity`): Rust replacement for the server, without the Model Lab.

- Phase 0: `packages/conformance` tests `/health`, `/sync/tasks`, `/auth/*`,
  CORS, proxy trust, and database handoff through HTTP against any server
  command. `contracts/server.json` holds generated tool specs, prompts, and
  limits, and `pnpm test` fails if it drifts.
- Phase 1: `apps/server-rs` serves `/health`, `/sync/tasks`, and `/auth/*`.
  It passes all 176 conformance tests and the reference fixtures; Node still
  passes too. 20 deliberate breaks were each caught by a test. Benchmark
  (median of 3, M1): idle memory 201 MB to 4 MB, startup 520 ms to 33 ms,
  full pull 16.5 ms to 13.2 ms (docs/RUST_SERVER.md).
- Checked in headless Chromium against the Rust server: a task is created,
  survives a reload, reaches a second device, and an edit syncs back.
- Node fixes on this branch: the local Studio key no longer reaches a key-less
  Colab target or survives being cleared, and `PENUMBRA_LAB=off` runs Node
  without the Model Lab.
- Phase 2: `/agent/*` in Rust (status, prompt, usage, chat over SSE, client
  file tools, task and weather tools), without the Model Lab. 226 conformance
  tests pass on both servers (agent tests run Node with `PENUMBRA_LAB=off`),
  `contracts/agent-fixtures.json` matches byte for byte, and 20 deliberate
  breaks were each caught. Chat turns: 7 MB idle against Node's 198 MB.
- Checked in headless Chromium: a Server-tier chat against the Rust server and
  a scripted model creates a task that appears in Tasks.
- Phase 3: `/compute/*` in Rust around llama.cpp's router (endpoints,
  router model load and unload, a llama-server supervisor, remote endpoints,
  the chat endpoint and model), and a models panel in the web app that falls
  back to the Studio panel on Node. 17 compute tests against a fake router
  recorded from b12627; 4 deliberate breaks were each caught, and one real
  bug was found (a crashed router left its model process running).
  Node `StudioClient` no longer sends the local key to another target.
- Checked from the Mac in headless Chromium against serverbox (Rust server
  plus the Vulkan router, RTX 2060): load a model from the panel, assign it,
  and chat answers naming it; switching models evicts the other; unload works;
  tasks from before the redeploy are intact. Eval: 32/33 on both Qwen3 4B and
  1.7B.
- Cutover, 2026-11-28: serverbox production (:3000) runs the Rust server and
  a Vulkan llama.cpp router (`penumbra-prod`, `/srv/penumbra/prod`) over the
  Node server's volume. Rehearsed first on copies: Node and Rust served the
  same 15 rows, cursor, server id, devices, and prompt, and Node reopened a
  Rust-written file and kept its revs. Downtime about 1 s; backup tar in
  `/srv/penumbra/backups`; Node containers stopped, not removed. The model
  loads and answers naming itself; a restart keeps the data.
- Access: every route but `/health` needs a device token, the secret, or
  loopback; devices record their last address, user agent, and origin;
  `penumbra-server enroll` issues the first token; the web app sends its
  token on sync and has a Devices module (status, details, add, revoke).
  Deployed; the Mac and the MSI are enrolled.
- Releases (docs/RELEASES.md): a `v*` tag publishes the server image and
  signed desktop builds. serverbox's watcher deployed v0.2.1 by itself with a
  backup; the Mac app updated itself 0.2.0 to 0.2.1. The Linux AppImage
  installs its own menu entry and icon from v0.2.2. Not verified: the MSI
  taking an update, and the launch-time check (both from v0.2.2).
- Failover phase 1: clients switch to the next server in an ordered list when
  theirs stops answering, and return when it is back. Phases 2-4 (server
  replication, the MSI as a full server, chat fallback) are not built.
- Not in production: the Model Lab (to be rebuilt) and task projects.

- Supervised mode with the real `llama-server` (b12627, Vulkan, RTX 2060) on
  serverbox: the router starts in its own process group; a 1.7B load takes
  1.4 s; a chat turn creates a task through a tool call in 7.5 s; `kill -9` on
  the router takes its model process with it and a new router is ready, with
  no zombies; stop and start work; `docker stop` with the 4B loaded takes
  0.3 s, exits 0, and leaves no llama-server running.

Not verified: the `server-rs` CI workflow (never pushed); the desktop app
against the Rust server; the supervised mode on macOS with a real binary.

## main

Merged on 2026-11-29, not pushed:

- Finances module on in-memory sample data, not saved or synced yet: a
  Spending tab (month view, in/out/net, transactions by day, spend per
  category, add and edit in place), Stocks and Crypto tabs (trades,
  average-cost positions, hand-entered prices, realized and unrealized gain),
  and a Bets tab (record, profit, ROI, win rate, open stake).
- The Assistant is a regular module with a dock card and a desk window; the
  fixed chat column is gone. Not verified in the desktop app, including the
  macOS title bar's drag strip.
- The file sidebar hides outside the desktop app.

Checked in headless Chromium: every Finances tab (add, edit, delete, price
update) at full and half width, the dock card, and the Assistant's first run,
minimize and restore.

Merged and pushed on 2026-11-12:

- Paint: rotate the canvas or selection 90°.
- Agent file tools: the assistant can list, read, search, write, move, and
  delete within folders shared in the sidebar, each change approved in chat.
- Server in Docker beside a GPU llama-server (`deploy/compose.yaml`); the
  built server runs under plain `node`; the model's identity line names the
  real serving backend (from `/v1/models` `owned_by`) instead of a fixed label.
- Docs rewritten and trimmed; code comments trimmed; this file and AGENTS.md.

Checked in a headless browser against a fresh build and server: the workspace
loads and syncs, a new task shows, reaches the server, and survives a reload,
and Paint rotate swaps the canvas 800x600 to 600x800 and back.

Not verified by hand:

- Agent file tools in the desktop app (desktop-only; unit tests and
  `cargo check` pass).
- `docker compose up` (Docker wasn't available; the built server was booted
  and answered `/sync/tasks`).

## Parked

| Branch | What | State |
|---|---|---|
| `feat/claude-loop` | Run the official `claude -p` for planning and review; free models for bulk work | Committed as WIP. Typecheck, tests, `cargo check` pass. Never run against a real `claude` binary or in the app. Based on the pre-merge file tools commit. |

The Model Lab is in main and works, but is parked: no new features.

## Next

Finances is picked: the plan is [docs/FINANCES.md](docs/FINANCES.md). One
slice per session, starting with slice 1 (sync more than one table).

## Known gaps

- No end-to-end smoke test; "runs in the app" is checked by hand.
- Files changed by the merged branches still have long-form comments; trim
  them when next touched.
