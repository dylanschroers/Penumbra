import { spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fleet } from "@penumbra/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { freePort, startServer, type TestServer } from "./harness";

const REMOTE = { "x-forwarded-for": "203.0.113.9" };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const snapshot = (cpuPct = 12.5) => ({
  schema: 1,
  agentVersion: "0.1.0",
  collectedAt: "2026-03-01T12:00:00.000Z",
  inventory: {
    hostname: "msi",
    os: { family: "linux", name: "Ubuntu", version: "24.04", kernel: "6.8.0" },
    arch: "x86_64",
    cpu: { model: "i7", physicalCores: 4, logicalCores: 8 },
    bootedAt: "2026-03-01T00:00:00.000Z",
    addresses: [{ iface: "ztabc", ip: "10.144.36.231", network: "zerotier" }],
  },
  reading: {
    cpuPct,
    load1: 0.4,
    mem: { used: 4, total: 16 },
    swap: { used: 0, total: 2 },
    disks: [{ mount: "/", used: 100, total: 500 }],
  },
});

async function code(server: TestServer, kind?: string) {
  const response = await server.request("POST", "/umbra/codes", {
    json: kind ? { kind } : {},
  });
  expect(response.status).toBe(201);
  return response.json<{ code: string; expiresAt: string }>().code;
}

async function codeAndPin(server: TestServer) {
  const response = await server.request("POST", "/umbra/codes", { json: {} });
  expect(response.status).toBe(201);
  return response.json<{
    code: string;
    pin: string | null;
    tlsPort: number | null;
  }>();
}

/** GET over TLS without trusting any CA, plus the pin of the key it served. */
function overTls(
  port: number,
  path: string,
): Promise<{ status: number; pin: string }> {
  return new Promise((done, fail) => {
    const request = https.request(
      {
        agent: false,
        host: "127.0.0.1",
        method: "GET",
        path,
        port,
        rejectUnauthorized: false,
      },
      (response) => {
        const raw = (
          response.socket as import("node:tls").TLSSocket
        ).getPeerCertificate().raw;
        const spki = new X509Certificate(raw).publicKey.export({
          type: "spki",
          format: "der",
        });
        response.resume();
        response.on("end", () =>
          done({
            status: response.statusCode ?? 0,
            pin: `sha256//${createHash("sha256").update(spki).digest("base64")}`,
          }),
        );
      },
    );
    request.on("error", fail);
    request.end();
  });
}

async function enroll(server: TestServer, enrolCode: string) {
  return server.request("POST", "/umbra/enroll", {
    headers: REMOTE,
    json: { code: enrolCode, hostname: "msi" },
  });
}

describe("Umbra enrolment and ingest", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({ env: { PENUMBRA_TRUST_PROXY: "1" } });
  });

  it("mints codes only behind the main gate", async () => {
    const remote = await server.request("POST", "/umbra/codes", {
      headers: REMOTE,
      json: {},
    });
    expect(remote.status).toBe(403);
    const bad = await server.request("POST", "/umbra/codes", {
      json: { kind: "toaster" },
    });
    expect(bad.status).toBe(400);
    expect(await code(server)).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  });

  it("trades a code for a token once, from anywhere", async () => {
    const first = await enroll(
      server,
      (await code(server, "laptop")).toLowerCase(),
    );
    expect(first.status).toBe(201);
    const issued = first.json<{ agentId: string; token: string }>();
    expect(issued.token).toMatch(/^umb_/);
    expect(first.json()).toMatchObject({ config: { intervalSecs: 60 } });
    expect((await enroll(server, "NOPE0-NOPE0")).status).toBe(401);
  });

  it("refuses a spent code", async () => {
    const once = await code(server);
    expect((await enroll(server, once)).status).toBe(201);
    expect((await enroll(server, once)).status).toBe(401);
  });

  it("ingests idempotently by seq and serves the fleet contract", async () => {
    const issued = (await enroll(server, await code(server, "laptop"))).json<{
      agentId: string;
      token: string;
    }>();
    const send = (seq: number, cpuPct?: number) =>
      server.request("POST", "/umbra/ingest", {
        headers: { ...REMOTE, ...bearer(issued.token) },
        json: { seq, snapshot: snapshot(cpuPct) },
      });
    expect((await send(1)).json()).toEqual({
      acked: 1,
      config: { intervalSecs: 60 },
    });
    expect((await send(1, 99)).json()).toMatchObject({ acked: 1 });

    const response = await server.request("GET", "/umbra/fleet");
    expect(response.status).toBe(200);
    const parsed = fleet.parse(response.json());
    const host = parsed.hosts.find((h) => h.id === issued.agentId);
    expect(host).toMatchObject({
      name: "msi",
      kind: "laptop",
      parentId: null,
      monitored: { agentVersion: "0.1.0" },
      reportedAt: "2026-03-01T12:00:00.000Z",
      latest: { cpuPct: 12.5, mem: { used: 4, total: 16 } },
    });
    expect(host?.lastSeenAt).not.toBeNull();
  });

  it("rejects a snapshot that breaks the contract's bounds", async () => {
    const { token } = (await enroll(server, await code(server))).json<{
      token: string;
    }>();
    const broken = snapshot();
    broken.reading.mem = { used: 20, total: 16 };
    const response = await server.request("POST", "/umbra/ingest", {
      headers: bearer(token),
      json: { seq: 1, snapshot: broken },
    });
    expect(response.status).toBe(400);
  });

  it("keeps agent and device tokens apart", async () => {
    const { token } = (await enroll(server, await code(server))).json<{
      token: string;
    }>();
    const asDevice = await server.request("GET", "/umbra/fleet", {
      headers: { ...REMOTE, ...bearer(token) },
    });
    expect(asDevice.status).toBe(401);
    const device = (
      await server.request("POST", "/auth/devices", {
        json: { label: "Phone" },
      })
    ).json<{ token: string }>();
    const asAgent = await server.request("POST", "/umbra/ingest", {
      headers: bearer(device.token),
      json: { seq: 1, snapshot: snapshot() },
    });
    expect(asAgent.status).toBe(401);
    const loopback = await server.request("POST", "/umbra/ingest", {
      json: { seq: 1, snapshot: snapshot() },
    });
    expect(loopback.status).toBe(401);
  });

  it("revokes an agent's token", async () => {
    const issued = (await enroll(server, await code(server))).json<{
      agentId: string;
      token: string;
    }>();
    const gone = await server.request(
      "DELETE",
      `/umbra/agents/${issued.agentId}`,
    );
    expect(gone.status).toBe(204);
    expect(
      (await server.request("DELETE", `/umbra/agents/${issued.agentId}`))
        .status,
    ).toBe(404);
    const after = await server.request("POST", "/umbra/ingest", {
      headers: bearer(issued.token),
      json: { seq: 1, snapshot: snapshot() },
    });
    expect(after.status).toBe(401);
  });
});

describe("the Umbra agent against this server", () => {
  const binary = join(
    import.meta.dirname,
    "../../../apps/umbra/target/release/umbra",
  );

  it("enrolls, reports once and shows up in the fleet", async () => {
    const server = await startServer();
    const stateDir = mkdtempSync(join(tmpdir(), "umbra-agent-"));
    const env = { ...process.env, UMBRA_STATE_DIR: stateDir };
    const url = `http://127.0.0.1:${server.port}`;
    try {
      const refused = spawnSync(binary, ["enroll", url, "XXXXX-XXXXX"], {
        env,
      });
      expect(refused.status).toBe(1);
      expect(refused.stderr.toString()).toMatch(/plain HTTP/);

      const enrolCode = await code(server, "laptop");
      const enrolled = spawnSync(
        binary,
        ["enroll", url, enrolCode, "--allow-http"],
        { env },
      );
      expect(enrolled.stderr.toString()).toBe("");
      expect(enrolled.status).toBe(0);
      const state = JSON.parse(
        readFileSync(join(stateDir, "agent.json"), "utf8"),
      );
      expect(state).toMatchObject({ server: url, seq: 0, allowHttp: true });

      for (const seq of [1, 2]) {
        const ran = spawnSync(binary, ["run", "--once"], { env });
        expect(ran.stderr.toString()).toBe("");
        expect(ran.status).toBe(0);
        expect(
          JSON.parse(readFileSync(join(stateDir, "agent.json"), "utf8")).seq,
        ).toBe(seq);
      }

      const parsed = fleet.parse(
        (await server.request("GET", "/umbra/fleet")).json(),
      );
      expect(parsed.hosts).toHaveLength(1);
      expect(parsed.hosts[0]).toMatchObject({
        id: state.agentId,
        kind: "laptop",
        name: hostname(),
      });

      await server.request("DELETE", `/umbra/agents/${state.agentId}`);
      const after = spawnSync(binary, ["run", "--once"], { env });
      expect(after.status).toBe(1);
      expect(after.stderr.toString()).toMatch(/refused/);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe("Umbra over HTTPS", () => {
  const binary = join(
    import.meta.dirname,
    "../../../apps/umbra/target/release/umbra",
  );

  it("has no HTTPS and no pin unless PENUMBRA_TLS_PORT is set", async () => {
    const server = await startServer();
    expect(await codeAndPin(server)).toMatchObject({
      pin: null,
      tlsPort: null,
    });
  });

  it("serves the same routes and gate, and gives out the pin of the key it serves", async () => {
    const tlsPort = await freePort();
    const server = await startServer({
      env: { PENUMBRA_TLS_PORT: String(tlsPort) },
    });
    const { pin, tlsPort: advertised } = await codeAndPin(server);
    expect(advertised).toBe(tlsPort);
    expect(pin).toMatch(/^sha256\/\/[A-Za-z0-9+/]{43}=$/);

    const health = await overTls(tlsPort, "/health");
    expect(health).toEqual({ status: 200, pin });
    expect((await overTls(tlsPort, "/umbra/fleet")).status).toBe(200);

    await server.stop();
    const again = await startServer({
      dbPath: server.dbPath,
      env: { PENUMBRA_TLS_PORT: String(tlsPort) },
    });
    expect((await codeAndPin(again)).pin).toBe(pin);
  });

  it("enrolls the agent only with the right pin, then reports over HTTPS", async () => {
    const tlsPort = await freePort();
    const server = await startServer({
      env: { PENUMBRA_TLS_PORT: String(tlsPort) },
    });
    const stateDir = mkdtempSync(join(tmpdir(), "umbra-agent-"));
    const env = { ...process.env, UMBRA_STATE_DIR: stateDir };
    const url = `https://127.0.0.1:${tlsPort}`;
    try {
      const { code: enrolCode, pin } = await codeAndPin(server);
      if (!pin) throw new Error("no pin");

      const wrongPin = `sha256//${createHash("sha256").update("other").digest("base64")}`;
      const refused = spawnSync(
        binary,
        ["enroll", url, enrolCode, "--pin", wrongPin],
        { env },
      );
      expect(refused.status).toBe(1);
      expect(refused.stderr.toString()).toMatch(
        /enrolment failed.*certificate/,
      );

      const plain = spawnSync(
        binary,
        [
          "enroll",
          `http://127.0.0.1:${server.port}`,
          enrolCode,
          "--allow-http",
          "--pin",
          pin,
        ],
        { env },
      );
      expect(plain.status).toBe(1);
      expect(plain.stderr.toString()).toMatch(/no key to pin/);

      const enrolled = spawnSync(
        binary,
        ["enroll", url, enrolCode, "--pin", pin],
        { env },
      );
      expect(enrolled.stderr.toString()).toBe("");
      expect(enrolled.status).toBe(0);
      const state = JSON.parse(
        readFileSync(join(stateDir, "agent.json"), "utf8"),
      );
      expect(state).toMatchObject({ server: url, pin, allowHttp: false });

      const ran = spawnSync(binary, ["run", "--once"], { env });
      expect(ran.stderr.toString()).toBe("");
      expect(ran.status).toBe(0);
      const parsed = fleet.parse(
        (await server.request("GET", "/umbra/fleet")).json(),
      );
      expect(parsed.hosts.map((host) => host.id)).toEqual([state.agentId]);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
