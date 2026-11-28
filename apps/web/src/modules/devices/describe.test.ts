import type { Device } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import { ago, client, presence } from "./describe";

const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

function device(overrides: Partial<Device> = {}): Device {
  return {
    id: "d",
    label: "MacBook",
    createdAt: at(10_000),
    lastSeenAt: null,
    revokedAt: null,
    ...overrides,
  };
}

describe("presence", () => {
  it("follows the last sighting", () => {
    expect(presence(device(), NOW)).toBe("never");
    expect(presence(device({ lastSeenAt: at(0.5) }), NOW)).toBe("online");
    expect(presence(device({ lastSeenAt: at(1) }), NOW)).toBe("idle");
    expect(presence(device({ lastSeenAt: at(30) }), NOW)).toBe("idle");
    expect(presence(device({ lastSeenAt: at(60 * 25) }), NOW)).toBe("offline");
    expect(presence(device({ lastSeenAt: at(1), revokedAt: at(0) }), NOW)).toBe(
      "revoked",
    );
  });
});

describe("client", () => {
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const chromeLinux =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  it("names the desktop app by its origin", () => {
    expect(
      client(device({ lastAgent: mac, lastOrigin: "tauri://localhost" })),
    ).toBe("Desktop app on macOS");
    expect(
      client(device({ lastAgent: "x", lastOrigin: "http://tauri.localhost" })),
    ).toBe("Desktop app");
  });

  it("names a browser and system", () => {
    expect(
      client(
        device({ lastAgent: chromeLinux, lastOrigin: "http://localhost:5173" }),
      ),
    ).toBe("Chrome on Linux");
    expect(client(device({ lastAgent: "curl/8.5.0" }))).toBe("curl");
  });

  it("has nothing to say before a sighting", () => {
    expect(client(device())).toBeNull();
  });
});

describe("ago", () => {
  it("rounds down to the largest unit", () => {
    expect(ago(null, NOW)).toBe("never");
    expect(ago(at(0), NOW)).toBe("just now");
    expect(ago(at(5), NOW)).toBe("5m ago");
    expect(ago(at(125), NOW)).toBe("2h ago");
    expect(ago(at(60 * 50), NOW)).toBe("2d ago");
  });
});
