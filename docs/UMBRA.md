# Penumbra: Umbra

Umbra is a device and network monitor. A small agent runs on each machine and
pushes system, security, and network state to the Penumbra server; the
client's Devices module shows it beside the client devices it lists today.
The agent's collectors exist (slice 1); the rest is [Planned](#planned).

## The agent

`apps/umbra` is a standalone Rust crate (its own `Cargo.lock`, toolchain and
lints, as `apps/server-rs`). It only reads the machine: it starts no process
and writes nothing but its own state file.

```bash
cd apps/umbra
cargo run -- snapshot --pretty   # this machine as JSON
cargo test                       # shaping rules, plus a real read of this machine
```

`umbra snapshot` prints one JSON object (`crates/umbra-proto/src/snapshot.rs`,
`schema` 1):

- **`inventory`**, what rarely changes: hostname, OS (`family` is `linux`,
  `macos` or `windows`), arch, CPU model and cores, boot time, and addresses.
- **`reading`**, what changes every collection: `cpuPct` (over about 200 ms),
  `load1` (not on Windows), `mem`, `swap`, and `disks`, all in bytes with
  `used` never above `total`.
- **`collectedAt`**, the agent's clock, with milliseconds, in UTC.

Field names follow the Devices module's fleet contract (`host` and `reading`
in `packages/shared/src/fleet`), so the server can pass them through.

What it leaves out or how it labels things (`src/shape.rs`):

- **Disks.** Pseudo and mirror file systems (tmpfs, squashfs, overlay and
  the like), mounts under `/System/Volumes/`, `/snap/` and
  `/var/lib/docker/`, and empty ones. Volumes sharing one pool of space (APFS
  volumes in a container, btrfs subvolumes) report the same total and free
  space, so only the shortest mount of each pool is kept. `used` is total
  minus available, as `df` shows it.
- **Addresses.** Loopback, link-local and unspecified addresses are dropped.
  `zerotier` is by interface name (`zt*` on Linux, `feth*` on macOS), `lan` is
  a private IPv4 or unique-local IPv6 address, anything else is `other`.
  Temporary IPv6 addresses rotate, so they will change the inventory hash
  about daily.

Checked on the MacBook Air (macOS 13, M1). CI runs the tests and a snapshot on
Linux and macOS (`.github/workflows/umbra.yml`); it has not yet run on the
fleet's Linux hosts.

## Enrolment and reporting

Built for slice 2. `crates/umbra-proto` holds every message; the agent and
`apps/server-rs` build against it by path, so a change there is a change to
both.

```bash
# on the server machine (or any enrolled client): a code good for 10 minutes,
# and the server's key pin
curl -X POST localhost:3000/umbra/codes -H 'content-type: application/json' \
  -d '{"kind":"laptop"}'
# {"code":"ABCDE-FGHJK","expiresAt":"…","pin":"sha256//…"}
# on the machine to watch
umbra enroll https://server:3443 ABCDE-FGHJK --pin 'sha256//…'
umbra run            # or `umbra run --once`
```

Server routes (`apps/server-rs/src/umbra`):

| Route | Gate | Does |
|---|---|---|
| `POST /umbra/codes` `{kind?}` | main gate | One-time code, 10 minutes, Crockford base32, and the HTTPS key pin and port (`null` without `PENUMBRA_TLS_PORT`). `kind` is a fleet host kind, default `server` |
| `POST /umbra/enroll` `{code, hostname}` | the code | Spends the code, returns `{agentId, token, config}`. The token starts `umb_` and is shown once |
| `POST /umbra/ingest` `{seq, snapshot}` | `umb_` token only | Keeps the snapshot if `seq` is above the last one, replies `{acked, config}` |
| `GET /umbra/fleet` | main gate | The fleet contract: one host per agent that has reported. Links, checks and events are empty until later slices |
| `DELETE /umbra/agents/{id}` | main gate | Revokes the agent's token |

- **Storage.** `umbra.db` beside the main database (`PENUMBRA_UMBRA_DB` to
  move it): codes and tokens as SHA-256 only, one row per agent with its
  latest snapshot.
- **Tokens stay apart.** The main gate rejects `umb_` tokens and ingest
  rejects `pen_` tokens, loopback and the server secret, so an agent on the
  server host gets no extra trust.
- **Ingest checks the contract's bounds**: `used` never above `total`,
  `cpuPct` 0 to 100, real IPs and ISO times, capped text and list lengths.
- **The agent** keeps `agent.json` (server, agent id, token, last `seq`, mode
  0600) in `UMBRA_STATE_DIR`, else `$STATE_DIRECTORY`, else
  `/var/lib/umbra`, `~/Library/Application Support/umbra` or
  `%ProgramData%\umbra`. It saves `seq` before each send, so a crash never
  reuses one. It reports at the interval the server returns (at least 10 s),
  backs off from 5 s to 5 minutes on network or server errors, and exits when
  the server refuses its token.
- **HTTPS with a pinned key.** With `PENUMBRA_TLS_PORT` set, the server also
  serves every route over HTTPS, on a self-signed certificate it makes on
  first start (`PENUMBRA_TLS_DIR`, default `tls/` beside the database; the
  compose file uses port 3443). The pin is `sha256//` and the base64 SHA-256
  of the certificate's public key, the format curl's `--pinnedpubkey` takes.
  `enroll --pin` makes the agent trust that key and no other, checked on
  every connection, so neither a certificate authority nor the network path
  is trusted. The pin travels with the code, from an app already talking to
  the server, never from the agent's first connection. A new key (deleting
  `tls/`) means enrolling agents again.
- **Plain HTTP is refused** unless `enroll --allow-http`, meant for a server
  reached over ZeroTier, which encrypts the path. A pin needs HTTPS.

Checked end to end in `packages/conformance/src/umbra.test.ts`: the release
agent binary enrolls with the release server, reports twice, appears in
`GET /umbra/fleet` (parsed with the shared zod schema), and exits once
revoked.

## Installing

In the Umbra module, **+ Add machine** makes a code for the kind of machine
and shows one line to run on it as an admin:

```bash
curl -fsSL https://github.com/dylanschroers/Penumbra/releases/latest/download/umbra-install.sh |
  sudo sh -s -- --server https://server:3443 --code ABCDE-FGHJK --pin 'sha256//…'
```

`apps/umbra/install.sh` (published as `umbra-install.sh`) downloads the
agent for the machine's OS and CPU from the release, checks it against
`umbra-SHA256SUMS`, installs it as `/usr/local/bin/umbra`, creates a system
user (`umbra` in `adm` on Linux, hidden `_umbra` on macOS), enrolls as that
user, and starts the service:

| | Linux (systemd) | macOS (launchd) |
|---|---|---|
| Service | `/etc/systemd/system/umbra.service` | `/Library/LaunchDaemons/io.github.dylanschroers.umbra.plist` |
| State | `/var/lib/umbra` | `/var/db/umbra` |
| Logs | `journalctl -u umbra` | `/var/log/umbra.log` |

The systemd unit drops every capability and runs sandboxed (read-only
system, no new privileges, private devices and temp). Both restart the agent
if it fails; a revoked agent exits cleanly and stays stopped. Running the
script again upgrades the binary and keeps the enrolment. `--binary PATH`
installs a local build instead of downloading, and `--version TAG` pins a
release. Without HTTPS on the server the command uses `--allow-http`, for a
server reached over ZeroTier only.

The checksum file comes from the same release as the binary, so it catches
a broken download, not a tampered release.

Release builds (`.github/workflows/release.yml`) publish `umbra-linux-x86_64`
and `umbra-linux-aarch64` (static, musl), `umbra-macos-aarch64`,
`umbra-macos-x86_64`, the script and the checksums with each tagged release.

### The agent login

Give the panel an SSH public key (and optionally **Only from**, an address
or CIDR list) and the command adds `--agent-key` and `--agent-from`. On
Linux the script then also creates `agent`, the account AI agents use to
work on the machine over SSH, kept apart from the `umbra` service user:

- `agent` is a normal login with a locked password, in `systemd-journal`
  to read logs, with no sudo.
- The key goes in `authorized_keys` with forwarding off and, with
  `--agent-from`, a `from=` limit. Running the script again with the same
  key adds nothing; a new key is appended.
- The SSH server (`ssh` or `sshd`) is enabled. Without one installed the
  script says so and carries on.

The panel remembers the key and source on the device. macOS skips the agent
login for now.

A monitored machine's panel has **Revoke agent**, which deletes its token
(`DELETE /umbra/agents/{id}`) after a confirm; the machine leaves the map and
its agent stops at its next report.

Not built yet from slice 2:

- **A spool.** The server keeps only the latest state, so a failed report is
  replaced by the next fresh one rather than queued. The spool lands with
  metric history (slice 5), when old readings have somewhere to go.
- **`umbra-hub`.** Server logic lives in `apps/server-rs/src/umbra` with its
  own database thread; it moves to its own crate if a relay ever needs it.

The module (titled Umbra; code in `apps/web/src/modules/devices`) opens on
a map: the Penumbra server at the centre, every host on one plane around it,
and a line per kind of traffic (`topology.ts`): measured links by network
(ZeroTier, LAN, other), Umbra reports from each agent to the server,
Penumbra sync from hosts with a client token, and VMs to their hypervisor.
Packets move along live lines; dead ones turn red and stop. The server is the
host holding the server URL's address, else a node of its own. The map fills
its window. Drag or two-finger scroll to pan, mouse wheel or pinch to zoom,
double-click or the fit button to bring everything back. The map refits
itself when its window changes size or a machine joins or leaves, and glides
back to the whole fleet if every machine ends up off screen. Drag a machine to move it (kept in
`localStorage`). Click a machine for its health and connections, or a line
for its details: probe latency, jitter and loss each way, an agent's last
report, or the Penumbra clients on a host. A legend entry hides that kind of
line. Hosts,
Links, Events and Clients stay as tabs.

The module polls `/umbra/fleet` every 15 s and parses it with the
shared schema. A server without Umbra answers 404, so the module draws its
labelled sample fleet; a live fleet with no hosts points to + Add machine. When
a poll gets no answer at all, the badge reads "unreachable" and the map keeps
the last fleet it got, saying how old it is; each machine then ages to late
and offline from its last report time. A refused token reads "no access". On
a live fleet the Clients tab assigns the real device tokens.

## Planned

### Shape

```text
 agent (each device)                    Penumbra server (Rust)       client
 collectors -> spool -> uploader  --->  /umbra/enroll, /umbra/ingest  ---> Devices module
 (sensor role: LAN discovery)    <---   config in each ingest reply
                                        umbra-hub crate, umbra.db
```

### Decisions

- **Outbound push only.** Agents open no ports and work behind NAT. The server
  steers intervals and collectors through the config it returns on each
  ingest; there is no server-to-agent channel.
- **Plane B data.** The device holds the truth and the server caches it.
  Telemetry never goes through task sync, the outbox, or `rev`. The UI shows
  staleness ("last seen 4m ago") and never acts on stale data.
- **Separate `umbra.db`.** Telemetry writes far more often than tasks; its own
  file keeps retention and VACUUM apart from task data.
- **Agent tokens are separate.** An `umbra_agents` table and an `umb_` prefix,
  built like the device tokens (32 random bytes, SHA-256, revocation). They
  are valid on `/umbra/ingest` only, so a compromised device can't sync tasks
  or call `/agent`. Enrolment: the client mints a short-lived one-time code
  behind the server's gate (`http/auth.rs`); `umbra enroll <server> <code>`
  exchanges it for the token and pins the server's certificate fingerprint.
- **TLS in `server-rs`.** It serves plain HTTP today, with no TLS in the
  binary or its compose stack. Slice 2 adds a rustls listener with a
  self-signed certificate made on first start, so enrolment has something to
  pin. The agent refuses plain `http://` unless started with an explicit flag
  for a server reached only over an encrypted overlay such as ZeroTier.
- **Ingest has its own gate.** Every route but `/health` passes the server's
  gate (a device token, the secret, or loopback). Umbra read routes and code
  minting use it unchanged. `/umbra/enroll` and `/umbra/ingest` bypass it and
  take only the one-time code or an `umb_` token: never loopback, never a
  device token, and the main gate never accepts an `umb_` token. An agent on
  the server host must not inherit loopback trust.
- **No trust in agent clocks.** Rows store the agent's time and the server's
  receive time; ordering uses receive time and a per-agent `seq`, which also
  makes retries idempotent.
- **Read-only agent, no remote exec.** Runs as a dedicated `umbra` user (in
  `adm` on Linux for auth logs), with `CAP_NET_RAW` only for the sensor role.
  Collectors that need root report "unavailable".
- **Relay-ready protocol.** A future site relay forwards agent batches
  unchanged (agent id and `seq` intact) and adds its own identity. Server
  logic lives in its own `umbra-hub` crate so it can later run as a separate
  binary. No relay is built until a real multi-site setup needs one.
- **Sensor is mostly passive.** Passive capture always on, ARP sweeps on a
  slow interval, port scans only on demand or against newly seen hosts.

### Code

| Piece | Where | Source |
|---|---|---|
| `umbra-proto` | `crates/umbra-proto` | New: enrol and ingest types, batch envelope, `seq`/ack |
| Agent | `apps/umbra` | New: collectors, scheduler, SQLite spool, uploader, `enroll`, systemd and launchd units |
| `umbra-hub` | `crates/umbra-hub`, mounted in `apps/server-rs` | New: enrol, ingest, latest state, snapshot diff to events, rollups, retention, read API |
| Read API contract | `packages/shared` (zod) | Existing convention, checked by `packages/conformance` |
| Devices module | `apps/web/src/modules/devices` | Existing: client tokens with presence and details. Umbra adds monitored hosts to it |
| LAN discovery | `netscan-core`, pinned git dependency | Extracted from NetScanner: `packet/`, `passive/`, `device.rs` `on_link`, capture checks, `scanner/` |

The agent and `server-rs` share `umbra-proto` by path.

NetScanner (`dylanschroers/NetScanner`) is split into the `netscan-core`
library and its TUI on the `refactor/core-split` branch. Slice 4 adds a merged
host record (ARP MAC, DHCP hostname, DNS names, first and last seen) and a
continuous mode to the core. It is IPv4 only.

### Storage

- Latest state: one row per agent.
- Inventory snapshots: sent only when their hash changes; the server diffs
  consecutive snapshots into events.
- Metrics: a narrow table; raw for 24 h, 5-minute rollups for 30 days, hourly
  for a year.
- Events: append-only, with kind, severity, device, seen time, acknowledged.

### Slices

Each is useful on its own.

| # | Slice | Needs |
|---|---|---|
| 1 | Agent collectors (system, inventory) and `umbra snapshot` printing JSON | Built, see [The agent](#the-agent) |
| 2 | `umbra-proto`, TLS in `server-rs`, enrolment, ingest, spool, monitored hosts in the Devices module (online, last seen, OS, uptime, CPU, memory, disk) | Enrolment and ingest built, see [Enrolment and reporting](#enrolment-and-reporting) |
| 3 | Security events: new listening ports, users or admins, `authorized_keys` and sudoers changes, SSH failure bursts, unexpected reboots and kernel panics | 2 |
| 4 | Sensor on `netscan-core`: LAN host list, OUI vendors, new and unmanaged device events | 2, NetScanner split |
| 5 | Metric history and charts | 2 |
| 6 | Alerts out (ntfy or webhook): offline, disk thresholds | 3 |

Slice 2 is in progress.

Later, unscheduled: cross-device correlation, reachability probes between
agents, per-device baselines, Proxmox API, OSV matching of package lists,
Windows, signed agent updates, one read-only assistant tool (adding it bumps
the eval suite, see [EVAL.md](EVAL.md)).

Not planned: remote shell or actions, full packet capture or IDS, log
shipping.
