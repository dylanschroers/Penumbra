import { assignClients, type Fleet } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import { anyOnScreen, clampView, wheelZooms } from "./MapView";
import { sampleClients, sampleFleet } from "./sample";
import {
  curve,
  HUB_ID,
  hubHost,
  packetSeconds,
  placeNodes,
  topology,
} from "./topology";

const now = Date.parse("2026-12-12T12:00:00.000Z");
const fleet = sampleFleet(now);
const clients = assignClients(fleet.hosts, sampleClients(now));

describe("topology", () => {
  it("puts the Penumbra server on the host that holds its address", () => {
    const serverbox = fleet.hosts.find((h) => h.id === "serverbox");
    const ip = serverbox?.addresses[0]?.ip ?? "";
    expect(hubHost(fleet.hosts, ip)?.id).toBe("serverbox");
    expect(hubHost(fleet.hosts, "203.0.113.1")).toBeNull();
  });

  it("adds a server node when no host is the server", () => {
    const t = topology(fleet, clients, now, null, "localhost");
    const hub = t.nodes.find((n) => n.hub);
    expect(hub).toMatchObject({ id: HUB_ID, name: "localhost", host: null });
    expect(t.nodes).toHaveLength(fleet.hosts.length + 1);
  });

  it("draws one line per kind of traffic", () => {
    const t = topology(fleet, clients, now, "serverbox", "x");
    const kinds = (id: string) =>
      t.edges.filter((e) => e.from === id || e.to === id).map((e) => e.kind);
    expect(kinds("mac")).toEqual(
      expect.arrayContaining(["zerotier", "umbra", "penumbra"]),
    );
    expect(t.edges.some((e) => e.kind === "runs-on")).toBe(true);
    expect(t.edges.every((e) => e.from !== e.to)).toBe(true);
    const unmonitored = t.nodes.filter((n) => n.presence === "unmonitored");
    for (const n of unmonitored) {
      expect(t.edges.some((e) => e.kind === "umbra" && e.from === n.id)).toBe(
        false,
      );
    }
  });

  it("stops packets on a dead link and curves shared pairs apart", () => {
    const t = topology(fleet, clients, now, "serverbox", "x");
    const dead = t.edges.find((e) => e.health === "down" && e.kind !== "umbra");
    expect(dead?.flow).toBe("none");
    const macHub = t.edges.filter(
      (e) =>
        [e.from, e.to].sort().join() === ["mac", "serverbox"].sort().join(),
    );
    expect(macHub.length).toBeGreaterThan(1);
    expect(new Set(macHub.map((e) => e.bend)).size).toBe(macHub.length);
  });

  it("shows only the server and reporting hosts for a live fleet", () => {
    const live: Fleet = { ...fleet, links: [], checks: [], events: [] };
    const host = live.hosts.find((h) => h.monitored);
    if (!host) throw new Error("sample has a monitored host");
    const t = topology(
      { ...live, hosts: [{ ...host, parentId: null }] },
      { byHost: new Map(), unassigned: [] },
      now,
      null,
      "10.144.68.30",
    );
    expect(t.nodes.map((n) => n.id)).toEqual([HUB_ID, host.id]);
    expect(t.edges.map((e) => [e.kind, e.from, e.to])).toEqual([
      ["umbra", host.id, HUB_ID],
    ]);
  });
});

describe("placement", () => {
  it("centres the server and places every node", () => {
    const t = topology(fleet, clients, now, null, "x");
    const at = placeNodes(t.nodes, { x: 0, y: 0 }, 200);
    expect(at.get(HUB_ID)).toEqual({ x: 0, y: 0 });
    expect(at.size).toBe(t.nodes.length);
    const vm = fleet.hosts.find((h) => h.parentId);
    const parent = at.get(vm?.parentId ?? "");
    const child = at.get(vm?.id ?? "");
    if (!parent || !child) throw new Error("placed");
    expect(Math.hypot(child.x, child.y)).toBeGreaterThan(
      Math.hypot(parent.x, parent.y),
    );
  });

  it("bends curves and paces packets", () => {
    expect(curve({ x: 0, y: 0 }, { x: 100, y: 0 }, 0)).toBe("M0 0 Q50 0 100 0");
    expect(curve({ x: 0, y: 0 }, { x: 100, y: 0 }, 1)).toBe(
      "M0 0 Q50 18 100 0",
    );
    expect(packetSeconds(null)).toBe(2.4);
    expect(packetSeconds(0)).toBe(1.2);
    expect(packetSeconds(10_000)).toBe(5);
  });
});

describe("map controls", () => {
  const size = { w: 1000, h: 600 };
  const box = { x: 0, y: 0, w: 800, h: 500 };

  it("never pans the fleet off screen", () => {
    const far = clampView({ x: 99_999, y: -99_999, k: 1 }, size, 1, box);
    expect(far.x).toBe(size.w / 2 + box.w / 2 - 140);
    expect(far.y).toBe(-(size.h / 2 + box.h / 2 - 140));
    expect(clampView({ x: 0, y: 0, k: 50 }, size, 1, box).k).toBe(3);
    expect(clampView({ x: 0, y: 0, k: 0 }, size, 1, box).k).toBe(0.35);
  });

  it("zooms on a wheel or pinch and pans on a trackpad scroll", () => {
    const e = { ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 0 };
    expect(wheelZooms({ ...e, deltaY: 100 })).toBe(true);
    expect(wheelZooms({ ...e, deltaY: 6 })).toBe(false);
    expect(wheelZooms({ ...e, deltaX: 3, deltaY: 60 })).toBe(false);
    expect(wheelZooms({ ...e, ctrlKey: true, deltaY: 2 })).toBe(true);
    expect(wheelZooms({ ...e, deltaMode: 1, deltaY: 3 })).toBe(true);
  });
});

describe("anyOnScreen", () => {
  const size = { w: 800, h: 600 };
  const same = (p: { x: number; y: number }) => p;
  it("is true while one point is inside the margins", () => {
    expect(
      anyOnScreen(
        [
          { x: -500, y: 0 },
          { x: 400, y: 300 },
        ],
        same,
        size,
      ),
    ).toBe(true);
  });
  it("is false when every point is off screen or in the margin", () => {
    expect(
      anyOnScreen(
        [
          { x: -10, y: 300 },
          { x: 790, y: 300 },
        ],
        same,
        size,
      ),
    ).toBe(false);
    expect(anyOnScreen([], same, size)).toBe(false);
  });
});
