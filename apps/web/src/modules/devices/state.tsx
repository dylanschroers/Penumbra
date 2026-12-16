import {
  assignClients,
  type ClientAssignment,
  type Fleet,
} from "@penumbra/shared";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { sampleClients, sampleFleet } from "./sample";
import { type DeviceList, useDeviceList } from "./useDeviceList";
import { type FleetReach, type FleetSource, useFleet } from "./useFleet";
import { orderEvents } from "./view";

// The fleet comes from /umbra/fleet. A server without Umbra gets the sample
// fleet, rebuilt against the clock so it never goes stale on screen, and
// labelled as such. Acknowledgements last until reload.

const TICK_MS = 15_000;

export type Tab = "map" | "overview" | "network" | "events" | "clients";

interface DevicesState {
  tab: Tab;
  setTab: (tab: Tab) => void;
  now: number;
  fleet: Fleet;
  source: FleetSource;
  /** The last poll failed; `fleet` is what was there before. */
  fleetError: string | null;
  reach: FleetReach;
  /** When the server last answered with a fleet. */
  reachedAt: number | null;
  /** Polls the fleet now instead of at the next tick. */
  refreshFleet: () => void;
  clients: ClientAssignment;
  selected: string | null;
  select: (hostId: string | null) => void;
  acknowledge: (eventId: string) => void;
  tokens: DeviceList;
}

const Context = createContext<DevicesState | null>(null);

export function DevicesProvider({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<Tab>("map");
  const [now, setNow] = useState(() => Date.now());
  const [selected, select] = useState<string | null>(null);
  const [acked, setAcked] = useState<Record<string, string>>({});
  const tokens = useDeviceList();

  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

  const [poll, setPoll] = useState(0);
  const feed = useFleet(now, poll);
  const fleet = useMemo(() => {
    const base = feed.live ?? sampleFleet(now);
    const events = base.events.map((e) =>
      acked[e.id] && !e.acknowledgedAt
        ? { ...e, acknowledgedAt: acked[e.id] ?? null }
        : e,
    );
    return { ...base, events: orderEvents(events) };
  }, [now, acked, feed.live]);

  const live = feed.source === "live";
  const clients = useMemo(
    () =>
      assignClients(fleet.hosts, live ? tokens.devices : sampleClients(now)),
    [fleet, now, live, tokens.devices],
  );

  const value: DevicesState = {
    tab,
    setTab,
    now,
    fleet,
    source: feed.source,
    fleetError: feed.error,
    reach: feed.reach,
    reachedAt: feed.reachedAt,
    refreshFleet: () => setPoll((n) => n + 1),
    clients,
    selected,
    select,
    acknowledge: (id) =>
      setAcked((prev) => ({ ...prev, [id]: new Date().toISOString() })),
    tokens,
  };

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useDevicesState(): DevicesState {
  const state = useContext(Context);
  if (!state) throw new Error("useDevicesState outside DevicesProvider");
  return state;
}
