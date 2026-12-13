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
import { orderEvents } from "./view";

// The fleet is sample data until Umbra serves /umbra/fleet; it is rebuilt
// against the clock so it never goes stale on screen. Acknowledgements last
// until reload. The Clients tab uses the real token list.

const TICK_MS = 15_000;

export type Tab = "overview" | "network" | "events" | "clients";

interface DevicesState {
  tab: Tab;
  setTab: (tab: Tab) => void;
  now: number;
  fleet: Fleet;
  clients: ClientAssignment;
  selected: string | null;
  select: (hostId: string | null) => void;
  acknowledge: (eventId: string) => void;
  tokens: DeviceList;
}

const Context = createContext<DevicesState | null>(null);

export function DevicesProvider({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<Tab>("overview");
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

  const fleet = useMemo(() => {
    const base = sampleFleet(now);
    const events = base.events.map((e) =>
      acked[e.id] && !e.acknowledgedAt
        ? { ...e, acknowledgedAt: acked[e.id] ?? null }
        : e,
    );
    return { ...base, events: orderEvents(events) };
  }, [now, acked]);

  const clients = useMemo(
    () => assignClients(fleet.hosts, sampleClients(now)),
    [fleet, now],
  );

  const value: DevicesState = {
    tab,
    setTab,
    now,
    fleet,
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
