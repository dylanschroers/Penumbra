# Penumbra: Rust server

`apps/server-rs` is a Rust replacement for the Node server in `apps/server`.
It serves task sync, device auth, the assistant's server tier, and a llama.cpp
compute API, without the Model Lab. The Node server remains the reference and
the production server until cutover. `packages/conformance` is the contract
both must pass; its agent tests run Node with `PENUMBRA_LAB=off`, and its
compute tests run only against a server that has `/compute/runtime`.

## Routes

| Route | Behaviour |
|---|---|
| `GET`/`HEAD /health` | `{"status":"ok"}` |
| `GET /sync/tasks` | Gated: pull rows after `since` |
| `POST /sync/tasks` | Gated: push rows, last-write-wins, assign revs |
| `GET /auth/context` | Gated: `{loopback, requiresToken, deviceId}` |
| `GET`/`POST /auth/devices` | Gated: list (with each device's last address, user agent, origin, and `current`), issue |
| `DELETE /auth/devices/{id}` | Gated: revoke |
| `DELETE /auth/devices/{id}/record` | Gated: delete a revoked device's record; 409 while it is active |
| `GET /agent/status` | Gated: chat readiness and the target answering |
| `GET /agent/usage` | Gated: gateway limits and today's totals |
| `GET`/`PUT`/`DELETE /agent/prompt` | Gated: persona and token cap |
| `POST /agent/chat` | Gated: one turn as server-sent events |
| `POST /agent/tool-result` | Gated: a client's answer to a forwarded file call |
| `GET /compute/runtime` | Gated: endpoints and reachability, supervisor state, chat assignment |
| `GET /compute/endpoints/{id}/models` | Gated: models with `unloaded`, `loading`, `loaded`, or `failed` |
| `POST /compute/endpoints/{id}/models/load`, `/unload` | Gated: managed router only; 202, the model list shows the outcome |
| `POST /compute/managed/start`, `/stop` | Gated: supervised llama-server only |
| `POST /compute/endpoints`, `POST`/`DELETE /compute/endpoints/{id}` | Gated: add, edit, remove a remote; keys are write-only |
| `POST /compute/chat` | Gated: `{endpoint, model}` chat uses; a null model means whatever is loaded |
| `GET /finances/coinbase` | Gated: Coinbase balances, trades and prices, cached 5 minutes; `?refresh=1` asks again. 404 `not_configured` without a key, 502 when Coinbase fails or the key can do more than view |

Not served: `/lab/*`, and Node's Studio `/compute/targets` routes. The web app
shows the llama.cpp models panel when `/compute/runtime` answers, and the
Studio panel otherwise.

## Access

Every route but `/health` passes one gate (`src/http/auth.rs`): an enrolled
device token, the `PENUMBRA_AGENT_TOKEN` secret if set, or, with no secret,
a loopback caller. Node leaves sync and `/auth/context` open; the Rust-only
rules are in `packages/conformance/src/access.test.ts`. A server in a
container never sees loopback from outside, so the first device is enrolled
on the server itself:

```bash
docker exec <server container> penumbra-server enroll "MacBook Air"
```

It prints the token once. Any enrolled device can then add or revoke others
from the web app's Devices module.

## Compute

Chat runs on one endpoint:

- `managed`: a llama.cpp router (`llama-server` started with `--models-dir`).
  `PENUMBRA_LLAMA_URL` (and `PENUMBRA_LLAMA_KEY`) points at one that runs
  beside the server, such as the compose service. `PENUMBRA_LLAMA_BIN` and
  `PENUMBRA_LLAMA_MODELS_DIR` make the server run it as a child on
  `127.0.0.1:PENUMBRA_LLAMA_PORT` (default 8181) with a per-process key,
  restart it after a crash (1 s doubling to 60 s, giving up after 5 crashes in
  10 minutes), and stop its whole process group on shutdown (SIGTERM, then
  SIGKILL after 5 s). `PENUMBRA_LLAMA_PRESET`, `PENUMBRA_LLAMA_ARGS`, and
  `PENUMBRA_LLAMA_AUTOSTART=false` are optional.
- Remotes: OpenAI-compatible URLs added from the web app, stored in
  `lab_settings` (`runtime.remotes`).
- `gateway`: `PENUMBRA_GATEWAY_*`.
- `local` and `colab`: the Studio targets, from the same settings and
  environment as before.

The assignment lives in `runtime.chat.endpoint` and `runtime.chat.model`; the
Studio keys are left as they were. With no assignment, chat tries the gateway,
then the managed router, and without llama settings falls back to the Studio
target exactly as in Phase 2. The engine sends the assigned model id, or the
router's loaded model, and reports `loading` while the assigned model loads.
An unloaded assigned model reads as ready: the router loads it on the first
request, inside a 10-minute timeout.

Router behaviour (build b12627, recorded on serverbox): load and unload answer
at once and the status moves to `loading`, then `loaded`; loading a running
model or unloading a stopped one answers 400, which the server treats as done;
a failed load reads `unloaded` with `failed: true`; `--models-max` evicts the
least recently used model; models added to the folder appear only after a
restart. `packages/conformance/src/fake-router.mjs` reproduces this.
The supervised mode was also run against the real b12627 binary on Linux:
crash recovery, stop and start, and shutdown behave as with the fake.

## Commands

```bash
cd apps/server-rs
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
```

From the repository root:

```bash
PENUMBRA_SERVER_CMD=apps/server-rs/target/release/penumbra-server pnpm conformance
node scripts/bench-server.mjs 3194 -- apps/server-rs/target/release/penumbra-server
```

Configuration is the Node server's: `PORT`, `DB_PATH`, `PENUMBRA_AGENT_TOKEN`,
`PENUMBRA_ALLOWED_ORIGINS`, `PENUMBRA_TRUST_PROXY`, `UNSLOTH_BASE_URL`,
`UNSLOTH_API_KEY`, `UNSLOTH_MODEL`, `PENUMBRA_GATEWAY_URL`/`_MODEL`/`_KEY`/`_LABEL`,
`PENUMBRA_COINBASE_KEY_FILE` (Coinbase's key JSON; the server will not start if
it is set and unusable),
plus the `PENUMBRA_LLAMA_*` settings under Compute, and an optional `.env` in the working directory that never overrides the
environment. Due dates without an offset are read in the system time zone, as
Node does.

## Layout

```
src/main.rs           runtime (at most 2 workers), config, exit codes
src/lib.rs            run(): database, listener, graceful shutdown
src/config.rs         environment parsing, Node's PORT rules
src/db.rs             one SQLite connection on its own thread; pragmas; schema
src/routes.rs         router, 404 fallback, route table for body handling
src/error.rs          every failure's status and body
src/js.rs             JS Number(), parseInt, trim, UTF-16 length, number output
src/clock.rs          zod datetime check, ISO timestamps, injectable clock
src/http/body.rs      Fastify's content-type parsers and body limits
src/http/cors.rs      @fastify/cors behaviour
src/http/client_ip.rs @fastify/proxy-addr, @fastify/forwarded, ipaddr.js
src/http/auth.rs      the gate
src/sync/             wire model and validation, store, since parsing
src/devices/          token store and routes
src/contracts.rs      tool specs, prompts, and limits from contracts/server.json
src/agent/mod.rs      routes, engine choice per turn, event stream, file calls
src/agent/engine.rs   the OpenAI-compatible tool loop and readiness probe
src/agent/tools.rs    task and weather tools; schema.rs has zod's messages
src/agent/dates.rs    new Date(dueAt) for ISO and V8's legacy forms
src/agent/            prompt, targets, settings, usage, weather, text cleanup
src/runtime/mod.rs    endpoints and the effective chat choice
src/runtime/backend.rs  reachability, model lists, router load and unload
src/runtime/supervisor.rs  runs and restarts llama-server
src/runtime/routes.rs `/compute/*`
src/runtime/store.rs  remotes and the chat assignment
src/finances/coinbase.rs  read-only Coinbase: signed requests, v2 history to trades
src/sync/agent_tasks.rs  the agent's task writes, through the sync push
tests/fixtures.rs     checks against contracts/fixtures.json
tests/agent_fixtures.rs  checks against contracts/agent-fixtures.json
tests/router.rs       clock-dependent and ordering behaviour
tests/coinbase.rs     the Coinbase route against a fake Coinbase that checks tokens
```

## How it matches Node

- `packages/conformance` (226 shared tests, plus 17 compute tests that only
  the Rust server runs) works over HTTP against either server,
  including handing one database file from Node to Rust and back. Agent tests
  run against a scripted OpenAI-compatible backend that records every request.
- `contracts/fixtures.json` holds answers generated from the libraries Node
  uses: zod datetimes, JS `trim` and `Number()`, `fast-querystring`,
  `@fastify/proxy-addr`, and `secure-json-parse`. `pnpm test` fails if it goes
  stale, and `cargo test` checks the Rust ports against it.
- `contracts/agent-fixtures.json` records Node's own tool bindings, answer
  cleanup, weather tool, and catalog helpers on fixed inputs, with due dates
  read in a pinned time zone. Everything the model reads back is checked
  byte for byte.
- The database file, schema, and pragmas (`WAL`, `synchronous=FULL`,
  `foreign_keys=ON`, `busy_timeout=5000`, `cache_size=-16000`) are the Node
  server's, so either server can open the other's file.

Known differences, not tested and not visible to the web app:

- A JSON body containing a lone UTF-16 surrogate, invalid UTF-8, or a number
  too large for a double returns 400. Node accepts the first and last.
- Validation error bodies keep `{"error": ...}` but not zod's internal shape.
- Log lines are `tracing` text rather than Fastify's JSON.
- A due date in a form outside the recorded set (ISO, `March 1, 2026`,
  `1 March 2026`, `2026/03/01`, `03/01/2026`, RFC 1123, `YYYY-MM-DD HH:MM`) is
  dropped; V8 may parse it. So is a local date beyond year 9999.
- A model backend that answers with malformed JSON produces a different error
  message, and a listing with non-string model ids reads as having none.

## Measured

Median of 3 back-to-back runs per server on an M1 with 8 GB, 2026-11-20,
`scripts/bench-server.mjs` with 5,000 tasks:

| Metric | Node | Rust |
|---|---:|---:|
| Startup | 520 ms | 33 ms |
| Idle memory | 201 MB | 4 MB |
| Memory after load | 297 MB | 62 MB |
| No-change pull p50 / p99 | 0.22 / 1.02 ms | 0.17 / 0.77 ms |
| Push one task p50 / p99 | 0.30 / 0.81 ms | 0.25 / 0.78 ms |
| Full pull p50 / p99 | 16.5 / 19.2 ms | 13.2 / 14.5 ms |
| Mixed requests per second | 687 | 772 |

Request timings include the Node-based load generator on the same machine,
which narrows the measured gap.

Chat turns against a scripted backend that answers instantly, median of 3
runs, 2026-11-21 (each turn is two model calls and a task write):

| Metric | Node | Rust |
|---|---:|---:|
| Idle memory | 198 MB | 7 MB |
| Memory after 220 turns | 250 MB | 11 MB |
| Server time per turn | 2.3 ms | 1.3 ms |

The release binary is 6.2 MB. Adding the outbound HTTPS client raised idle
memory from 4 MB; the sync benchmark above predates it.

Tool-calling eval (`pnpm tool-eval`, 33 cases) on serverbox's RTX 2060 with
the Vulkan build b12627, 2026-11-27: Qwen3-4B-Instruct-2507 Q4_K_M 32/33,
Qwen3-1.7B Q4_K_M 32/33 with thinking on and 31/33 with `--reasoning off`.

## Deploy

`deploy/compose.rust.yaml` runs the server and a Vulkan llama.cpp router
(`server-vulkan-b12627`) over `LLAMA_MODELS_DIR`. It needs `LLAMA_KEY`, the
router key the two share. `PENUMBRA_DATA_VOLUME` and `PENUMBRA_USER` let it
take over an existing server's volume and file owner.

On serverbox, production is the `penumbra-prod` project in
`/srv/penumbra/prod` on port 3000, bound to the ZeroTier address only
(`PENUMBRA_BIND=10.144.68.30`), so it is never served in plain HTTP on the
LAN, over the Node server's old volume (`penumbra_penumbra-data`, uid 1000).
Since v0.2.0 it runs the released image named in `deploy/release.env`, and the
`penumbra-prod-updater` project (`compose.updater.yaml`, settings in
`updater.env`) deploys each new release; see docs/RELEASES.md. To pin a
version by hand, stop the updater, set `PENUMBRA_SERVER_IMAGE` in
`release.env`, and run
`docker compose -f compose.rust.yaml --env-file .env --env-file release.env up -d --no-deps server`.
The Coinbase key is `deploy/secrets/coinbase.json` there (uid 1000, mode 600,
mounted read-only); `.env` points `PENUMBRA_COINBASE_KEY_FILE` at it. The
stopped Node containers (`penumbra-server-1`, `penumbra-llama-1`) and the
pre-cutover backup `/srv/penumbra/backups/penumbra_penumbra-data-20261128-161735.tar`
are still there.

## Planned

- The Model Lab, rebuilt for the Rust server.
- Task projects and completion times (`feat/task-projects`, on the pre-rewrite
  history), ported to Rust and re-applied onto `main`.
- Repeat the benchmark on the target hardware.
