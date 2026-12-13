import {
  DISK_CRITICAL_PCT,
  DISK_WARN_PCT,
  diskPressure,
  type Host,
  hostPresence,
  type Severity,
  uptimeMs,
  usagePct,
  worstSeverity,
} from "@penumbra/shared";
import { client } from "./describe";
import { useDevicesState } from "./state";
import { Dot, Meter, PRESENCE_LABEL, SeverityBadge } from "./ui";
import { bytes, duration, summarize } from "./view";

const level = (pct: number): Severity =>
  pct >= DISK_CRITICAL_PCT
    ? "critical"
    : pct >= DISK_WARN_PCT
      ? "warn"
      : "info";

export function HostCard({ host }: { host: Host }) {
  const { now, fleet, clients, selected, select } = useDevicesState();
  const state = hostPresence(host, now);
  const up = uptimeMs(host, now);
  const r = host.latest;
  const parent = fleet.hosts.find((h) => h.id === host.parentId);
  const open = fleet.events.filter((e) => e.hostId === host.id);
  const worst = worstSeverity(open);
  const mine = clients.byHost.get(host.id) ?? [];
  const isSelected = selected === host.id;

  return (
    <li
      className={`fl__host fl__host--${state}${isSelected ? " fl__host--selected" : ""}`}
    >
      <button
        type="button"
        className="fl__host-head"
        aria-pressed={isSelected}
        onClick={() => select(isSelected ? null : host.id)}
      >
        <Dot state={state} />
        <span className="fl__host-name">{host.name}</span>
        {worst && <SeverityBadge severity={worst} />}
        <span className="fl__host-state">{PRESENCE_LABEL[state]}</span>
      </button>
      <p className="fl__host-sub">
        {host.os.name} {host.os.version} · {host.kind}
        {parent && ` on ${parent.name}`}
        {up !== null && ` · up ${duration(up)}`}
      </p>
      {r && state !== "offline" ? (
        <div className="fl__meters">
          <Meter label="CPU" pct={r.cpuPct} text={`${Math.round(r.cpuPct)}%`} />
          <Meter
            label="Memory"
            pct={usagePct(r.mem.used, r.mem.total)}
            text={`${bytes(r.mem.used)} / ${bytes(r.mem.total)}`}
          />
          {r.disks.map((d) => {
            const pct = usagePct(d.used, d.total);
            return (
              <Meter
                key={d.mount}
                label={d.mount}
                pct={pct}
                level={level(pct)}
                text={`${Math.round(pct)}% of ${bytes(d.total)}`}
              />
            );
          })}
          {r.gpus?.map((g) => (
            <Meter
              key={g.name}
              label={g.name}
              pct={g.utilPct ?? 0}
              text={
                g.mem
                  ? `${g.utilPct ?? "?"}% · ${bytes(g.mem.used)} / ${bytes(g.mem.total)}`
                  : `${g.utilPct ?? "?"}%`
              }
            />
          ))}
        </div>
      ) : (
        <p className="fl__host-empty">
          {state === "unmonitored"
            ? "No Umbra agent on this host."
            : `No report since ${host.lastSeenAt ? new Date(host.lastSeenAt).toLocaleString() : "enrolment"}.`}
        </p>
      )}
      {mine.length > 0 && (
        <ul className="fl__clients" aria-label={`Clients on ${host.name}`}>
          {mine.map((d) => (
            <li key={d.id} className="fl__client">
              {d.label}
              <span className="fl__client-kind">{client(d) ?? ""}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function OverviewView() {
  const { fleet } = useDevicesState();
  return (
    <ul className="fl__hosts">
      {fleet.hosts.map((h) => (
        <HostCard key={h.id} host={h} />
      ))}
    </ul>
  );
}

/** The dock card: fleet health at a glance. */
export function FleetGlance() {
  const { fleet, now } = useDevicesState();
  const s = summarize(fleet, now);
  const top = fleet.events.find((e) => !e.acknowledgedAt);
  return (
    <div className="fl__glance">
      <p className="fl__counts">
        <span>
          <Dot state="online" /> {s.counts.online} online
        </span>
        {s.counts.stale > 0 && (
          <span>
            <Dot state="stale" /> {s.counts.stale} late
          </span>
        )}
        {s.counts.offline > 0 && (
          <span>
            <Dot state="offline" /> {s.counts.offline} offline
          </span>
        )}
      </p>
      <ul className="fl__glance-hosts">
        {fleet.hosts
          .filter((h) => h.monitored)
          .map((h) => {
            const state = hostPresence(h, now);
            const disk = diskPressure(h.latest);
            return (
              <li key={h.id}>
                <Dot state={state} />
                <span className="fl__glance-name">{h.name}</span>
                <span
                  className={`fl__glance-stat fl__glance-stat--${disk?.severity ?? "info"}`}
                >
                  {state === "offline" || !h.latest
                    ? PRESENCE_LABEL[state]
                    : `cpu ${Math.round(h.latest.cpuPct)}%${disk ? ` · disk ${Math.round(disk.pct)}%` : ""}`}
                </span>
              </li>
            );
          })}
      </ul>
      {top && (
        <p className="fl__glance-event">
          <SeverityBadge severity={top.severity} /> {top.summary}
          {s.openEvents > 1 && (
            <span className="fl__glance-more"> +{s.openEvents - 1} more</span>
          )}
        </p>
      )}
    </div>
  );
}
