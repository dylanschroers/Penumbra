import {
  assignClients,
  checkState,
  device,
  diskPressure,
  fleet,
  hostPresence,
  linkHealth,
} from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import { sampleClients, sampleFleet } from "./sample";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const sample = sampleFleet(NOW);

describe("sample fleet", () => {
  it("parses against the fleet contract", () => {
    const parsed = fleet.safeParse(sample);
    expect(parsed.success ? null : parsed.error.issues).toBeNull();
    for (const c of sampleClients(NOW)) {
      expect(device.safeParse(c).success).toBe(true);
    }
  });

  it("only references hosts that exist", () => {
    const ids = new Set(sample.hosts.map((h) => h.id));
    expect(ids.size).toBe(sample.hosts.length);
    const refs = [
      ...sample.hosts.flatMap((h) => (h.parentId ? [h.parentId] : [])),
      ...sample.links.flatMap((l) => [l.fromHostId, l.toHostId]),
      ...sample.checks.map((c) => c.fromHostId),
      ...sample.events.map((e) => e.hostId),
    ];
    expect(refs.filter((r) => !ids.has(r))).toEqual([]);
  });

  it("lists events newest first with unacknowledged ones ahead", () => {
    const open = sample.events.filter((e) => !e.acknowledgedAt);
    expect(sample.events.slice(0, open.length)).toEqual(open);
    const times = open.map((e) => Date.parse(e.receivedAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it("shows every state the view must draw", () => {
    const presences = sample.hosts.map((h) => hostPresence(h, NOW));
    expect(presences).toEqual(
      expect.arrayContaining(["online", "offline", "unmonitored"]),
    );
    expect(sample.hosts.map((h) => diskPressure(h.latest)?.severity)).toContain(
      "critical",
    );
    expect(sample.links.map((l) => linkHealth(l, NOW))).toEqual(
      expect.arrayContaining(["good", "degraded", "down"]),
    );
    expect(sample.checks.map((c) => checkState(c, NOW))).toEqual(
      expect.arrayContaining(["up", "down"]),
    );
    expect(sample.hosts.some((h) => h.parentId)).toBe(true);
  });

  it("nests the Mac's clients under the Mac and leaves the phone out", () => {
    const { byHost, unassigned } = assignClients(
      sample.hosts,
      sampleClients(NOW),
    );
    expect(byHost.get("mac")?.map((d) => d.id)).toEqual([
      "c-mac-app",
      "c-mac-chrome",
    ]);
    expect(byHost.get("msi")?.map((d) => d.id)).toEqual(["c-msi-app"]);
    expect(unassigned.map((d) => d.id)).toEqual(["c-phone"]);
  });

  it("is the same fleet whenever it is built for the same time", () => {
    expect(sampleFleet(NOW)).toEqual(sample);
  });
});
