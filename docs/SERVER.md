# Penumbra: Server

`apps/server-rs` serves task sync, device auth, the assistant's server tier, a
llama.cpp compute API, and read-only Coinbase data. `packages/conformance` is
its black-box contract over HTTP.

## Routes

| Route | Behaviour |
|---|---|
| `GET`/`HEAD /health` | `{"status":"ok"}` |
| `GET /sync/tasks` | Pull rows after `since` |
| `POST /sync/tasks` | Push rows, last-write-wins, assign revs |
| `GET /auth/context` | `{loopback, requiresToken, deviceId}` |
| `GET`/`POST /auth/devices` | List (with each device's last address, user agent, origin, and `current`), issue |
| `DELETE /auth/devices/{id}` | Revoke |
| `DELETE /auth/devices/{id}/record` | Delete a revoked device's record; 409 while it is active |
| `GET /agent/status` | Chat readiness and the target answering |
| `GET /agent/usage` | Gateway limits and today's totals |
| `GET`/`PUT`/`DELETE /agent/prompt` | Persona and token cap |
| `POST /agent/chat` | One turn as server-sent events |
| `POST /agent/tool-result` | A client's answer to a forwarded file call |
| `GET /compute/runtime` | Endpoints and reachability, supervisor state, chat assignment |
| `GET /compute/endpoints/{id}/models` | Models with `unloaded`, `loading`, `loaded`, or `failed` |
| `POST /compute/endpoints/{id}/models/load`, `/unload` | Managed router only; 202, the model list shows the outcome |
| `POST /compute/managed/start`, `/stop` | Supervised llama-server only |
| `POST /compute/endpoints`, `POST`/`DELETE /compute/endpoints/{id}` | Add, edit, remove a remote; keys are write-only |
| `POST /compute/chat` | `{endpoint, model}` chat uses; a null model means whatever is loaded |
| `GET /finances/coinbase` | Coinbase balances, trades and prices, cached 5 minutes; `?refresh=1` asks again. 404 `not_configured` without a key, 502 when Coinbase fails or the key can do more than view |
| `GET /finances/odds` | Arbitrage, and every book's price per line, across the odds feed's books, cached 10 minutes; `?refresh=1` asks again, at most once a minute. A sport the feed fails on is skipped and named. 404 `not_configured` without a key, 502 when every sport fails or the key is refused ([FINANCES.md](FINANCES.md#arbitrage)) |

## Access

Every route but `/health` passes one gate (`src/http/auth.rs`): an enrolled
device token, the `PENUMBRA_AGENT_TOKEN` secret if set, or, with no secret, a
loopback caller. Behind a reverse proxy every request looks like loopback, so
set `PENUMBRA_TRUST_PROXY` there. A server in a container never sees loopback
from outside, so the first device is enrolled on the server itself:

```bash
docker exec <server container> penumbra-server enroll "MacBook Air"
```

It prints the token once. Any enrolled device can then add or revoke others
from the Devices module.

## Compute

Chat runs on one endpoint:

- `managed`: a llama.cpp router (`llama-server --models-dir`).
  `PENUMBRA_LLAMA_URL` (and `PENUMBRA_LLAMA_KEY`) points at one running beside
  the server. `PENUMBRA_LLAMA_BIN` and `PENUMBRA_LLAMA_MODELS_DIR` instead make
  the server run it as a child on `127.0.0.1:PENUMBRA_LLAMA_PORT` with a
  per-process key, restart it after a crash (1 s doubling to 60 s, giving up
  after 5 crashes in 10 minutes), and stop its process group on shutdown.
- Remotes: OpenAI-compatible URLs added from the web app.
- `gateway`: `PENUMBRA_GATEWAY_*`.
- `studio`: an Unsloth Studio at `UNSLOTH_BASE_URL`.

The assignment lives in `runtime.chat`. With none, chat tries the gateway, then
the managed router, then Studio. An unloaded assigned model reads as ready: the
router loads it on the first request, inside a 10-minute timeout.

Router behaviour (build b12627): load and unload answer at once and the status
moves to `loading`, then `loaded`; loading a running model or unloading a
stopped one answers 400, treated as done; a failed load reads `unloaded` with
`failed: true`; `--models-max` evicts the least recently used model; models
added to the folder appear only after a restart.
`packages/conformance/src/fake-router.mjs` reproduces this.

## Configuration

None is required to run locally. An optional `.env` in the working directory
never overrides the environment.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `server.db` | SQLite file |
| `PENUMBRA_AGENT_TOKEN` | none | Shared-secret bearer |
| `PENUMBRA_ALLOWED_ORIGINS` | app origins only | Extra browser origins |
| `PENUMBRA_TRUST_PROXY` | off | The reverse proxy in front, if any |
| `PENUMBRA_LLAMA_URL` / `_KEY` | none | A llama.cpp router beside the server |
| `PENUMBRA_LLAMA_BIN` / `_MODELS_DIR` / `_PORT` / `_PRESET` / `_ARGS` / `_AUTOSTART` | none / none / `8181` / none / none / `true` | A router the server runs itself |
| `PENUMBRA_GATEWAY_URL` / `_MODEL` / `_KEY` / `_LABEL` | none / none / none / `Gateway` | An OpenAI-compatible gateway |
| `UNSLOTH_BASE_URL` / `_API_KEY` / `_MODEL` | `http://127.0.0.1:8888` / none / none | An Unsloth Studio chat target |
| `PENUMBRA_COINBASE_KEY_FILE` | none | A view-only Coinbase key; the server refuses to start if it is unusable or readable by others |
| `PENUMBRA_ODDS_KEY_FILE` | none | A file holding only The Odds API key; the server refuses to start if it is unusable or readable by others |
| `PENUMBRA_ODDS_SPORTS` / `_BOOKMAKERS` / `_MARKETS` | NFL, NCAAF, NBA, NCAAB, NHL / New Jersey's books and the US exchanges / `h2h` | Comma lists of the feed's keys ([FINANCES.md](FINANCES.md#arbitrage)) |
| `PENUMBRA_ODDS_FEES` | `kalshi:0.07,polymarket_us:0.07,prophetx:winnings:0.02` | Each venue's fee: `book:rate` per contract (`rate × p × (1 − p)`), or `book:winnings:rate` on net winnings |
| `PENUMBRA_UMBRA_DB` | `umbra.db` beside `DB_PATH` | Umbra's telemetry |
| `PENUMBRA_TLS_PORT` | off | Also serve every route over HTTPS on this port, for Umbra agents |
| `PENUMBRA_TLS_DIR` | `tls/` beside `DB_PATH` | `cert.pem` and `key.pem` for HTTPS. Made self-signed on first start if neither exists; the server refuses a key readable by others |

Due dates without an offset are read in the system time zone.

## Contracts

- `contracts/server.json`: tool specs, prompts and limits generated from
  `packages/shared` (`pnpm contracts`). `pnpm test` fails if it drifts.
- `contracts/fixtures.json` and `contracts/agent-fixtures.json`: recorded
  answers from the original Node server and the JS libraries it used. They are
  frozen; `cargo test` checks the Rust ports against them.

## Commands

```bash
cd apps/server-rs
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

From the repository root: `pnpm conformance` builds the release binary and runs
the suite against it (`PENUMBRA_SERVER_CMD` picks another command), and
`node scripts/bench-server.mjs` load-tests it.

## Layout

```
src/main.rs, lib.rs   config, database, listener, graceful shutdown
src/config.rs         environment parsing
src/db.rs             one SQLite connection on its own thread; pragmas; schema
src/routes.rs         router and 404 fallback
src/error.rs          every failure's status and body
src/js.rs, clock.rs   JS number and date semantics the wire format depends on
src/http/             body parsing, CORS, client address, the auth gate
src/sync/             wire model, store, the agent's task writes
src/devices/          token store and routes
src/contracts.rs      reads contracts/server.json
src/agent/            routes, engine and tool loop, tools, prompt, targets, usage
src/runtime/          endpoints, router load and unload, llama-server supervisor
src/finances/         read-only Coinbase
tests/                fixtures, router timing, Coinbase against a fake
```

## Deploy

`deploy/compose.rust.yaml` runs the server and a Vulkan llama.cpp router over
`LLAMA_MODELS_DIR`; `deploy/compose.updater.yaml` deploys each new release
([RELEASES.md](RELEASES.md)). Each compose file's header says how to run it.
Where a host runs it, that host's notes describe the deploy (serverbox:
`/srv/penumbra/README.md`).

## Planned

- Task projects and completion times (`feat/task-projects`, on the pre-rewrite
  history), ported to Rust.
