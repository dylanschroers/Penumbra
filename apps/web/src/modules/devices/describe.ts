import type { Device } from "@penumbra/shared";

// Turns a device's recorded details into what the Devices module shows.

/** A running client syncs every 15 s and is recorded at least once a minute. */
export const ONLINE_MS = 2 * 60_000;
const IDLE_MS = 24 * 60 * 60_000;

export type Presence = "online" | "idle" | "offline" | "never" | "revoked";

export function presence(device: Device, now = Date.now()): Presence {
  if (device.revokedAt) return "revoked";
  if (!device.lastSeenAt) return "never";
  const age = now - Date.parse(device.lastSeenAt);
  if (age < ONLINE_MS) return "online";
  if (age < IDLE_MS) return "idle";
  return "offline";
}

function system(agent: string): string | null {
  if (/iPhone|iPad|iOS/.test(agent)) return "iOS";
  if (/Android/.test(agent)) return "Android";
  if (/Mac OS X|Macintosh/.test(agent)) return "macOS";
  if (/Windows/.test(agent)) return "Windows";
  if (/CrOS/.test(agent)) return "ChromeOS";
  if (/Linux|X11/.test(agent)) return "Linux";
  return null;
}

function browser(agent: string): string | null {
  if (/Edg\//.test(agent)) return "Edge";
  if (/Firefox\//.test(agent)) return "Firefox";
  if (/Chrome\//.test(agent)) return "Chrome";
  if (/Safari\//.test(agent)) return "Safari";
  if (/^curl\//.test(agent)) return "curl";
  return null;
}

/** "Desktop app on macOS", "Chrome on Linux", or null with nothing recorded. */
export function client(device: Device): string | null {
  const agent = device.lastAgent ?? "";
  const origin = device.lastOrigin ?? "";
  const os = system(agent);
  const desktop = /^tauri:|tauri\.localhost/.test(origin);
  const app = desktop ? "Desktop app" : browser(agent);
  if (!app && !os) return agent ? agent.slice(0, 40) : null;
  if (!app) return os;
  return os ? `${app} on ${os}` : app;
}

export function ago(at: string | null, now = Date.now()): string {
  if (!at) return "never";
  const mins = Math.floor((now - Date.parse(at)) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
