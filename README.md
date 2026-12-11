# Penumbra

A local-first platform for managing projects and personal tasks. Every device
holds a full database, works with no network, and syncs when it reconnects. A
built-in assistant works across the modules, on a small model bundled with the
desktop app or a larger one through your own server.

![The Penumbra workspace: modules open as floating windows over a dock](docs/images/workspace.png)

## Modules

| Module | What it does | Needs |
|---|---|---|
| **Tasks** | Priorities, due dates, done state. Synced across devices. | Nothing |
| **Assistant** | Tool-calling chat over your data, on the embedded model or your server. On desktop it can also work in folders you share from the sidebar, with each change approved. | Nothing (embedded), a server for Tier 1 |
| **Weather** | Current conditions and a three-day forecast, also an agent tool. | Network |
| **Finances** | Spending, stocks and bets (in memory for now, not saved), and crypto read from Coinbase through the server. | A server with a view-only key, for crypto |
| **Devices** | The devices enrolled with your server: last seen, details, add, revoke. | A server |
| **Paint** | MS Paint style drawing with undo, PNG save, copy/paste, and a screen color picker. | Nothing (screen sampling needs the desktop app or a Chromium browser) |

Modules open as windows on the desk: drag, snap, dock, or collapse the desk down
to just the assistant. `Ctrl`/`Cmd` `+`/`-`/`0` scales the UI.

## How it works

```
   Web (browser)                    Desktop (Tauri)
   sqlite-wasm on OPFS,             native SQLite in Rust, plus a
   in a worker                      bundled llama-server sidecar
          │                                  │
          └────────────────┬─────────────────┘
                           │   REST delta sync, last-write-wins
                           ▼
                  Penumbra server  (Rust, SQLite)
                  sync · agent turns · device tokens · Coinbase
                           │
                           ▼
          chat: llama.cpp router, a remote, or a model gateway
```

Each client reads and writes its own SQLite database; the server only
reconciles. See [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Running it

Node 20+ and pnpm 9+ (`corepack enable` picks up the pinned version). The desktop
app also needs a stable Rust toolchain and the platform webview.

```bash
pnpm install
```

Web on `:5173` and the Rust server on `:3000`:

```bash
pnpm dev
```

Either half alone:

```bash
pnpm --filter @penumbra/web dev
cargo run --manifest-path apps/server-rs/Cargo.toml
```

Desktop app with hot reload:

```bash
pnpm desktop
```

The embedded assistant needs its weights (Qwen3-1.7B Q4_K_M, about 1.3 GB) and
`llama-server` fetched once, or it reports the model offline
([SIDECAR.md](apps/desktop/SIDECAR.md)):

```bash
pnpm fetch-assets
```

`pnpm desktop:build` makes a native package. `bundle.targets` in
`apps/desktop/src-tauri/tauri.conf.json` is pinned to `["deb"]`; widen it for
other platforms.

To run the server in Docker beside a GPU llama.cpp router, see
`deploy/compose.rust.yaml`.

To use a server on another machine, enter its address in the status pill top
right. To change the build-time default, set `VITE_SERVER_URL` in
`apps/web/.env` (see `.env.example`).

### Configuration

Server settings are environment variables, listed in
[SERVER.md](docs/SERVER.md#configuration). None are required locally. Every
route but `/health` needs a device token, the shared secret, or a loopback
caller ([SERVER.md](docs/SERVER.md#access)).

## Docs

- [ARCHITECTURE.md](docs/ARCHITECTURE.md): layout, data planes, security.
- [SYNC.md](docs/SYNC.md): delta sync and its traps.
- [SERVER.md](docs/SERVER.md): routes, access, compute, configuration.
- [AGENT_DESIGN.md](docs/AGENT_DESIGN.md): model tiers, the engine seam, small-model limits.
- [EVAL.md](docs/EVAL.md): the tool-calling eval.
- [FINANCES.md](docs/FINANCES.md): the Finances module and its rules for keys.
- [UMBRA.md](docs/UMBRA.md): the device and network monitor, its agent and plan.
- [RELEASES.md](docs/RELEASES.md): tagging a release and how everything updates.

## License

Apache 2.0. See [LICENSE](LICENSE).
