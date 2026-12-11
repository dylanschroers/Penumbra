import type { Device } from "../devices/types";
import type {
  FleetEvent,
  Host,
  Link,
  Reading,
  ServiceCheck,
  Severity,
} from "./types";

/** The agent's expected ingest interval; the thresholds below scale from it. */
export const INGEST_MS = 30_000;
/** Three missed ingests. */
export const STALE_MS = 3 * INGEST_MS;
export const OFFLINE_MS = 10 * 60_000;
/** A link or check older than this says nothing about the network now. */
export const PROBE_STALE_MS = 5 * 60_000;

export const DISK_WARN_PCT = 80;
export const DISK_CRITICAL_PCT = 90;

export const LINK_DOWN_LOSS_PCT = 50;
export const LINK_DEGRADED_LOSS_PCT = 2;
export const LINK_DEGRADED_LATENCY_MS = 150;
export const LINK_DEGRADED_JITTER_MS = 30;

export type HostPresence = "online" | "stale" | "offline" | "unmonitored";

export function hostPresence(host: Host, now: number): HostPresence {
  if (!host.monitored) return "unmonitored";
  if (!host.lastSeenAt) return "offline";
  const age = now - Date.parse(host.lastSeenAt);
  if (age < STALE_MS) return "online";
  if (age < OFFLINE_MS) return "stale";
  return "offline";
}

/** Milliseconds since boot, or null when unknown or the host is offline. */
export function uptimeMs(host: Host, now: number): number | null {
  if (!host.bootedAt || hostPresence(host, now) === "offline") return null;
  return Math.max(0, now - Date.parse(host.bootedAt));
}

export function usagePct(used: number, total: number): number {
  if (total <= 0) return 0;
  return (used / total) * 100;
}

export interface DiskPressure {
  mount: string;
  pct: number;
  severity: Severity;
}

/** The fullest disk, or null when the reading has none. */
export function diskPressure(reading: Reading | null): DiskPressure | null {
  let worst: DiskPressure | null = null;
  for (const d of reading?.disks ?? []) {
    const pct = usagePct(d.used, d.total);
    if (worst && pct <= worst.pct) continue;
    const severity: Severity =
      pct >= DISK_CRITICAL_PCT
        ? "critical"
        : pct >= DISK_WARN_PCT
          ? "warn"
          : "info";
    worst = { mount: d.mount, pct, severity };
  }
  return worst;
}

export type LinkHealth = "good" | "degraded" | "down" | "unknown";

export function linkHealth(link: Link, now: number): LinkHealth {
  if (now - Date.parse(link.receivedAt) >= PROBE_STALE_MS) return "unknown";
  if (link.latencyMs === null || link.lossPct >= LINK_DOWN_LOSS_PCT)
    return "down";
  if (
    link.lossPct >= LINK_DEGRADED_LOSS_PCT ||
    link.latencyMs >= LINK_DEGRADED_LATENCY_MS ||
    (link.jitterMs ?? 0) >= LINK_DEGRADED_JITTER_MS
  )
    return "degraded";
  return "good";
}

export type CheckState = "up" | "down" | "unknown";

export function checkState(check: ServiceCheck, now: number): CheckState {
  if (now - Date.parse(check.receivedAt) >= PROBE_STALE_MS) return "unknown";
  return check.up ? "up" : "down";
}

const RANK: Record<Severity, number> = { info: 0, warn: 1, critical: 2 };

/** Worst severity among unacknowledged events, or null when there are none. */
export function worstSeverity(events: FleetEvent[]): Severity | null {
  let worst: Severity | null = null;
  for (const e of events) {
    if (e.acknowledgedAt) continue;
    if (!worst || RANK[e.severity] > RANK[worst]) worst = e.severity;
  }
  return worst;
}

export interface ClientAssignment {
  byHost: Map<string, Device[]>;
  unassigned: Device[];
}

/**
 * Puts each client token under the host it connects from. An override wins
 * (null pins a client as unassigned); otherwise the client's last IP must
 * match exactly one host's address, so a shared NAT address assigns nothing.
 */
export function assignClients(
  hosts: Host[],
  devices: Device[],
  overrides: Record<string, string | null> = {},
): ClientAssignment {
  const known = new Set(hosts.map((h) => h.id));
  const owners = new Map<string, string[]>();
  for (const h of hosts) {
    for (const a of h.addresses) {
      owners.set(a.ip, [...(owners.get(a.ip) ?? []), h.id]);
    }
  }
  const byHost = new Map<string, Device[]>();
  const unassigned: Device[] = [];
  for (const d of devices) {
    let hostId: string | null = null;
    if (Object.hasOwn(overrides, d.id)) {
      const pinned = overrides[d.id] ?? null;
      hostId = pinned && known.has(pinned) ? pinned : null;
    } else if (d.lastIp) {
      const matches = owners.get(d.lastIp) ?? [];
      hostId = matches.length === 1 ? (matches[0] ?? null) : null;
    }
    if (hostId) byHost.set(hostId, [...(byHost.get(hostId) ?? []), d]);
    else unassigned.push(d);
  }
  return { byHost, unassigned };
}
