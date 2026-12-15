import type { Device } from "@penumbra/shared";
import { type FormEvent, useState } from "react";
import { getServerUrl } from "../../api";
import { ago, client, type Presence, presence } from "./describe";
import { EventsView } from "./EventsView";
import { MapView } from "./MapView";
import { NetworkView } from "./NetworkView";
import { FleetGlance, OverviewView } from "./OverviewView";
import { type Tab, useDevicesState } from "./state";
import { NoAgentsNote, SampleNote } from "./ui";
import type { DeviceList } from "./useDeviceList";
import "./devices.css";

export { DevicesProvider } from "./state";

const PRESENCE_LABEL: Record<Presence, string> = {
  online: "online",
  idle: "idle",
  offline: "offline",
  never: "never connected",
  revoked: "revoked",
};

function DeviceCard({ device, list }: { device: Device; list: DeviceList }) {
  const [arming, setArming] = useState(false);
  const state = presence(device);
  const described = client(device);
  return (
    <li
      className={`dm__device dm__device--${state}`}
      aria-label={`${device.label}, ${PRESENCE_LABEL[state]}`}
    >
      <div className="dm__head">
        <span className={`dm__dot dm__dot--${state}`} aria-hidden="true" />
        <span className="dm__name">{device.label}</span>
        {device.current && <span className="dm__chip">this device</span>}
        <span className="dm__state">{PRESENCE_LABEL[state]}</span>
      </div>
      <dl className="dm__details">
        <dt>Last seen</dt>
        <dd title={device.lastSeenAt ?? undefined}>{ago(device.lastSeenAt)}</dd>
        <dt>Client</dt>
        <dd>{described ?? "unknown"}</dd>
        <dt>Address</dt>
        <dd>{device.lastIp ?? "unknown"}</dd>
        <dt>Enrolled</dt>
        <dd title={device.createdAt}>
          {new Date(device.createdAt).toLocaleDateString()}
        </dd>
        {device.revokedAt && (
          <>
            <dt>Revoked</dt>
            <dd title={device.revokedAt}>{ago(device.revokedAt)}</dd>
          </>
        )}
      </dl>
      <button
        type="button"
        className="dm__revoke"
        disabled={list.busy}
        onBlur={() => setArming(false)}
        onClick={() => {
          setArming(!arming);
          if (!arming) return;
          if (device.revokedAt) void list.forget(device.id);
          else void list.revoke(device.id);
        }}
      >
        {device.revokedAt
          ? arming
            ? "Confirm remove"
            : "Remove"
          : arming
            ? device.current
              ? "Confirm: this signs this device out"
              : "Confirm revoke"
            : "Revoke"}
      </button>
    </li>
  );
}

function AddDevice({ list }: { list: DeviceList }) {
  const [label, setLabel] = useState("");
  const [copied, setCopied] = useState(false);

  function add(event: FormEvent) {
    event.preventDefault();
    const trimmed = label.trim();
    if (!trimmed) return;
    setCopied(false);
    void list.mint(trimmed).then(() => setLabel(""));
  }

  return (
    <section className="dm__add">
      <form className="dm__add-form" onSubmit={add}>
        <input
          aria-label="New device name"
          placeholder="Name the new device, e.g. MSI laptop"
          maxLength={80}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button type="submit" disabled={list.busy || !label.trim()}>
          Add device
        </button>
      </form>
      {list.minted && (
        <div className="dm__minted" role="status">
          <p>
            Token for <strong>{list.minted.device.label}</strong>. Paste it into
            that device's server menu with this server's address. It is shown
            only once.
          </p>
          <code className="dm__token">{list.minted.token}</code>
          <div className="dm__minted-actions">
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(list.minted?.token ?? "")
                  .then(() => setCopied(true))
                  .catch(() => {})
              }
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" onClick={list.dismissMinted}>
              Done
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Every client holding a token for this server: who is online, from where, on
 * what, and controls to add or revoke one. Any enrolled client can manage the
 * rest.
 */
function ClientsView() {
  const list = useDevicesState().tokens;
  const [showRevoked, setShowRevoked] = useState(false);
  const active = list.devices.filter((d) => !d.revokedAt);
  const revoked = list.devices.filter((d) => d.revokedAt);
  const shown = showRevoked ? list.devices : active;
  const online = active.filter((d) => presence(d) === "online").length;

  return (
    <div className="dm">
      <header className="dm__summary">
        <span className="dm__server" title={getServerUrl()}>
          {getServerUrl()}
        </span>
        {list.access === "ok" && (
          <span className="dm__counts">
            {online} online · {active.length} enrolled
          </span>
        )}
      </header>

      {list.access === "loading" && <p className="dm__note">Loading…</p>}

      {list.access === "unreachable" && (
        <p className="dm__note">
          The server is not answering ({list.error}). Device status shows once
          it is back.
        </p>
      )}

      {list.access === "refused" && (
        <div className="dm__note">
          <p>
            This device has no access token for this server, so it cannot sync
            or see the other devices.
          </p>
          <p>
            Add it from a device that is already enrolled (Devices, then Add
            device), or on the server machine run:
          </p>
          <code className="dm__token">
            penumbra-server enroll "this device's name"
          </code>
          <p>
            In Docker, prefix it with{" "}
            <code>docker exec &lt;server container&gt;</code>. Paste the token
            into the server menu at the top right.
          </p>
        </div>
      )}

      {list.access === "ok" && (
        <>
          <ul className="dm__list">
            {shown.map((device) => (
              <DeviceCard key={device.id} device={device} list={list} />
            ))}
          </ul>
          {revoked.length > 0 && (
            <button
              type="button"
              className="dm__toggle"
              aria-pressed={showRevoked}
              onClick={() => setShowRevoked((s) => !s)}
            >
              {showRevoked
                ? `Hide ${revoked.length} revoked`
                : `Show ${revoked.length} revoked`}
            </button>
          )}
          {active.length === 0 && revoked.length === 0 && (
            <p className="dm__note">
              No devices yet. This one reaches the server through loopback or
              the shared secret; add a device to give it a token of its own.
            </p>
          )}
          <AddDevice list={list} />
        </>
      )}

      {list.access === "ok" && list.error && (
        <p className="dm__error">{list.error}</p>
      )}
    </div>
  );
}

const TABS: { id: Tab; label: string }[] = [
  { id: "map", label: "Map" },
  { id: "overview", label: "Hosts" },
  { id: "network", label: "Links" },
  { id: "events", label: "Events" },
  { id: "clients", label: "Clients" },
];

export function DevicesCompact() {
  return (
    <div className="fl fl--compact">
      <FleetGlance />
    </div>
  );
}

export function DevicesExpanded() {
  const { tab, setTab, fleet, source, fleetError, reach } = useDevicesState();
  const open = fleet.events.filter((e) => !e.acknowledgedAt).length;
  return (
    <div className={`fl${tab === "map" ? " fl--fill" : ""}`}>
      <div className="fl__tabs" role="tablist" aria-label="Umbra">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className="fl__tab"
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === "events" && open > 0 && (
              <span className="fl__tab-count">{open}</span>
            )}
          </button>
        ))}
      </div>
      <div className="fl__panel" role="tabpanel">
        {tab === "map" && <MapView />}
        {tab === "overview" && <OverviewView />}
        {tab === "network" && <NetworkView />}
        {tab === "events" && <EventsView />}
        {tab === "clients" && <ClientsView />}
      </div>
      {tab !== "clients" &&
        tab !== "map" &&
        source === "sample" &&
        reach === "ok" && <SampleNote />}
      {tab !== "clients" &&
        tab !== "map" &&
        source === "live" &&
        reach === "ok" &&
        fleet.hosts.length === 0 && <NoAgentsNote />}
      {fleetError && tab !== "map" && (
        <p className="fl__sample" role="alert">
          Couldn't refresh the fleet: {fleetError}
        </p>
      )}
    </div>
  );
}
