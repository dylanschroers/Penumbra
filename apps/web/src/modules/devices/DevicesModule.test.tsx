import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DevicesCompact,
  DevicesExpanded,
  DevicesProvider,
} from "./DevicesModule";
import { sampleFleet } from "./sample";

const tokens = vi.hoisted(() => ({
  access: "ok" as const,
  context: { loopback: true, requiresToken: false },
  devices: [
    {
      id: "t1",
      label: "Real laptop token",
      createdAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: null,
      revokedAt: null,
    },
  ],
  error: null,
  busy: false,
  minted: null,
  refresh: vi.fn(),
  mint: vi.fn(),
  revoke: vi.fn(),
  forget: vi.fn(),
  dismissMinted: vi.fn(),
}));

vi.mock("./useDeviceList", () => ({ useDeviceList: () => tokens }));
const server = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
    }
  }
  return { ApiError, api: vi.fn() };
});

vi.mock("../../api", () => ({
  getServerUrl: () => "http://server",
  ApiError: server.ApiError,
  api: server.api,
}));

const hosts = sampleFleet(Date.now()).hosts;

let container: HTMLDivElement;
let root: Root;

const mount = async (ui: ReactNode) => {
  await act(async () => {
    root.render(ui);
  });
};

const tab = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
    b.textContent?.startsWith(name),
  );

const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

beforeEach(() => {
  server.api.mockRejectedValue(new server.ApiError("Route not found", 404));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Devices split view", () => {
  it("shows a card per host, with the Mac's clients nested on it", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    await click(tab("Hosts"));
    expect(container.querySelectorAll(".fl__host")).toHaveLength(hosts.length);
    const mac = container.querySelector(
      '[aria-label="Clients on MacBook Air"]',
    );
    expect(mac?.textContent).toContain("Mac desktop");
    expect(mac?.textContent).toContain("Mac Chrome");
    expect(container.textContent).toContain("No Umbra agent on this host.");
    expect(container.textContent).toContain("Sample fleet");
  });

  it("draws a map node per host, and selecting one filters the link table", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    await click(tab("Links"));
    const nodes = container.querySelectorAll(".fl__map-node");
    expect(nodes).toHaveLength(hosts.length);
    const rows = () =>
      container.querySelectorAll(".fl__table:first-of-type tbody tr").length;
    const all = rows();

    await click(container.querySelector('[aria-label^="Syncthing hub"]'));
    expect(rows()).toBeLessThan(all);
    expect(container.textContent).toContain("Showing Syncthing hub only");
  });

  it("acknowledging in the expanded view updates the dock summary", async () => {
    await mount(
      <DevicesProvider>
        <DevicesCompact />
        <DevicesExpanded />
      </DevicesProvider>,
    );
    await click(tab("Events"));
    const count = () =>
      tab("Events")?.querySelector(".fl__tab-count")?.textContent;
    expect(count()).toBe("5");
    const glance = () =>
      container.querySelector(".fl__glance-event")?.textContent ?? "";
    const first = container.querySelector(".fl__event-summary")?.textContent;
    expect(glance()).toContain(first);

    await click(container.querySelector(".fl__ack"));
    expect(count()).toBe("4");
    expect(glance()).not.toContain(first);
  });

  it("keeps the real token list and its controls on the Clients tab", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    await click(tab("Clients"));
    expect(container.textContent).toContain("Real laptop token");
    expect(container.textContent).toContain("Add device");
    expect(container.textContent).not.toContain("Sample fleet");
  });

  it("draws the server's fleet when it has Umbra, with the real tokens", async () => {
    const live = sampleFleet(Date.now());
    const only = live.hosts[0];
    if (!only) throw new Error("sample has hosts");
    server.api.mockResolvedValue({
      ...live,
      hosts: [{ ...only, name: "live-box" }],
      links: [],
      checks: [],
      events: [],
    });
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(server.api).toHaveBeenCalledWith("/umbra/fleet");
    expect(container.textContent).toContain("live-box");
    expect(container.textContent).not.toContain("Sample fleet");
  });

  it("says how to enroll when Umbra has no machines yet", async () => {
    server.api.mockResolvedValue({
      generatedAt: new Date().toISOString(),
      hosts: [],
      links: [],
      checks: [],
      events: [],
    });
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(container.textContent).toContain("No machine reports yet");
  });

  it("keeps the last fleet, marked unreachable, when the server stops answering", async () => {
    vi.useFakeTimers();
    try {
      const live = sampleFleet(Date.now());
      const only = live.hosts[0];
      if (!only) throw new Error("sample has hosts");
      server.api.mockResolvedValue({
        ...live,
        hosts: [{ ...only, name: "live-box" }],
        links: [],
        checks: [],
        events: [],
      });
      await mount(
        <DevicesProvider>
          <DevicesExpanded />
        </DevicesProvider>,
      );
      expect(container.querySelector(".um__source")?.textContent).toBe("live");

      server.api.mockRejectedValue(new TypeError("Load failed"));
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(container.querySelector(".um__source")?.textContent).toBe(
        "unreachable",
      );
      expect(container.textContent).toContain("live-box");
      expect(container.textContent).toContain(
        "Can't reach the server at http://server.",
      );
      expect(container.textContent).toContain("Showing what it last reported");
      expect(container.textContent).not.toContain("No machine reports yet");
      expect(container.textContent).not.toContain("Load failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the server is unreachable, not that it lacks Umbra, when it never answers", async () => {
    server.api.mockRejectedValue(new TypeError("Load failed"));
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(container.querySelector(".um__source")?.textContent).toBe(
      "unreachable",
    );
    expect(container.textContent).toContain("until it answers");
    expect(container.textContent).not.toContain("once this server has Umbra");
  });

  it("makes a code and shows the pinned install command from + Add machine", async () => {
    const live = sampleFleet(Date.now());
    server.api.mockImplementation(async (path: string) =>
      path === "/umbra/codes"
        ? {
            code: "ABCDE-FGHJK",
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            pin: "sha256//pinpinpin=",
            tlsPort: 3443,
          }
        : live,
    );
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    await click(
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent === "+ Add machine",
      ),
    );
    const panel = container.querySelector('[aria-label="Add a machine"]');
    const select = panel?.querySelector("select");
    await act(async () => {
      if (select) select.value = "laptop";
      select?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(
      [...(panel?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "Make code",
      ),
    );
    expect(server.api).toHaveBeenCalledWith("/umbra/codes", {
      method: "POST",
      body: JSON.stringify({ kind: "laptop" }),
    });
    expect(container.querySelector(".um__command")?.textContent).toBe(
      "curl -fsSL https://github.com/dylanschroers/Penumbra/releases/latest/download/umbra-install.sh | sudo sh -s -- --server https://server:3443 --code ABCDE-FGHJK --pin 'sha256//pinpinpin='",
    );
    expect(container.textContent).toContain("works once, for 10 more min");
  });

  it("revokes a monitored machine after a confirm, then reloads the fleet", async () => {
    const live = sampleFleet(Date.now());
    const mac = live.hosts.find((h) => h.monitored);
    if (!mac) throw new Error("sample has a monitored host");
    server.api.mockResolvedValue(live);
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    const node = [...container.querySelectorAll(".um__node")].find((n) =>
      n.textContent?.includes(mac.name),
    );
    await act(async () => {
      node?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      node?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent === label,
      );
    await click(button("Revoke agent"));
    const fleetCalls = () =>
      server.api.mock.calls.filter(([path]) => path === "/umbra/fleet").length;
    const before = fleetCalls();
    await click(button(`Revoke ${mac.name}`));
    expect(server.api).toHaveBeenCalledWith(
      `/umbra/agents/${encodeURIComponent(mac.id)}`,
      { method: "DELETE" },
    );
    expect(fleetCalls()).toBe(before + 1);
    expect(
      container.querySelector(`[aria-label="${mac.name} details"]`),
    ).toBeNull();
  });

  it("offers no add or revoke on the sample fleet", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(container.textContent).not.toContain("+ Add machine");
  });

  it("sizes the map by its box on the page, not the svg's contents", async () => {
    let fire: (() => void) | null = null;
    const observed: Element[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        fire = () =>
          callback(
            [
              {
                contentRect: { width: 8000, height: 9000 },
              } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          );
      }
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const rect = vi
      .spyOn(SVGSVGElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 1000, height: 500 } as DOMRect);
    try {
      await mount(
        <DevicesProvider>
          <DevicesExpanded />
        </DevicesProvider>,
      );
      expect(observed.map((el) => el.className)).toEqual(["um"]);
      await act(async () => fire?.());
      expect(
        container.querySelector(".um__world")?.getAttribute("transform"),
      ).toMatch(/^translate\(500 240\)/);
    } finally {
      rect.mockRestore();
      globalThis.ResizeObserver = original;
    }
  });

  it("keeps the sample, labelled, when the server has no Umbra", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(container.textContent).toContain("Sample fleet");
  });

  it("opens on the Umbra map: every host and the server, with typed lines", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    const nodes = container.querySelectorAll(".um__node");
    expect(nodes).toHaveLength(hosts.length);
    expect(container.querySelector(".um__node--hub")).not.toBeNull();
    for (const kind of ["zerotier", "umbra", "penumbra", "runs-on"]) {
      expect(
        container.querySelector(`.um__edge--${kind}`),
        kind,
      ).not.toBeNull();
    }
  });

  it("opens a machine's details on click and hides a line type from the legend", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    const mac = container.querySelector('.um__node[aria-label^="MacBook Air"]');
    await act(async () => {
      mac?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 5,
          clientY: 5,
        }),
      );
      mac?.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          clientX: 5,
          clientY: 5,
        }),
      );
    });
    const details = container.querySelector(
      '[aria-label="MacBook Air details"]',
    );
    expect(details?.textContent).toContain("Mac desktop");
    expect(details?.querySelector(".um__wire-row--zerotier")).not.toBeNull();

    const key = [...container.querySelectorAll(".um__key")].find((b) =>
      b.textContent?.includes("Umbra reports"),
    );
    await click(key);
    expect(key?.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector(".um__edge--umbra")).toBeNull();
    await click(key);
  });

  it("opens a line's details on click, from the map or a machine's panel", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    const press = async (el: Element | null | undefined) => {
      await act(async () => {
        el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        el?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      });
    };
    await press(container.querySelector(".um__edge--zerotier"));
    const panel = container.querySelector('[aria-label="ZeroTier details"]');
    expect(panel?.querySelector(".um__probe tbody tr")).not.toBeNull();
    expect(container.querySelector(".um__edge--selected")).not.toBeNull();

    await press(
      container.querySelector('.um__node[aria-label^="MacBook Air"]'),
    );
    expect(
      container.querySelector('[aria-label="ZeroTier details"]'),
    ).toBeNull();
    const row = container.querySelector("button.um__wire-row--umbra");
    await click(row);
    const umbra = container.querySelector(
      '[aria-label="Umbra reports details"]',
    );
    expect(umbra?.textContent).toContain("Last report");
  });

  it("brings the fleet back on screen after it is panned out of sight", async () => {
    vi.useFakeTimers();
    const media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as MediaQueryList);
    try {
      await mount(
        <DevicesProvider>
          <DevicesExpanded />
        </DevicesProvider>,
      );
      const svg = container.querySelector("svg.um__plane");
      const world = () =>
        container.querySelector(".um__world")?.getAttribute("transform");
      const fit = world();
      await act(async () => {
        svg?.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -2000,
            ctrlKey: true,
            cancelable: true,
          }),
        );
        for (let i = 0; i < 5; i++) {
          svg?.dispatchEvent(
            new WheelEvent("wheel", {
              deltaX: 4000,
              deltaY: 4000,
              cancelable: true,
            }),
          );
        }
      });
      expect(world()).not.toBe(fit);
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(world()).toBe(fit);
    } finally {
      media.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps the map's messages inside the map", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(container.querySelector(".um__notices")?.textContent).toContain(
      "Sample fleet",
    );
    expect(container.querySelector(".fl > .fl__sample")).toBeNull();
  });
});
