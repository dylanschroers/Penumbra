# Penumbra: Rust server

`apps/server-rs` is a Rust replacement for the Node server in `apps/server`.
It serves task sync, device auth, and the assistant's server tier, without the
Model Lab. The Node server remains the reference and the production server
until the compute routes are ported. `packages/conformance` is the contract
both must pass; its agent tests run Node with `PENUMBRA_LAB=off`.

## Routes

| Route | Behaviour |
|---|---|
| `GET`/`HEAD /health` | `{"status":"ok"}` |
| `GET /sync/tasks` | Pull rows after `since` |
| `POST /sync/tasks` | Push rows, last-write-wins, assign revs |
| `GET /auth/context` | Ungated: `{loopback, requiresToken}` |
| `GET`/`POST /auth/devices` | Gated: list, issue |
| `DELETE /auth/devices/{id}` | Gated: revoke |
| `GET /agent/status` | Gated: chat readiness and the target answering |
| `GET /agent/usage` | Gated: gateway limits and today's totals |
| `GET`/`PUT`/`DELETE /agent/prompt` | Gated: persona and token cap |
| `POST /agent/chat` | Gated: one turn as server-sent events |
| `POST /agent/tool-result` | Gated: a client's answer to a forwarded file call |

Not served: `/compute/*` and `/lab/*`. The web app's compute panel shows an
error against this binary until Phase 3.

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
and an optional `.env` in the working directory that never overrides the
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
src/sync/agent_tasks.rs  the agent's task writes, through the sync push
tests/fixtures.rs     checks against contracts/fixtures.json
tests/agent_fixtures.rs  checks against contracts/agent-fixtures.json
tests/router.rs       clock-dependent and ordering behaviour
```

## How it matches Node

- `packages/conformance` (226 tests) runs over HTTP against either server,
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

## Planned

- An eval baseline for the Lab-free server tier: `pnpm tool-eval` (Tier 0
  tools, which are exactly what this server advertises) against the Tier 1
  model. It needs a model host; none was available when Phase 2 landed.
- Phase 3: compute target routes (`/compute/*`).
- Cutover: Docker image, deployment docs, and a migration check against a copy
  of a real database. Repeat the benchmark on the target hardware.
