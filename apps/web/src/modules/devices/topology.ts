import {
  type ClientAssignment,
  type Fleet,
  type Host,
  type HostPresence,
  hostPresence,
  type LinkHealth,
} from "@penumbra/shared";
import { type Edge, edges as linkEdges, type Point } from "./view";

// What the Umbra map draws: every host plus the Penumbra server on one plane,
// joined by one line per kind of traffic. Pure, so layout and edge rules are
// tested without a DOM.

export const HUB_ID = "@penumbra";

/** Every kind of line on the map, in legend order. */
export const EDGE_KINDS = [
  "zerotier",
  "lan",
  "other",
  "umbra",
  "penumbra",
  "runs-on",
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export const EDGE_LABEL: Record<EdgeKind, string> = {
  zerotier: "ZeroTier",
  lan: "LAN",
  other: "Other network",
  umbra: "Umbra reports",
  penumbra: "Penumbra sync",
  "runs-on": "Runs on",
};

export interface MapNode {
  id: string;
  name: string;
  /** Null for the Penumbra server when no host in the fleet is it. */
  host: Host | null;
  presence: HostPresence;
  hub: boolean;
}

export interface MapEdge {
  id: string;
  kind: EdgeKind;
  from: string;
  to: string;
  health: LinkHealth;
  /** Which way packets travel. */
  flow: "forward" | "both" | "none";
  /** Round-trip time when measured, for packet speed and the tooltip. */
  latencyMs: number | null;
  link: Edge | null;
  /** Lines sharing a pair of nodes curve apart: -1, 0 or 1 steps. */
  bend: number;
}

export interface Topology {
  nodes: MapNode[];
  edges: MapEdge[];
}

const PRESENCE_HEALTH: Record<HostPresence, LinkHealth> = {
  online: "good",
  stale: "degraded",
  offline: "down",
  unmonitored: "unknown",
};

/** The host the Penumbra server runs on: the one holding the server's address. */
export function hubHost(hosts: Host[], serverHost: string): Host | null {
  const owners = hosts.filter((h) =>
    h.addresses.some((a) => a.ip === serverHost),
  );
  return owners.length === 1 ? (owners[0] ?? null) : null;
}

export function topology(
  fleet: Fleet,
  clients: ClientAssignment,
  now: number,
  hubId: string | null,
  serverLabel: string,
): Topology {
  const ids = new Set(fleet.hosts.map((h) => h.id));
  const hub = hubId && ids.has(hubId) ? hubId : HUB_ID;
  const nodes: MapNode[] = fleet.hosts.map((h) => ({
    id: h.id,
    name: h.name,
    host: h,
    presence: hostPresence(h, now),
    hub: h.id === hub,
  }));
  if (hub === HUB_ID) {
    nodes.unshift({
      id: HUB_ID,
      name: serverLabel,
      host: null,
      presence: "online",
      hub: true,
    });
  }

  const out: Omit<MapEdge, "bend">[] = [];
  for (const e of linkEdges(fleet.links, now)) {
    if (!ids.has(e.a) || !ids.has(e.b)) continue;
    const any = e.ab ?? e.ba;
    const rtts = [e.ab?.latencyMs, e.ba?.latencyMs].filter(
      (v): v is number => typeof v === "number",
    );
    out.push({
      id: `link:${e.a}:${e.b}`,
      kind: any?.network ?? "other",
      from: e.a,
      to: e.b,
      health: e.health,
      flow: e.health === "down" ? "none" : "both",
      latencyMs: rtts.length ? Math.min(...rtts) : null,
      link: e,
    });
  }
  for (const n of nodes) {
    const h = n.host;
    if (!h || n.hub) continue;
    if (h.monitored) {
      out.push({
        id: `umbra:${h.id}`,
        kind: "umbra",
        from: h.id,
        to: hub,
        health: PRESENCE_HEALTH[n.presence],
        flow: n.presence === "online" ? "forward" : "none",
        latencyMs: null,
        link: null,
      });
    }
    if ((clients.byHost.get(h.id) ?? []).length > 0) {
      out.push({
        id: `penumbra:${h.id}`,
        kind: "penumbra",
        from: h.id,
        to: hub,
        health: "good",
        flow: "both",
        latencyMs: null,
        link: null,
      });
    }
    if (h.parentId && ids.has(h.parentId)) {
      out.push({
        id: `runs-on:${h.id}`,
        kind: "runs-on",
        from: h.id,
        to: h.parentId,
        health: "unknown",
        flow: "none",
        latencyMs: null,
        link: null,
      });
    }
  }

  const byPair = new Map<string, number>();
  const pair = (e: { from: string; to: string }) =>
    [e.from, e.to].sort().join("\u0000");
  for (const e of out) byPair.set(pair(e), (byPair.get(pair(e)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const edges = out.map((e) => {
    const total = byPair.get(pair(e)) ?? 1;
    const i = seen.get(pair(e)) ?? 0;
    seen.set(pair(e), i + 1);
    return { ...e, bend: i - (total - 1) / 2 };
  });
  return { nodes, edges };
}

/**
 * The server at the centre, top-level hosts on an ellipse around it
 * (`aspect` wide per unit tall), and a VM or container fanned beyond its
 * hypervisor, turned off the radial line so links to the centre miss it.
 */
export function placeNodes(
  nodes: MapNode[],
  center: Point,
  radius: number,
  aspect = 1,
): Map<string, Point> {
  const at = new Map<string, Point>();
  const ids = new Set(nodes.map((n) => n.id));
  const hub = nodes.find((n) => n.hub);
  if (hub) at.set(hub.id, center);
  const isChild = (n: MapNode) =>
    !!n.host?.parentId && ids.has(n.host.parentId) && !n.hub;
  const roots = nodes.filter((n) => !n.hub && !isChild(n));
  roots.forEach((n, i) => {
    const angle =
      (2 * Math.PI * i) / Math.max(roots.length, 1) - Math.PI / 2 + Math.PI / 7;
    const p = {
      x: center.x + radius * aspect * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    };
    at.set(n.id, p);
    const kids = nodes.filter((c) => isChild(c) && c.host?.parentId === n.id);
    kids.forEach((c, j) => {
      const a = angle + 0.5 + (j - (kids.length - 1) / 2) * 0.6;
      at.set(c.id, {
        x: p.x + radius * 0.55 * Math.cos(a),
        y: p.y + radius * 0.55 * Math.sin(a),
      });
    });
  });
  const orphans = nodes.filter((n) => !at.has(n.id));
  orphans.forEach((n, i) => {
    at.set(n.id, { x: center.x + (i + 1) * 90, y: center.y + radius * 1.4 });
  });
  return at;
}

/** The box around every point, padded, for fitting the view. */
export function bounds(points: Iterable<Point>, pad: number) {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 2 * pad, h: 2 * pad };
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    w: maxX - minX + 2 * pad,
    h: maxY - minY + 2 * pad,
  };
}

/** A quadratic curve from a to b, bowed sideways by `bend` steps. */
export function curve(a: Point, b: Point, bend: number): string {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const off = bend * Math.min(36, len * 0.18);
  const cx = mx + (-(b.y - a.y) / len) * off;
  const cy = my + ((b.x - a.x) / len) * off;
  const r = (n: number) => Math.round(n * 10) / 10;
  return `M${r(a.x)} ${r(a.y)} Q${r(cx)} ${r(cy)} ${r(b.x)} ${r(b.y)}`;
}

/** Seconds for one packet to cross: faster links move faster. */
export function packetSeconds(latencyMs: number | null): number {
  if (latencyMs === null) return 2.4;
  return Math.min(5, Math.max(1.2, 1.2 + latencyMs / 25));
}
