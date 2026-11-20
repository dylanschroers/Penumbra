# Penumbra: Rust server

`apps/server-rs` is a Rust replacement for the Node server in `apps/server`.
It serves task sync and device auth (Phase 1). The Node server remains the
reference and the production server until the agent and compute routes are
ported. `packages/conformance` is the contract both must pass.

## Routes

| Route | Behaviour |
|---|---|
| `GET`/`HEAD /health` | `{"status":"ok"}` |
| `GET /sync/tasks` | Pull rows after `since` |
| `POST /sync/tasks` | Push rows, last-write-wins, assign revs |
| `GET /auth/context` | Ungated: `{loopback, requiresToken}` |
| `GET`/`POST /auth/devices` | Gated: list, issue |
| `DELETE /auth/devices/{id}` | Gated: revoke |

Not served: `/agent/*`, `/compute/*`, `/lab/*`. The web app's assistant
cannot use the server tier against this binary yet.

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
`PENUMBRA_ALLOWED_ORIGINS`, `PENUMBRA_TRUST_PROXY`, and an optional `.env` in
the working directory that never overrides the environment.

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
tests/fixtures.rs     checks against contracts/fixtures.json
tests/router.rs       clock-dependent and ordering behaviour
```

## How it matches Node

- `packages/conformance` (176 tests) runs over HTTP against either server,
  including handing one database file from Node to Rust and back.
- `contracts/fixtures.json` holds answers generated from the libraries Node
  uses: zod datetimes, JS `trim` and `Number()`, `fast-querystring`,
  `@fastify/proxy-addr`, and `secure-json-parse`. `pnpm test` fails if it goes
  stale, and `cargo test` checks the Rust ports against it.
- The database file, schema, and pragmas (`WAL`, `synchronous=FULL`,
  `foreign_keys=ON`, `busy_timeout=5000`, `cache_size=-16000`) are the Node
  server's, so either server can open the other's file.

Known differences, not tested and not visible to the web app:

- A JSON body containing a lone UTF-16 surrogate, invalid UTF-8, or a number
  too large for a double returns 400. Node accepts the first and last.
- Validation error bodies keep `{"error": ...}` but not zod's internal shape.
- Log lines are `tracing` text rather than Fastify's JSON.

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

The release binary is 3.2 MB. Request timings include the Node-based load
generator on the same machine, which narrows the measured gap.

## Planned

- Phase 2: agent routes (`/agent/*`), prompts, engines, and server tools, with
  conformance tests against a scripted OpenAI-compatible upstream first. The
  Model Lab and its tools stay out, which needs a new eval baseline.
- Phase 3: compute target routes (`/compute/*`).
- Cutover: Docker image, deployment docs, and a migration check against a copy
  of a real database. Repeat the benchmark on the target hardware.
