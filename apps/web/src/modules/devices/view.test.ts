import type { FleetEvent, Host, Link } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import { sampleFleet } from "./sample";
import { bytes, duration, edges, layout, orderEvents, summarize } from "./view";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const sample = sampleFleet(NOW);

const link = (from: string, to: string, o: Partial<Link> = {}): Link => ({
  fromHostId: from,
  toHostId: to,
  network: "zerotier",
  latencyMs: 10,
  jitterMs: 1,
  lossPct: 0,
  checkedAt: at(1000),
  receivedAt: at(1000),
  ...o,
});

describe("summarize", () => {
  it("counts every host once and only open events", () => {
    const s = summarize(sample, NOW);
    const total = Object.values(s.counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(sample.hosts.length);
    expect(s.counts).toEqual({
      online: 3,
      stale: 0,
      offline: 1,
      unmonitored: 2,
    });
    expect(s.openEvents).toBe(5);
    expect(s.worst).toBe("critical");
  });
});

describe("edges", () => {
  it("joins both directions into one edge, sorted ends", () => {
    const [e, ...rest] = edges([link("b", "a"), link("a", "b")], NOW);
    expect(rest).toEqual([]);
    expect(e?.a).toBe("a");
    expect(e?.ab?.fromHostId).toBe("a");
    expect(e?.ba?.fromHostId).toBe("b");
  });

  it("takes the worse side's health", () => {
    const [e] = edges(
      [link("a", "b"), link("b", "a", { latencyMs: null })],
      NOW,
    );
    expect(e?.health).toBe("down");
    const [d] = edges([link("a", "b"), link("b", "a", { lossPct: 5 })], NOW);
    expect(d?.health).toBe("degraded");
  });

  it("keeps a one-sided edge and its health", () => {
    const [e] = edges([link("a", "b", { lossPct: 5 })], NOW);
    expect(e?.ba).toBeNull();
    expect(e?.health).toBe("degraded");
  });

  it("does not let a stale side hide a fresh failure", () => {
    const [e] = edges(
      [
        link("a", "b", { receivedAt: at(60 * 60_000) }),
        link("b", "a", { latencyMs: null }),
      ],
      NOW,
    );
    expect(e?.health).toBe("down");
  });
});

describe("layout", () => {
  const host = (id: string, parentId: string | null = null) =>
    ({ id, parentId }) as Host;

  it("places every host inside the canvas", () => {
    const at = layout(sample.hosts, 640, 420);
    expect([...at.keys()].sort()).toEqual(sample.hosts.map((h) => h.id).sort());
    for (const p of at.values()) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(640);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(420);
    }
  });

  it("puts children between their parent and the centre, apart from each other", () => {
    const at = layout(
      [host("p"), host("q"), host("c1", "p"), host("c2", "p")],
      600,
      600,
    );
    const dist = (id: string) => {
      const p = at.get(id);
      return p ? Math.hypot(p.x - 300, p.y - 300) : Number.NaN;
    };
    expect(dist("c1")).toBeLessThan(dist("p"));
    expect(dist("c2")).toBeLessThan(dist("p"));
    expect(at.get("c1")).not.toEqual(at.get("c2"));
  });

  it("treats a host whose parent is missing as top level", () => {
    const at = layout([host("a"), host("orphan", "gone")], 600, 600);
    expect(at.has("orphan")).toBe(true);
  });
});

describe("formatting", () => {
  it("picks the unit at each step", () => {
    expect(bytes(512 * 1024 ** 2)).toBe("512 MiB");
    expect(bytes(1024 ** 3)).toBe("1.0 GiB");
    expect(bytes(9.94 * 1024 ** 3)).toBe("9.9 GiB");
    expect(bytes(10 * 1024 ** 3)).toBe("10 GiB");
    expect(bytes(1024 ** 4)).toBe("1.0 TiB");
  });

  it("formats durations at each step", () => {
    expect(duration(59 * 60_000)).toBe("59m");
    expect(duration(60 * 60_000)).toBe("1h 0m");
    expect(duration(25 * 3_600_000)).toBe("1d 1h");
  });
});

describe("orderEvents", () => {
  const ev = (id: string, msAgo: number, acked = false) =>
    ({
      id,
      receivedAt: at(msAgo),
      acknowledgedAt: acked ? at(0) : null,
    }) as FleetEvent;

  it("puts open events first, each group newest first", () => {
    const out = orderEvents([
      ev("old-acked", 50, true),
      ev("old", 40),
      ev("new-acked", 1, true),
      ev("new", 10),
    ]);
    expect(out.map((e) => e.id)).toEqual([
      "new",
      "old",
      "new-acked",
      "old-acked",
    ]);
  });
});
