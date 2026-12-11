import {
  type Fleet,
  type FleetEvent,
  type Host,
  type HostPresence,
  hostPresence,
  type Link,
  type LinkHealth,
  linkHealth,
  type Severity,
  worstSeverity,
} from "@penumbra/shared";

// Pure shaping for the fleet views, kept out of components so it is testable.

export interface FleetSummary {
  counts: Record<HostPresence, number>;
  openEvents: number;
  worst: Severity | null;
}

export function summarize(fleet: Fleet, now: number): FleetSummary {
  const counts: Record<HostPresence, number> = {
    online: 0,
    stale: 0,
    offline: 0,
    unmonitored: 0,
  };
  for (const h of fleet.hosts) counts[hostPresence(h, now)] += 1;
  const open = fleet.events.filter((e) => !e.acknowledgedAt);
  return { counts, openEvents: open.length, worst: worstSeverity(open) };
}

const HEALTH_RANK: Record<LinkHealth, number> = {
  good: 0,
  unknown: 1,
  degraded: 2,
  down: 3,
};

/** Both directions between two hosts, drawn as one edge. */
export interface Edge {
  a: string;
  b: string;
  /** a measuring b, and b measuring a; null when that side has no probe. */
  ab: Link | null;
  ba: Link | null;
  health: LinkHealth;
}

export function edges(links: Link[], now: number): Edge[] {
  const byPair = new Map<string, Edge>();
  for (const l of links) {
    const [a, b] = [l.fromHostId, l.toHostId].sort() as [string, string];
    const key = `${a}\u0000${b}`;
    const edge = byPair.get(key) ?? {
      a,
      b,
      ab: null,
      ba: null,
      health: "good" as LinkHealth,
    };
    if (l.fromHostId === a) edge.ab = l;
    else edge.ba = l;
    byPair.set(key, edge);
  }
  for (const edge of byPair.values()) {
    const sides = [edge.ab, edge.ba].filter((l): l is Link => l !== null);
    edge.health = sides
      .map((l) => linkHealth(l, now))
      .reduce((w, h) => (HEALTH_RANK[h] > HEALTH_RANK[w] ? h : w), "good");
  }
  return [...byPair.values()];
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Top-level hosts on an ellipse. A VM or container sits inside the ring
 * between its hypervisor and the centre, fanned across the parent's angle, so
 * links from other hosts reach it without crossing the parent.
 */
export function layout(
  hosts: Host[],
  width: number,
  height: number,
): Map<string, Point> {
  const cx = width / 2;
  const cy = height / 2;
  const rx = width * 0.36;
  const ry = height * 0.36;
  const ids = new Set(hosts.map((h) => h.id));
  const roots = hosts.filter((h) => !h.parentId || !ids.has(h.parentId));
  const at = new Map<string, Point>();
  roots.forEach((h, i) => {
    const angle = (2 * Math.PI * i) / roots.length - Math.PI / 2;
    const px = cx + rx * Math.cos(angle);
    const py = cy + ry * Math.sin(angle);
    at.set(h.id, { x: px, y: py });
    const children = hosts.filter((c) => c.parentId === h.id);
    const inward = angle + Math.PI;
    const reach = Math.min(rx, ry) * 0.75;
    children.forEach((c, j) => {
      const a = inward + (j - (children.length - 1) / 2) * 1.1;
      at.set(c.id, {
        x: px + reach * Math.cos(a),
        y: py + reach * Math.sin(a),
      });
    });
  });
  return at;
}

export function bytes(n: number): string {
  const gib = n / 1024 ** 3;
  if (gib >= 1024) return `${(gib / 1024).toFixed(1)} TiB`;
  if (gib >= 10) return `${Math.round(gib)} GiB`;
  if (gib >= 1) return `${gib.toFixed(1)} GiB`;
  return `${Math.round(n / 1024 ** 2)} MiB`;
}

export function duration(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

/** Newest first, unacknowledged ahead of acknowledged. */
export function orderEvents(events: FleetEvent[]): FleetEvent[] {
  return [...events].sort((x, y) => {
    const ackX = x.acknowledgedAt ? 1 : 0;
    const ackY = y.acknowledgedAt ? 1 : 0;
    if (ackX !== ackY) return ackX - ackY;
    return Date.parse(y.receivedAt) - Date.parse(x.receivedAt);
  });
}
