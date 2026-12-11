import { z } from "zod";

// The read contract for the Devices module's fleet view. Umbra serves it; the
// web app's sample fleet fills it until then. Agent clocks are untrusted:
// `*At` fields set by the agent sit beside the server's `receivedAt`, and
// anything that decides freshness reads the server's time.

const iso = z.string().datetime({ offset: true });
const bytes = z.number().int().nonnegative();
const percent = z.number().min(0).max(100);

export const hostKind = z.enum([
  "workstation",
  "laptop",
  "server",
  "hypervisor",
  "vm",
  "container",
]);

export const network = z.enum(["zerotier", "lan", "other"]);

export const address = z.object({
  iface: z.string(),
  ip: z.string().ip(),
  network,
});

export const usage = z
  .object({ used: bytes, total: bytes })
  .refine((u) => u.used <= u.total, { message: "used exceeds total" });

export const disk = z
  .object({ mount: z.string().min(1), used: bytes, total: bytes })
  .refine((d) => d.used <= d.total, { message: "used exceeds total" });

export const gpu = z.object({
  name: z.string(),
  utilPct: percent.nullable(),
  mem: usage.nullable(),
});

export const reading = z.object({
  cpuPct: percent,
  load1: z.number().nonnegative().optional(),
  mem: usage,
  disks: z.array(disk),
  gpus: z.array(gpu).optional(),
});

export const host = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: hostKind,
  /** The hypervisor a VM or container runs on. */
  parentId: z.string().nullable(),
  os: z.object({
    family: z.enum(["linux", "macos", "windows"]),
    name: z.string(),
    version: z.string(),
    kernel: z.string().optional(),
  }),
  arch: z.string(),
  addresses: z.array(address),
  /** Null for a host the fleet knows of but that runs no agent. */
  monitored: z.object({ agentVersion: z.string(), enrolledAt: iso }).nullable(),
  /** Server time of the last ingest. */
  lastSeenAt: iso.nullable(),
  /** Agent time of that ingest. */
  reportedAt: iso.nullable(),
  bootedAt: iso.nullable(),
  latest: reading.nullable(),
});

/** Measured by `fromHostId`, so A to B and B to A are separate links. */
export const link = z
  .object({
    fromHostId: z.string(),
    toHostId: z.string(),
    network,
    /** Null when the target did not answer. */
    latencyMs: z.number().nonnegative().nullable(),
    jitterMs: z.number().nonnegative().nullable(),
    lossPct: percent,
    checkedAt: iso,
    receivedAt: iso,
  })
  .refine((l) => l.fromHostId !== l.toHostId, {
    message: "a link joins two hosts",
  });

export const serviceCheck = z.object({
  id: z.string(),
  fromHostId: z.string(),
  name: z.string(),
  kind: z.enum(["http", "tcp"]),
  /** A URL for http, host:port for tcp. */
  target: z.string(),
  up: z.boolean(),
  latencyMs: z.number().nonnegative().nullable(),
  detail: z.string().nullable(),
  checkedAt: iso,
  receivedAt: iso,
});

export const eventKind = z.enum([
  "online",
  "offline",
  "reboot",
  "disk_threshold",
  "new_listen_port",
  "new_lan_host",
  "link_down",
  "link_degraded",
  "service_down",
  "service_up",
]);

export const severity = z.enum(["info", "warn", "critical"]);

export const fleetEvent = z.object({
  id: z.string(),
  hostId: z.string(),
  kind: eventKind,
  severity,
  at: iso,
  receivedAt: iso,
  summary: z.string(),
  detail: z.record(z.union([z.string(), z.number()])),
  acknowledgedAt: iso.nullable(),
});

export const metricSeries = z.object({
  hostId: z.string(),
  metric: z.string().regex(/^(cpu|mem|disk:.+|latency:.+)$/),
  resolution: z.enum(["raw", "5m", "1h"]),
  points: z.array(z.tuple([iso, z.number()])),
});

/** `GET /umbra/fleet`: the one response the fleet view polls. */
export const fleet = z.object({
  generatedAt: iso,
  hosts: z.array(host),
  links: z.array(link),
  checks: z.array(serviceCheck),
  /** Newest first, unacknowledged before acknowledged. */
  events: z.array(fleetEvent),
});

export type HostKind = z.infer<typeof hostKind>;
export type Network = z.infer<typeof network>;
export type Address = z.infer<typeof address>;
export type Usage = z.infer<typeof usage>;
export type Disk = z.infer<typeof disk>;
export type Gpu = z.infer<typeof gpu>;
export type Reading = z.infer<typeof reading>;
export type Host = z.infer<typeof host>;
export type Link = z.infer<typeof link>;
export type ServiceCheck = z.infer<typeof serviceCheck>;
export type EventKind = z.infer<typeof eventKind>;
export type Severity = z.infer<typeof severity>;
export type FleetEvent = z.infer<typeof fleetEvent>;
export type MetricSeries = z.infer<typeof metricSeries>;
export type Fleet = z.infer<typeof fleet>;
