import { describe, expect, it } from "vitest";
import type { Device } from "../devices/types";
import {
  assignClients,
  checkState,
  DISK_CRITICAL_PCT,
  DISK_WARN_PCT,
  diskPressure,
  hostPresence,
  LINK_DEGRADED_JITTER_MS,
  LINK_DEGRADED_LATENCY_MS,
  LINK_DEGRADED_LOSS_PCT,
  LINK_DOWN_LOSS_PCT,
  linkHealth,
  OFFLINE_MS,
  PROBE_STALE_MS,
  STALE_MS,
  uptimeMs,
  usagePct,
  worstSeverity,
} from "./derive";
import {
  type FleetEvent,
  fleetEvent,
  type Host,
  host,
  type Link,
  link,
  metricSeries,
  reading,
  type ServiceCheck,
} from "./types";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function makeHost(overrides: Partial<Host> = {}): Host {
  return {
    id: "h",
    name: "h",
    kind: "server",
    parentId: null,
    os: { family: "linux", name: "Ubuntu", version: "24.04" },
    arch: "x86_64",
    addresses: [{ iface: "zt0", ip: "10.0.0.1", network: "zerotier" }],
    monitored: { agentVersion: "0.1.0", enrolledAt: at(86_400_000) },
    lastSeenAt: at(1000),
    reportedAt: at(2000),
    bootedAt: at(3_600_000),
    latest: {
      cpuPct: 10,
      mem: { used: 1, total: 2 },
      disks: [{ mount: "/", used: 1, total: 2 }],
    },
    ...overrides,
  };
}

function makeLink(overrides: Partial<Link> = {}): Link {
  return {
    fromHostId: "a",
    toHostId: "b",
    network: "zerotier",
    latencyMs: 10,
    jitterMs: 1,
    lossPct: 0,
    checkedAt: at(1000),
    receivedAt: at(1000),
    ...overrides,
  };
}

function makeEvent(overrides: Partial<FleetEvent> = {}): FleetEvent {
  return {
    id: "e",
    hostId: "h",
    kind: "reboot",
    severity: "info",
    at: at(1000),
    receivedAt: at(1000),
    summary: "s",
    detail: {},
    acknowledgedAt: null,
    ...overrides,
  };
}

function makeDevice(id: string, lastIp: string | null): Device {
  return {
    id,
    label: id,
    createdAt: at(1000),
    lastSeenAt: at(1000),
    revokedAt: null,
    lastIp,
  };
}

describe("schemas", () => {
  it("accept a well-formed host", () => {
    expect(host.safeParse(makeHost()).success).toBe(true);
  });

  it.each([
    ["negative bytes", { mem: { used: -1, total: 2 } }],
    ["fractional bytes", { mem: { used: 1.5, total: 2 } }],
    ["memory used over total", { mem: { used: 3, total: 2 } }],
    ["disk used over total", { disks: [{ mount: "/", used: 3, total: 2 }] }],
    ["cpu over 100", { cpuPct: 101 }],
  ])("reject a reading with %s", (_, bad) => {
    const base = makeHost().latest;
    expect(reading.safeParse({ ...base, ...bad }).success).toBe(false);
  });

  it("rejects an unknown host kind and a bad address", () => {
    expect(host.safeParse({ ...makeHost(), kind: "phone" }).success).toBe(
      false,
    );
    expect(
      host.safeParse({
        ...makeHost(),
        addresses: [{ iface: "x", ip: "not-an-ip", network: "lan" }],
      }).success,
    ).toBe(false);
  });

  it("rejects a timestamp without a zone", () => {
    expect(
      host.safeParse({ ...makeHost(), lastSeenAt: "2026-12-10 12:00" }).success,
    ).toBe(false);
  });

  it("rejects a link from a host to itself and loss over 100", () => {
    expect(link.safeParse(makeLink({ toHostId: "a" })).success).toBe(false);
    expect(link.safeParse(makeLink({ lossPct: 101 })).success).toBe(false);
  });

  it("requires the server's receive time on an event", () => {
    const { receivedAt: _, ...noReceipt } = makeEvent();
    expect(fleetEvent.safeParse(noReceipt).success).toBe(false);
    expect(
      fleetEvent.safeParse(makeEvent({ kind: "exploded" as never })).success,
    ).toBe(false);
  });

  it("accepts only known metric names", () => {
    const series = (metric: string) => ({
      hostId: "h",
      metric,
      resolution: "5m",
      points: [[at(0), 1]],
    });
    for (const ok of ["cpu", "mem", "disk:/srv", "latency:msi"]) {
      expect(metricSeries.safeParse(series(ok)).success).toBe(true);
    }
    for (const bad of ["disk:", "gpu", "cpuu"]) {
      expect(metricSeries.safeParse(series(bad)).success).toBe(false);
    }
  });
});

describe("hostPresence", () => {
  const seen = (msAgo: number) => makeHost({ lastSeenAt: at(msAgo) });

  it("is unmonitored without an agent, whatever the timestamps", () => {
    expect(hostPresence(makeHost({ monitored: null }), NOW)).toBe(
      "unmonitored",
    );
  });

  it("is offline for an agent that never reported", () => {
    expect(hostPresence(makeHost({ lastSeenAt: null }), NOW)).toBe("offline");
  });

  it("switches at each threshold", () => {
    expect(hostPresence(seen(STALE_MS - 1), NOW)).toBe("online");
    expect(hostPresence(seen(STALE_MS), NOW)).toBe("stale");
    expect(hostPresence(seen(OFFLINE_MS - 1), NOW)).toBe("stale");
    expect(hostPresence(seen(OFFLINE_MS), NOW)).toBe("offline");
  });

  it("goes by the server's time, not the agent's", () => {
    const h = makeHost({ lastSeenAt: at(OFFLINE_MS), reportedAt: at(0) });
    expect(hostPresence(h, NOW)).toBe("offline");
  });
});

describe("uptimeMs", () => {
  it("counts from boot while the host reports", () => {
    expect(uptimeMs(makeHost({ bootedAt: at(5000) }), NOW)).toBe(5000);
  });

  it("is null when offline or unknown", () => {
    expect(uptimeMs(makeHost({ lastSeenAt: at(OFFLINE_MS) }), NOW)).toBeNull();
    expect(uptimeMs(makeHost({ bootedAt: null }), NOW)).toBeNull();
  });
});

describe("diskPressure", () => {
  const disks = (...pcts: number[]) =>
    diskPressure({
      cpuPct: 0,
      mem: { used: 0, total: 1 },
      disks: pcts.map((p, i) => ({ mount: `/d${i}`, used: p, total: 100 })),
    });

  it("reports the fullest disk", () => {
    expect(disks(40, 85, 60)).toEqual({
      mount: "/d1",
      pct: 85,
      severity: "warn",
    });
  });

  it("switches severity at each threshold", () => {
    expect(disks(DISK_WARN_PCT - 1)?.severity).toBe("info");
    expect(disks(DISK_WARN_PCT)?.severity).toBe("warn");
    expect(disks(DISK_CRITICAL_PCT - 1)?.severity).toBe("warn");
    expect(disks(DISK_CRITICAL_PCT)?.severity).toBe("critical");
  });

  it("is null without disks or a reading", () => {
    expect(disks()).toBeNull();
    expect(diskPressure(null)).toBeNull();
  });

  it("treats a zero-size disk as empty", () => {
    expect(usagePct(0, 0)).toBe(0);
  });
});

describe("linkHealth", () => {
  const health = (o: Partial<Link>) => linkHealth(makeLink(o), NOW);

  it("is good inside every threshold", () => {
    expect(
      health({
        latencyMs: LINK_DEGRADED_LATENCY_MS - 1,
        jitterMs: LINK_DEGRADED_JITTER_MS - 1,
        lossPct: LINK_DEGRADED_LOSS_PCT - 0.1,
      }),
    ).toBe("good");
  });

  it.each([
    ["latency", { latencyMs: LINK_DEGRADED_LATENCY_MS }],
    ["jitter", { jitterMs: LINK_DEGRADED_JITTER_MS }],
    ["loss", { lossPct: LINK_DEGRADED_LOSS_PCT }],
  ])("degrades on %s at its threshold", (_, o) => {
    expect(health(o)).toBe("degraded");
  });

  it("is down with no answer or heavy loss", () => {
    expect(health({ latencyMs: null })).toBe("down");
    expect(health({ lossPct: LINK_DOWN_LOSS_PCT - 0.1 })).toBe("degraded");
    expect(health({ lossPct: LINK_DOWN_LOSS_PCT })).toBe("down");
  });

  it("is unknown once the measurement is stale, even if it was down", () => {
    expect(health({ receivedAt: at(PROBE_STALE_MS - 1) })).toBe("good");
    expect(health({ receivedAt: at(PROBE_STALE_MS), latencyMs: null })).toBe(
      "unknown",
    );
  });
});

describe("checkState", () => {
  const check = (o: Partial<ServiceCheck>): ServiceCheck => ({
    id: "c",
    fromHostId: "a",
    name: "n",
    kind: "http",
    target: "http://x/health",
    up: true,
    latencyMs: 5,
    detail: null,
    checkedAt: at(1000),
    receivedAt: at(1000),
    ...o,
  });

  it("follows the result while fresh", () => {
    expect(checkState(check({ up: true }), NOW)).toBe("up");
    expect(checkState(check({ up: false }), NOW)).toBe("down");
  });

  it("is unknown once stale", () => {
    expect(checkState(check({ receivedAt: at(PROBE_STALE_MS) }), NOW)).toBe(
      "unknown",
    );
  });
});

describe("worstSeverity", () => {
  it("ranks critical over warn over info", () => {
    const events = [
      makeEvent({ severity: "warn" }),
      makeEvent({ severity: "critical" }),
      makeEvent({ severity: "info" }),
    ];
    expect(worstSeverity(events)).toBe("critical");
    expect(worstSeverity(events.slice(0, 1).concat(events[2]!))).toBe("warn");
  });

  it("ignores acknowledged events", () => {
    expect(
      worstSeverity([
        makeEvent({ severity: "critical", acknowledgedAt: at(0) }),
        makeEvent({ severity: "info" }),
      ]),
    ).toBe("info");
    expect(worstSeverity([])).toBeNull();
  });
});

describe("assignClients", () => {
  const hosts = [
    makeHost({
      id: "mac",
      addresses: [{ iface: "zt", ip: "10.0.0.10", network: "zerotier" }],
    }),
    makeHost({
      id: "msi",
      addresses: [
        { iface: "zt", ip: "10.0.0.30", network: "zerotier" },
        { iface: "nat", ip: "192.168.1.1", network: "lan" },
      ],
    }),
    makeHost({
      id: "win",
      addresses: [{ iface: "nat", ip: "192.168.1.1", network: "lan" }],
    }),
  ];

  it("matches a client to the one host with its address", () => {
    const { byHost, unassigned } = assignClients(hosts, [
      makeDevice("a", "10.0.0.10"),
      makeDevice("b", "10.0.0.10"),
      makeDevice("c", "10.0.0.30"),
    ]);
    expect(byHost.get("mac")?.map((d) => d.id)).toEqual(["a", "b"]);
    expect(byHost.get("msi")?.map((d) => d.id)).toEqual(["c"]);
    expect(unassigned).toEqual([]);
  });

  it("leaves a client unassigned when its address is shared, unknown or missing", () => {
    const { byHost, unassigned } = assignClients(hosts, [
      makeDevice("shared", "192.168.1.1"),
      makeDevice("stranger", "172.16.0.1"),
      makeDevice("none", null),
    ]);
    expect(byHost.size).toBe(0);
    expect(unassigned.map((d) => d.id)).toEqual(["shared", "stranger", "none"]);
  });

  it("lets an override win, including pinning a client as unassigned", () => {
    const { byHost, unassigned } = assignClients(
      hosts,
      [makeDevice("a", "10.0.0.10"), makeDevice("b", "172.16.0.1")],
      { a: null, b: "win" },
    );
    expect(byHost.get("win")?.map((d) => d.id)).toEqual(["b"]);
    expect(byHost.has("mac")).toBe(false);
    expect(unassigned.map((d) => d.id)).toEqual(["a"]);
  });

  it("ignores an override naming a host that no longer exists", () => {
    const { byHost, unassigned } = assignClients(
      hosts,
      [makeDevice("a", "10.0.0.10")],
      { a: "gone" },
    );
    expect(byHost.size).toBe(0);
    expect(unassigned.map((d) => d.id)).toEqual(["a"]);
  });
});
