import { execFileSync } from "node:child_process";
import type { IssuedDevice } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import {
  startServer,
  syncRow,
  type TestServer,
  targetCommand,
  temporaryDbPath,
} from "./harness";

// The Rust server gates every route but /health and records where each device
// connects from. Node leaves sync and /auth/context open, so this suite skips
// a server without /compute/runtime.

const REMOTE = { "x-forwarded-for": "203.0.113.9" };
const TRUST = { PENUMBRA_TRUST_PROXY: "1" };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const probe = await startServer();
const supported =
  (await probe.request("GET", "/compute/runtime")).status !== 404;
await probe.stop();

interface Listed {
  id: string;
  label: string;
  lastSeenAt: string | null;
  lastIp: string | null;
  lastAgent: string | null;
  lastOrigin: string | null;
  current: boolean;
}

async function enrol(server: TestServer, label = "Phone") {
  const response = await server.request("POST", "/auth/devices", {
    json: { label },
  });
  expect(response.status).toBe(201);
  return response.json<IssuedDevice>();
}

const row = () => syncRow({ updatedAt: "2026-02-01T00:00:00.000Z" });

describe.skipIf(!supported)("access: every route but /health", () => {
  it("refuses a remote caller everywhere except /health", async () => {
    const server = await startServer({ env: TRUST });
    expect(
      (await server.request("GET", "/health", { headers: REMOTE })).status,
    ).toBe(200);
    const routes: [string, string, unknown?][] = [
      ["GET", "/sync/tasks?since=0"],
      ["POST", "/sync/tasks", { rows: [row()] }],
      ["GET", "/auth/context"],
      ["GET", "/auth/devices"],
      ["GET", "/agent/status"],
      ["GET", "/compute/runtime"],
    ];
    for (const [method, path, json] of routes) {
      const response = await server.request(method, path, {
        headers: REMOTE,
        json,
      });
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    const pulled = await server.request("GET", "/sync/tasks?since=0");
    expect(pulled.json<{ rows: unknown[] }>().rows).toEqual([]);
  });

  it("refuses an invalid token before reading a push", async () => {
    const server = await startServer({ env: TRUST });
    const response = await server.request("POST", "/sync/tasks", {
      headers: { ...REMOTE, ...bearer("pen_nope") },
      json: { rows: "not rows" },
    });
    expect(response.status).toBe(401);
  });

  it("syncs for a remote device with a token", async () => {
    const server = await startServer({ env: TRUST });
    const { token } = await enrol(server);
    const headers = { ...REMOTE, ...bearer(token) };
    const pushed = await server.request("POST", "/sync/tasks", {
      headers,
      json: { rows: [row()] },
    });
    expect(pushed.status).toBe(200);
    const pulled = await server.request("GET", "/sync/tasks?since=0", {
      headers,
    });
    expect(pulled.json<{ rows: unknown[] }>().rows).toHaveLength(1);
  });

  it("asks for the secret on sync when one is set", async () => {
    const server = await startServer({
      env: { PENUMBRA_AGENT_TOKEN: "secret" },
    });
    expect((await server.request("GET", "/sync/tasks?since=0")).status).toBe(
      401,
    );
    expect(
      (
        await server.request("GET", "/sync/tasks?since=0", {
          headers: bearer("secret"),
        })
      ).status,
    ).toBe(200);
  });
});

describe.skipIf(!supported)("access: device details", () => {
  it("records where a device connects from and marks the caller", async () => {
    const server = await startServer({ env: TRUST });
    const mac = await enrol(server, "MacBook");
    const msi = await enrol(server, "MSI");
    await server.request("GET", "/sync/tasks?since=0", {
      headers: {
        ...REMOTE,
        ...bearer(mac.token),
        "user-agent": "Mozilla/5.0 (Macintosh) Penumbra",
        origin: "tauri://localhost",
      },
    });
    const listed = await server.request("GET", "/auth/devices", {
      headers: { "x-forwarded-for": "198.51.100.7", ...bearer(msi.token) },
    });
    const devices = listed.json<Listed[]>();
    expect(devices.find((d) => d.id === mac.device.id)).toMatchObject({
      lastIp: "203.0.113.9",
      lastAgent: "Mozilla/5.0 (Macintosh) Penumbra",
      lastOrigin: "tauri://localhost",
      current: false,
    });
    expect(devices.find((d) => d.id === msi.device.id)).toMatchObject({
      lastIp: "198.51.100.7",
      lastAgent: null,
      lastOrigin: null,
      current: true,
    });

    const context = await server.request("GET", "/auth/context", {
      headers: { ...REMOTE, ...bearer(msi.token) },
    });
    expect(context.json()).toEqual({
      loopback: false,
      requiresToken: false,
      deviceId: msi.device.id,
    });
  });

  it("updates the details as soon as a device moves", async () => {
    const server = await startServer({ env: TRUST });
    const { device, token } = await enrol(server);
    for (const ip of ["203.0.113.9", "198.51.100.7"]) {
      await server.request("GET", "/sync/tasks?since=0", {
        headers: { "x-forwarded-for": ip, ...bearer(token) },
      });
    }
    const devices = (await server.request("GET", "/auth/devices")).json<
      Listed[]
    >();
    expect(devices.find((d) => d.id === device.id)?.lastIp).toBe(
      "198.51.100.7",
    );
  });
});

describe.skipIf(!supported)("access: removing a device record", () => {
  it("removes only a revoked device", async () => {
    const server = await startServer({ env: TRUST });
    const { device, token } = await enrol(server);
    const record = `/auth/devices/${device.id}/record`;
    const remote = { headers: { ...REMOTE, ...bearer(token) } };

    expect((await server.request("DELETE", record, remote)).status).toBe(409);
    expect(
      (await server.request("DELETE", `/auth/devices/${device.id}`)).status,
    ).toBe(204);
    expect((await server.request("DELETE", record, remote)).status).toBe(401);
    expect(
      (await server.request("DELETE", record, { headers: REMOTE })).status,
    ).toBe(403);

    expect((await server.request("DELETE", record)).status).toBe(204);
    const devices = (await server.request("GET", "/auth/devices")).json<
      Listed[]
    >();
    expect(devices.some((d) => d.id === device.id)).toBe(false);
    expect((await server.request("DELETE", record)).status).toBe(404);
  });
});

describe.skipIf(!supported)("access: enrolling from the command line", () => {
  it("issues a token the running server accepts", async () => {
    const dbPath = temporaryDbPath();
    const server = await startServer({ dbPath, env: TRUST });
    const [program, ...args] = targetCommand();
    const token = execFileSync(
      program ?? "",
      [...args, "enroll", "Mac", "mini"],
      {
        env: { PATH: process.env.PATH ?? "", DB_PATH: dbPath },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    expect(token).toMatch(/^pen_[A-Za-z0-9_-]{43}$/);
    const response = await server.request("GET", "/auth/devices", {
      headers: { ...REMOTE, ...bearer(token) },
    });
    expect(response.status).toBe(200);
    expect(response.json<Listed[]>()[0]).toMatchObject({
      label: "Mac mini",
      current: true,
    });
  });

  it("refuses an empty label", () => {
    const [program, ...args] = targetCommand();
    expect(() =>
      execFileSync(program ?? "", [...args, "enroll"], {
        env: { PATH: process.env.PATH ?? "", DB_PATH: temporaryDbPath() },
        stdio: "ignore",
      }),
    ).toThrow();
  });
});
