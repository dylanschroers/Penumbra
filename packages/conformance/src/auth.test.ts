import type { Device, IssuedDevice } from "@penumbra/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { bootExitCode, startServer, type TestServer } from "./harness";

const REMOTE = { "x-forwarded-for": "203.0.113.9" };
const INVALID_TOKEN = {
  error: "unauthorized",
  message: "That access token is not valid, or has been revoked.",
};
const TOKEN_REQUIRED = {
  error: "unauthorized",
  message: "This server requires an access token.",
};
const LOCAL_ONLY = {
  error: "local_only",
  message:
    "This route serves loopback only. Add a device from the server machine, or set PENUMBRA_AGENT_TOKEN.",
};

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function issue(server: TestServer, label = "Phone") {
  const response = await server.request("POST", "/auth/devices", {
    json: { label },
  });
  expect(response.status).toBe(201);
  return response.json<IssuedDevice>();
}

async function context(server: TestServer, headers = {}) {
  const response = await server.request("GET", "/auth/context", { headers });
  expect(response.status).toBe(200);
  return response.json<{ loopback: boolean; requiresToken: boolean }>();
}

describe("devices on loopback", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  it("reports the auth context to a loopback caller", async () => {
    expect(await context(server)).toMatchObject({
      loopback: true,
      requiresToken: false,
    });
  });

  it("issues a token once and lists devices without it", async () => {
    const issued = await issue(server, "  Laptop  ");
    expect(issued.token).toMatch(/^pen_[A-Za-z0-9_-]{43}$/);
    expect(issued.device).toMatchObject({
      label: "Laptop",
      lastSeenAt: null,
      revokedAt: null,
    });
    expect(Object.keys(issued).sort()).toEqual(["device", "token"]);

    const response = await server.request("GET", "/auth/devices");
    expect(response.status).toBe(200);
    expect(response.text).not.toContain(issued.token);
    const listed = response
      .json<Device[]>()
      .find((device) => device.id === issued.device.id);
    expect(listed).toMatchObject(issued.device);
  });

  it("lists the newest device first", async () => {
    const first = await issue(server, "First");
    await new Promise((done) => setTimeout(done, 5));
    const second = await issue(server, "Second");
    const ids = (await server.request("GET", "/auth/devices"))
      .json<Device[]>()
      .map((device) => device.id);
    expect(ids.indexOf(second.device.id)).toBeLessThan(
      ids.indexOf(first.device.id),
    );
  });

  it("names a whitespace-only label", async () => {
    expect((await issue(server, "   ")).device.label).toBe("Unnamed device");
  });

  it("accepts a label at the UTF-16 limit", async () => {
    await issue(server, "😀".repeat(40));
  });

  it.each([
    ["missing", {}],
    ["empty", { label: "" }],
    ["over the UTF-16 limit", { label: "😀".repeat(41) }],
    ["not a string", { label: 1 }],
  ])("rejects a label that is %s", async (_name, json) => {
    const response = await server.request("POST", "/auth/devices", { json });
    expect(response.status).toBe(400);
    expect(response.json()).toEqual({
      error: "bad_request",
      message: "A device needs a label to be told apart from the others.",
    });
  });

  it("revokes a device once and keeps it listed", async () => {
    const { device, token } = await issue(server);
    const path = `/auth/devices/${device.id}`;

    const revoked = await server.request("DELETE", path);
    expect(revoked.status).toBe(204);
    expect(revoked.text).toBe("");

    const again = await server.request("DELETE", path);
    expect(again.status).toBe(404);
    expect(again.json()).toEqual({
      error: "not_found",
      message: "No device with that id still has access.",
    });

    const rejected = await server.request("GET", "/auth/devices", {
      headers: bearer(token),
    });
    expect(rejected.status).toBe(401);
    expect(rejected.json()).toEqual(INVALID_TOKEN);

    const listed = (await server.request("GET", "/auth/devices"))
      .json<Device[]>()
      .find((entry) => entry.id === device.id);
    expect(listed?.revokedAt).toEqual(expect.any(String));
  });

  it("routes an empty device id to revoke", async () => {
    const response = await server.request("DELETE", "/auth/devices/");
    expect(response.status).toBe(404);
    expect(response.json()).toEqual({
      error: "not_found",
      message: "No device with that id still has access.",
    });
  });

  it("decodes the device id", async () => {
    const response = await server.request("DELETE", "/auth/devices/%20");
    expect(response.status).toBe(404);
  });

  it("rejects an unknown bearer even on loopback", async () => {
    for (const token of ["pen_unknown", "not-a-device-token"]) {
      const response = await server.request("GET", "/auth/devices", {
        headers: bearer(token),
      });
      expect(response.status).toBe(401);
      expect(response.json()).toEqual(INVALID_TOKEN);
    }
  });

  it("treats a non-bearer authorization header as no credential", async () => {
    const response = await server.request("GET", "/auth/devices", {
      headers: { authorization: "bearer lowercase" },
    });
    expect(response.status).toBe(200);
  });
});

describe("devices through a trusted proxy", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({ env: { PENUMBRA_TRUST_PROXY: "1" } });
  });

  it("refuses a remote caller with no credential", async () => {
    const response = await server.request("GET", "/auth/devices", {
      headers: REMOTE,
    });
    expect(response.status).toBe(403);
    expect(response.json()).toEqual(LOCAL_ONLY);
  });

  it("accepts a device token and records its use", async () => {
    const { device, token } = await issue(server);
    const response = await server.request("GET", "/auth/devices", {
      headers: { ...REMOTE, ...bearer(token) },
    });
    expect(response.status).toBe(200);
    const listed = response
      .json<Device[]>()
      .find((entry) => entry.id === device.id);
    expect(listed?.lastSeenAt).toEqual(expect.any(String));
  });

  it("lets an enrolled device enrol another", async () => {
    const { token } = await issue(server);
    const response = await server.request("POST", "/auth/devices", {
      headers: { ...REMOTE, ...bearer(token) },
      json: { label: "Second" },
    });
    expect(response.status).toBe(201);
  });
});

describe("shared secret", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({ env: { PENUMBRA_AGENT_TOKEN: "secret" } });
  });

  it("is required from every caller", async () => {
    expect((await context(server, bearer("secret"))).requiresToken).toBe(true);
    const response = await server.request("GET", "/auth/devices");
    expect(response.status).toBe(401);
    expect(response.json()).toEqual(TOKEN_REQUIRED);
  });

  it("accepts the secret and rejects anything else", async () => {
    const accepted = await server.request("GET", "/auth/devices", {
      headers: bearer("secret"),
    });
    expect(accepted.status).toBe(200);

    const rejected = await server.request("GET", "/auth/devices", {
      headers: bearer("secreT"),
    });
    expect(rejected.status).toBe(401);
    expect(rejected.json()).toEqual(INVALID_TOKEN);
  });

  it("still accepts device tokens", async () => {
    const issued = await server.request("POST", "/auth/devices", {
      headers: bearer("secret"),
      json: { label: "Phone" },
    });
    const { token } = issued.json<IssuedDevice>();
    const response = await server.request("GET", "/auth/devices", {
      headers: bearer(token),
    });
    expect(response.status).toBe(200);
  });

  it("is disabled when empty", async () => {
    const open = await startServer({ env: { PENUMBRA_AGENT_TOKEN: "" } });
    expect((await context(open)).requiresToken).toBe(false);
    expect((await open.request("GET", "/auth/devices")).status).toBe(200);
  });
});

describe("proxy trust", () => {
  it.each([
    ["unset", undefined, "203.0.113.9", true],
    ["hop count", "1", "203.0.113.9", false],
    ["exact address", "127.0.0.1", "203.0.113.9", false],
    ["CIDR", "127.0.0.0/8", "203.0.113.9", false],
    ["address list", "10.0.0.1,127.0.0.1", "203.0.113.9", false],
    ["untrusted peer", "10.0.0.1", "203.0.113.9", true],
    ["forwarded IPv4 loopback", "1", "127.0.0.1", true],
    ["forwarded IPv6 loopback", "1", "::1", true],
    ["forwarded mapped loopback", "1", "::ffff:127.0.0.1", true],
    ["rightmost hop", "1", "198.51.100.1, 127.0.0.1", true],
    ["two hops", "2", "198.51.100.1, 127.0.0.1", false],
    ["no hops", "0", "203.0.113.9", true],
    ["padded hop count", " 2 ", "198.51.100.1, 127.0.0.1", false],
    ["named range", "loopback", "203.0.113.9", false],
    ["unmatched named range", "uniquelocal", "203.0.113.9", true],
    ["repeated headers", "1", ["203.0.113.9", "127.0.0.1"], true],
    ["repeated headers reversed", "1", ["127.0.0.1", "203.0.113.9"], false],
  ])("handles %s", async (_name, trust, forwardedFor, loopback) => {
    const server = await startServer({
      env: trust ? { PENUMBRA_TRUST_PROXY: trust } : {},
    });
    // Only a loopback caller may list devices without a credential.
    const response = await server.request("GET", "/auth/devices", {
      headers: { "x-forwarded-for": forwardedFor },
    });
    expect(response.status).toBe(loopback ? 200 : 403);
    await server.stop();
  });

  it.each([
    "true",
    "FALSE",
    "bogus",
    "-1",
    "10.0.0.0/33",
    "10.0.0.1,,127.0.0.1",
  ])("refuses to boot with proxy trust %s", async (value) => {
    const code = await bootExitCode({ PENUMBRA_TRUST_PROXY: value });
    expect(code ?? 0).toBeGreaterThan(0);
  });

  it.each([
    "abc",
    "70000",
    "3212.5",
  ])("refuses to boot on port %s", async (value) => {
    const code = await bootExitCode({ PORT: value });
    expect(code ?? 0).toBeGreaterThan(0);
  });
});
