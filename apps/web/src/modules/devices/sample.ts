import type {
  Device,
  Fleet,
  FleetEvent,
  Host,
  Link,
  ServiceCheck,
} from "@penumbra/shared";

// The fleet the Devices module draws until Umbra serves a real one. Real host
// names, invented addresses. Each state the view must draw appears at least
// once: online, offline and unmonitored hosts, a critical disk, a degraded and
// a down link, a failing service check, and acknowledged and open events.

const gib = (n: number) => Math.round(n * 1024 ** 3);

const ZT = (n: number) => `10.20.0.${n}`;
const LAN = (n: number) => `192.168.50.${n}`;

export const SAMPLE_IPS = {
  mac: ZT(10),
  serverbox: ZT(20),
  msi: ZT(30),
  hub: ZT(40),
  proxmox: LAN(2),
  win11: LAN(60),
  phone: "172.16.9.4",
} as const;

/** Where the sample Penumbra server runs. */
export const SAMPLE_HUB_ID = "serverbox";

export function sampleFleet(now: number): Fleet {
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const s = (n: number) => n * 1000;
  const m = (n: number) => n * 60_000;
  const h = (n: number) => n * 3_600_000;
  const d = (n: number) => n * 86_400_000;
  const agent = (enrolledDaysAgo: number) => ({
    agentVersion: "0.1.0",
    enrolledAt: ago(d(enrolledDaysAgo)),
  });
  const seen = (msAgo: number) => ({
    lastSeenAt: ago(msAgo),
    reportedAt: ago(msAgo + s(1)),
  });

  const hosts: Host[] = [
    {
      id: "mac",
      name: "MacBook Air",
      kind: "laptop",
      parentId: null,
      os: { family: "macos", name: "macOS", version: "13.1", kernel: "22.2.0" },
      arch: "arm64",
      addresses: [
        { iface: "feth0", ip: SAMPLE_IPS.mac, network: "zerotier" },
        { iface: "en0", ip: LAN(11), network: "lan" },
      ],
      monitored: agent(9),
      ...seen(s(8)),
      bootedAt: ago(d(2) + h(5)),
      latest: {
        cpuPct: 23,
        load1: 2.1,
        mem: { used: gib(6.2), total: gib(8) },
        disks: [{ mount: "/", used: gib(180), total: gib(245) }],
      },
    },
    {
      id: "proxmox",
      name: "Proxmox host",
      kind: "hypervisor",
      parentId: null,
      os: { family: "linux", name: "Proxmox VE", version: "8" },
      arch: "x86_64",
      addresses: [{ iface: "vmbr0", ip: SAMPLE_IPS.proxmox, network: "lan" }],
      monitored: null,
      lastSeenAt: null,
      reportedAt: null,
      bootedAt: null,
      latest: null,
    },
    {
      id: "serverbox",
      name: "serverbox",
      kind: "vm",
      parentId: "proxmox",
      os: {
        family: "linux",
        name: "Ubuntu",
        version: "24.04",
        kernel: "6.8.0",
      },
      arch: "x86_64",
      addresses: [
        { iface: "ztabc", ip: SAMPLE_IPS.serverbox, network: "zerotier" },
        { iface: "ens18", ip: LAN(20), network: "lan" },
      ],
      monitored: agent(9),
      ...seen(s(12)),
      bootedAt: ago(h(30)),
      latest: {
        cpuPct: 41,
        load1: 1.4,
        mem: { used: gib(11), total: gib(16) },
        disks: [
          { mount: "/", used: gib(18), total: gib(62) },
          { mount: "/srv", used: gib(140), total: gib(250) },
        ],
        gpus: [
          {
            name: "RTX 2060",
            utilPct: 64,
            mem: { used: gib(4.5), total: gib(6) },
          },
        ],
      },
    },
    {
      id: "hub",
      name: "Syncthing hub",
      kind: "container",
      parentId: "proxmox",
      os: { family: "linux", name: "Debian", version: "12" },
      arch: "x86_64",
      addresses: [{ iface: "ztdef", ip: SAMPLE_IPS.hub, network: "zerotier" }],
      monitored: agent(9),
      ...seen(h(3)),
      bootedAt: ago(d(20)),
      latest: {
        cpuPct: 2,
        mem: { used: gib(0.4), total: gib(1) },
        disks: [{ mount: "/", used: gib(30), total: gib(100) }],
      },
    },
    {
      id: "msi",
      name: "djs-msi",
      kind: "laptop",
      parentId: null,
      os: {
        family: "linux",
        name: "Ubuntu",
        version: "24.04",
        kernel: "6.8.0",
      },
      arch: "x86_64",
      addresses: [
        { iface: "ztghi", ip: SAMPLE_IPS.msi, network: "zerotier" },
        { iface: "wlp2s0", ip: LAN(30), network: "lan" },
      ],
      monitored: agent(7),
      ...seen(s(20)),
      bootedAt: ago(d(3)),
      latest: {
        cpuPct: 7,
        load1: 0.3,
        mem: { used: gib(3.1), total: gib(16) },
        disks: [
          { mount: "/", used: gib(160), total: gib(225) },
          { mount: "/mnt/backup", used: gib(460), total: gib(500) },
        ],
      },
    },
    {
      id: "win11",
      name: "djs-win11",
      kind: "workstation",
      parentId: null,
      os: { family: "windows", name: "Windows", version: "11" },
      arch: "x86_64",
      addresses: [{ iface: "Ethernet", ip: SAMPLE_IPS.win11, network: "lan" }],
      monitored: null,
      lastSeenAt: null,
      reportedAt: null,
      bootedAt: null,
      latest: null,
    },
  ];

  const probe = (msAgo: number) => ({
    checkedAt: ago(msAgo + s(1)),
    receivedAt: ago(msAgo),
  });

  const links: Link[] = [
    {
      fromHostId: "mac",
      toHostId: "serverbox",
      network: "zerotier",
      latencyMs: 12,
      jitterMs: 2,
      lossPct: 0,
      ...probe(s(20)),
    },
    {
      fromHostId: "serverbox",
      toHostId: "mac",
      network: "zerotier",
      latencyMs: 13,
      jitterMs: 2,
      lossPct: 0,
      ...probe(s(25)),
    },
    {
      fromHostId: "mac",
      toHostId: "msi",
      network: "zerotier",
      latencyMs: 41,
      jitterMs: 8,
      lossPct: 3,
      ...probe(s(20)),
    },
    {
      fromHostId: "msi",
      toHostId: "serverbox",
      network: "zerotier",
      latencyMs: 9,
      jitterMs: 1,
      lossPct: 0,
      ...probe(s(30)),
    },
    {
      fromHostId: "serverbox",
      toHostId: "hub",
      network: "zerotier",
      latencyMs: null,
      jitterMs: null,
      lossPct: 100,
      ...probe(s(25)),
    },
  ];

  const checks: ServiceCheck[] = [
    {
      id: "mac-penumbra",
      fromHostId: "mac",
      name: "Penumbra (serverbox)",
      kind: "http",
      target: `http://${SAMPLE_IPS.serverbox}:8787/health`,
      up: true,
      latencyMs: 35,
      detail: null,
      ...probe(s(20)),
    },
    {
      id: "serverbox-msi-ssh",
      fromHostId: "serverbox",
      name: "SSH (msi)",
      kind: "tcp",
      target: `${SAMPLE_IPS.msi}:22`,
      up: true,
      latencyMs: 10,
      detail: null,
      ...probe(s(25)),
    },
    {
      id: "mac-msi-penumbra",
      fromHostId: "mac",
      name: "Penumbra (msi)",
      kind: "http",
      target: `http://${SAMPLE_IPS.msi}:8787/health`,
      up: false,
      latencyMs: null,
      detail: "connection refused",
      ...probe(s(20)),
    },
  ];

  const event = (
    e: Omit<FleetEvent, "at" | "receivedAt" | "acknowledgedAt">,
    msAgo: number,
    acknowledged = false,
  ): FleetEvent => ({
    ...e,
    at: ago(msAgo + s(1)),
    receivedAt: ago(msAgo),
    acknowledgedAt: acknowledged ? ago(msAgo - m(5)) : null,
  });

  const events: FleetEvent[] = [
    event(
      {
        id: "e6",
        hostId: "mac",
        kind: "service_down",
        severity: "warn",
        summary: "Penumbra on msi is not answering",
        detail: { check: "mac-msi-penumbra", error: "connection refused" },
      },
      m(4),
    ),
    event(
      {
        id: "e5",
        hostId: "mac",
        kind: "link_degraded",
        severity: "warn",
        summary: "MacBook Air to djs-msi: 3% loss, 41 ms",
        detail: { toHostId: "msi", lossPct: 3, latencyMs: 41 },
      },
      m(18),
    ),
    event(
      {
        id: "e4",
        hostId: "msi",
        kind: "disk_threshold",
        severity: "critical",
        summary: "/mnt/backup is 92% full",
        detail: { mount: "/mnt/backup", pct: 92 },
      },
      h(1),
    ),
    event(
      {
        id: "e3",
        hostId: "hub",
        kind: "offline",
        severity: "warn",
        summary: "Syncthing hub stopped reporting",
        detail: {},
      },
      h(3) - m(10),
    ),
    event(
      {
        id: "e2",
        hostId: "msi",
        kind: "new_lan_host",
        severity: "info",
        summary: "New device on the LAN: 192.168.50.77",
        detail: { ip: LAN(77), vendor: "Espressif" },
      },
      h(9),
    ),
    event(
      {
        id: "e1",
        hostId: "serverbox",
        kind: "reboot",
        severity: "info",
        summary: "serverbox rebooted",
        detail: {},
      },
      h(30),
      true,
    ),
  ];

  return {
    generatedAt: new Date(now).toISOString(),
    hosts,
    links,
    checks,
    events,
  };
}

/** Client tokens as `/auth/devices` would list them, to nest under hosts. */
export function sampleClients(now: number): Device[] {
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const client = (
    id: string,
    label: string,
    lastIp: string,
    lastAgent: string,
    lastOrigin: string,
    seenMsAgo: number,
  ): Device => ({
    id,
    label,
    createdAt: ago(30 * 86_400_000),
    lastSeenAt: ago(seenMsAgo),
    revokedAt: null,
    lastIp,
    lastAgent,
    lastOrigin,
  });
  const macAgent =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  return [
    client(
      "c-mac-app",
      "Mac desktop",
      SAMPLE_IPS.mac,
      macAgent,
      "tauri://localhost",
      10_000,
    ),
    client(
      "c-mac-chrome",
      "Mac Chrome",
      SAMPLE_IPS.mac,
      `${macAgent} Chrome/131.0.0.0 Safari/537.36`,
      "http://localhost:5173",
      60_000,
    ),
    client(
      "c-msi-app",
      "MSI desktop",
      SAMPLE_IPS.msi,
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)",
      "tauri://localhost",
      20_000,
    ),
    client(
      "c-phone",
      "Phone",
      SAMPLE_IPS.phone,
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1",
      "https://penumbra.example",
      2 * 3_600_000,
    ),
  ];
}
