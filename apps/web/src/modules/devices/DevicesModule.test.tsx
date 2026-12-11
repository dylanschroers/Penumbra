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
    await click(tab("Network"));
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

  it("keeps the sample, labelled, when the server has no Umbra", async () => {
    await mount(
      <DevicesProvider>
        <DevicesExpanded />
      </DevicesProvider>,
    );
    expect(container.textContent).toContain("Sample fleet");
  });
});
