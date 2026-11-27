import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentStatus,
  RuntimeModels,
  RuntimeState,
} from "@penumbra/shared";
import { afterAll, describe, expect, it } from "vitest";
import { createRouter, type FakeRouter } from "./fake-router.mjs";
import { freePort, startServer, type TestServer } from "./harness";
import { chat, startUpstream, stopAllUpstreams } from "./upstream";

// The llama.cpp `/compute/*` contract. Only the Rust server has it, so the
// suite skips a server that answers 404.

const TOKEN = "conformance-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const ROUTER_KEY = "router-key";
const FAKE_ROUTER = join(import.meta.dirname, "fake-router.mjs");

const routers: FakeRouter[] = [];
const scratch: string[] = [];
afterAll(async () => {
  await Promise.all(routers.map((router) => router.close()));
  await stopAllUpstreams();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const probe = await startServer({ env: { PENUMBRA_LAB: "off" } });
const supported =
  (await probe.request("GET", "/compute/runtime")).status !== 404;
await probe.stop();

async function router(options: { loadMs?: number; modelsMax?: number } = {}) {
  const fake = createRouter({
    models: ["broken", "qwen-a", "qwen-b"],
    apiKey: ROUTER_KEY,
    ...options,
  });
  routers.push(fake);
  return { fake, url: await fake.listen() };
}

function server(env: Record<string, string>): Promise<TestServer> {
  return startServer({
    env: { PENUMBRA_LAB: "off", PENUMBRA_AGENT_TOKEN: TOKEN, ...env },
  });
}

async function runtime(app: TestServer): Promise<RuntimeState> {
  const response = await app.request("GET", "/compute/runtime", {
    headers: AUTH,
  });
  expect(response.status).toBe(200);
  return response.json<RuntimeState>();
}

async function models(app: TestServer, id = "managed") {
  const response = await app.request("GET", `/compute/endpoints/${id}/models`, {
    headers: AUTH,
  });
  return { status: response.status, body: response.json<RuntimeModels>() };
}

async function statusOf(app: TestServer, id: string, model: string) {
  const { body } = await models(app, id);
  return body.models.find((m) => m.id === model)?.status;
}

async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  ms = 10_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > end) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function post(app: TestServer, path: string, json?: unknown) {
  return app.request("POST", path, { headers: AUTH, json: json ?? {} });
}

async function agentStatus(app: TestServer): Promise<AgentStatus> {
  return (
    await app.request("GET", "/agent/status", { headers: AUTH })
  ).json<AgentStatus>();
}

const USER = { messages: [{ role: "user", content: "hi" }] };

describe.skipIf(!supported)("compute runtime: external router", () => {
  it("gates every route", async () => {
    const { url } = await router();
    const app = await server({ PENUMBRA_LLAMA_URL: url });
    const routes: [string, string][] = [
      ["GET", "/compute/runtime"],
      ["GET", "/compute/endpoints/managed/models"],
      ["POST", "/compute/endpoints/managed/models/load"],
      ["POST", "/compute/endpoints/managed/models/unload"],
      ["POST", "/compute/managed/start"],
      ["POST", "/compute/managed/stop"],
      ["POST", "/compute/endpoints"],
      ["POST", "/compute/endpoints/x"],
      ["DELETE", "/compute/endpoints/x"],
      ["POST", "/compute/chat"],
    ];
    for (const [method, path] of routes) {
      const response = await app.request(method, path, {
        json: method === "POST" ? {} : undefined,
      });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });

  it("lists the router without revealing its key", async () => {
    const { url } = await router();
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: ROUTER_KEY,
    });
    const response = await app.request("GET", "/compute/runtime", {
      headers: AUTH,
    });
    expect(response.text).not.toContain(ROUTER_KEY);
    expect(response.json<RuntimeState>()).toEqual({
      endpoints: [
        {
          id: "managed",
          label: "llama.cpp",
          kind: "managed",
          baseURL: url,
          hasKey: false,
          editable: false,
          state: "ready",
        },
      ],
      supervisor: null,
      chat: { endpoint: null, model: null },
      effectiveChat: { endpoint: "managed", model: null },
    });
  });

  it("reports a rejected router key", async () => {
    const { url } = await router();
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: "wrong",
    });
    expect((await runtime(app)).endpoints[0]?.state).toBe("unauthorized");
    const load = await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-a",
    });
    expect(load.status).toBe(502);
    expect(load.json<{ error: string }>().error).toBe("runtime_unauthorized");
  });

  it("loads and unloads through the router", async () => {
    const { fake, url } = await router({ loadMs: 300 });
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: ROUTER_KEY,
    });
    expect((await models(app)).body).toEqual({
      models: [
        { id: "broken", status: "unloaded" },
        { id: "qwen-a", status: "unloaded" },
        { id: "qwen-b", status: "unloaded" },
      ],
      inventoryError: null,
    });

    const load = await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-a",
    });
    expect(load.status).toBe(202);
    expect(await statusOf(app, "managed", "qwen-a")).toBe("loading");
    expect(
      await until(
        () => statusOf(app, "managed", "qwen-a"),
        (s) => s === "loaded",
      ),
    ).toBe("loaded");
    expect(fake.requests.find((r) => r.path === "/models/load")?.auth).toBe(
      `Bearer ${ROUTER_KEY}`,
    );

    const again = await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-a",
    });
    expect(again.status).toBe(202);

    const unload = await post(app, "/compute/endpoints/managed/models/unload", {
      model: "qwen-a",
    });
    expect(unload.status).toBe(202);
    expect(
      await until(
        () => statusOf(app, "managed", "qwen-a"),
        (s) => s === "unloaded",
      ),
    ).toBe("unloaded");
    const twice = await post(app, "/compute/endpoints/managed/models/unload", {
      model: "qwen-a",
    });
    expect(twice.status).toBe(202);
  });

  it("reports a failed load and refuses bad requests", async () => {
    const { url } = await router();
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: ROUTER_KEY,
    });
    await post(app, "/compute/endpoints/managed/models/load", {
      model: "broken",
    });
    expect(
      await until(
        () => statusOf(app, "managed", "broken"),
        (s) => s === "failed",
      ),
    ).toBe("failed");

    const unknown = await post(app, "/compute/endpoints/managed/models/load", {
      model: "nope",
    });
    expect(unknown.status).toBe(404);
    expect(unknown.json<{ error: string }>().error).toBe("unknown_model");
    for (const body of [{}, { model: "" }, { model: 3 }]) {
      const bad = await post(
        app,
        "/compute/endpoints/managed/models/load",
        body,
      );
      expect(bad.status).toBe(400);
    }
    const missing = await post(app, "/compute/endpoints/nope/models/load", {
      model: "qwen-a",
    });
    expect(missing.status).toBe(404);
    expect((await models(app, "nope")).status).toBe(404);
  });

  it("chats with the assigned model and reports its loading", async () => {
    const { fake, url } = await router({ loadMs: 400 });
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: ROUTER_KEY,
    });
    expect((await agentStatus(app)).state).toBe("no_model");

    const assigned = await post(app, "/compute/chat", {
      endpoint: "managed",
      model: "qwen-b",
    });
    expect(assigned.status).toBe(200);
    expect(assigned.json()).toEqual({
      ok: true,
      chat: { endpoint: "managed", model: "qwen-b" },
      effectiveChat: { endpoint: "managed", model: "qwen-b" },
    });
    expect(await agentStatus(app)).toEqual({
      state: "ready",
      model: "qwen-b",
      backend: "llama.cpp",
      target: { id: "managed", label: "llama.cpp" },
    });

    await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-b",
    });
    expect(await agentStatus(app)).toEqual({
      state: "loading",
      model: "qwen-b",
      backend: "llama.cpp",
      target: { id: "managed", label: "llama.cpp" },
    });
    await until(
      () => statusOf(app, "managed", "qwen-b"),
      (s) => s === "loaded",
    );

    const turn = await chat(app, USER, { headers: AUTH });
    expect(turn.frames.at(-1)?.event).toBe("done");
    const sent = fake.requests.filter((r) => r.path === "/v1/chat/completions");
    expect(sent.at(-1)?.body.model).toBe("qwen-b");
    expect(sent.at(-1)?.auth).toBe(`Bearer ${ROUTER_KEY}`);
    const messages = sent.at(-1)?.body.messages as
      | { content: string }[]
      | undefined;
    const system = messages?.[0]?.content;
    expect(system).toContain(
      'You are currently running as the model "qwen-b", served by the llama.cpp backend.',
    );
  });

  it("uses whatever is loaded when no model is assigned", async () => {
    const { fake, url } = await router();
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: ROUTER_KEY,
    });
    await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-a",
    });
    await until(
      () => statusOf(app, "managed", "qwen-a"),
      (s) => s === "loaded",
    );
    expect((await agentStatus(app)).model).toBe("qwen-a");
    await chat(app, USER, { headers: AUTH });
    expect(
      fake.requests.filter((r) => r.path === "/v1/chat/completions").at(-1)
        ?.body.model,
    ).toBe("qwen-a");
  });

  it("reports a failed assigned model as having none", async () => {
    const { url } = await router();
    const app = await server({
      PENUMBRA_LLAMA_URL: url,
      PENUMBRA_LLAMA_KEY: ROUTER_KEY,
    });
    await post(app, "/compute/chat", { endpoint: "managed", model: "broken" });
    await post(app, "/compute/endpoints/managed/models/load", {
      model: "broken",
    });
    await until(
      () => statusOf(app, "managed", "broken"),
      (s) => s === "failed",
    );
    expect((await agentStatus(app)).state).toBe("no_model");
  });
});

describe.skipIf(!supported)("compute runtime: remote endpoints", () => {
  it("adds, edits and removes a remote, never returning its key", async () => {
    const upstream = await startUpstream({
      body: { data: [{ id: "big-model" }, { id: "small-model" }] },
    });
    const app = await server({});
    const added = await post(app, "/compute/endpoints", {
      label: "GPU box",
      baseURL: `${upstream.url}/`,
      apiKey: "sk-remote",
    });
    expect(added.status).toBe(201);
    expect(added.json()).toEqual({ id: "gpu-box" });

    const listed = await app.request("GET", "/compute/runtime", {
      headers: AUTH,
    });
    expect(listed.text).not.toContain("sk-remote");
    const state = listed.json<RuntimeState>();
    expect(state.endpoints.find((e) => e.id === "gpu-box")).toEqual({
      id: "gpu-box",
      label: "GPU box",
      kind: "remote",
      baseURL: upstream.url,
      hasKey: true,
      editable: true,
      state: "ready",
    });
    expect(state.endpoints.map((e) => e.id)).toEqual(["gpu-box", "local"]);
    expect(state.effectiveChat).toEqual({ endpoint: "local", model: null });
    expect((await models(app, "gpu-box")).body.models).toEqual([
      { id: "big-model", status: "loaded" },
      { id: "small-model", status: "loaded" },
    ]);

    const second = await post(app, "/compute/endpoints", {
      label: "GPU box",
      baseURL: upstream.url,
    });
    expect(second.json()).toEqual({ id: "gpu-box-2" });

    const renamed = await post(app, "/compute/endpoints/gpu-box", {
      label: "Tower",
      apiKey: "",
    });
    expect(renamed.status).toBe(200);
    const after = (await runtime(app)).endpoints.find(
      (e) => e.id === "gpu-box",
    );
    expect(after?.label).toBe("Tower");
    expect(after?.hasKey).toBe(false);

    for (const body of [
      {},
      { label: "" },
      { baseURL: "ftp://x" },
      { baseURL: "not a url" },
      { label: "x".repeat(41) },
      { apiKey: 3 },
    ]) {
      const bad = await post(app, "/compute/endpoints/gpu-box", body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await post(app, "/compute/endpoints/local", { label: "x" })).status,
    ).toBe(409);
    expect(
      (await post(app, "/compute/endpoints/nope", { label: "x" })).status,
    ).toBe(404);
    expect(
      (await post(app, "/compute/endpoints", { label: "x", baseURL: "nope" }))
        .status,
    ).toBe(400);

    await post(app, "/compute/chat", { endpoint: "gpu-box" });
    const removed = await app.request("DELETE", "/compute/endpoints/gpu-box", {
      headers: AUTH,
    });
    expect(removed.status).toBe(200);
    const final = await runtime(app);
    expect(final.endpoints.map((e) => e.id)).toEqual(["gpu-box-2", "local"]);
    expect(final.chat).toEqual({ endpoint: null, model: null });
    expect(
      (
        await app.request("DELETE", "/compute/endpoints/local", {
          headers: AUTH,
        })
      ).status,
    ).toBe(409);
  });

  it("chats with a remote's assigned model and its key", async () => {
    const upstream = await startUpstream({
      body: { data: [{ id: "big-model" }, { id: "small-model" }] },
    });
    const app = await server({});
    await post(app, "/compute/endpoints", {
      label: "Cloud",
      baseURL: upstream.url,
      apiKey: "sk-remote",
    });
    await post(app, "/compute/chat", {
      endpoint: "cloud",
      model: "small-model",
    });
    expect(await agentStatus(app)).toEqual({
      state: "ready",
      model: "small-model",
      target: { id: "cloud", label: "Cloud" },
    });
    await chat(app, USER, { headers: AUTH });
    const sent = upstream.chats().at(-1);
    expect((sent?.body as { model?: string } | undefined)?.model).toBe(
      "small-model",
    );
    expect(sent?.headers.authorization).toBe("Bearer sk-remote");

    await post(app, "/compute/chat", { endpoint: "cloud", model: "missing" });
    expect((await agentStatus(app)).state).toBe("no_model");
  });

  it("refuses a bad assignment", async () => {
    const app = await server({});
    const unknown = await post(app, "/compute/chat", { endpoint: "nope" });
    expect(unknown.status).toBe(404);
    for (const body of [
      {},
      { endpoint: 3 },
      { endpoint: "local", model: "" },
    ]) {
      expect((await post(app, "/compute/chat", body)).status).toBe(400);
    }
  });

  it("refuses supervisor actions when not supervising", async () => {
    const app = await server({});
    for (const path of ["/compute/managed/start", "/compute/managed/stop"]) {
      const response = await post(app, path);
      expect(response.status).toBe(409);
      expect(response.json<{ error: string }>().error).toBe("not_supervised");
    }
    const load = await post(app, "/compute/endpoints/local/models/load", {
      model: "x",
    });
    expect(load.status).toBe(409);
    expect(load.json<{ error: string }>().error).toBe("not_router");
  });
});

function fakeBinary(): { bin: string; modelsDir: string } {
  const dir = mkdtempSync(join(tmpdir(), "penumbra-fake-llama-"));
  scratch.push(dir);
  const modelsDir = join(dir, "models");
  execFileSync("mkdir", [modelsDir]);
  for (const name of ["qwen-a", "qwen-b"]) {
    writeFileSync(join(modelsDir, `${name}.gguf`), "GGUF");
  }
  const bin = join(dir, "llama-server");
  writeFileSync(
    bin,
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_ROUTER}" "$@"\n`,
  );
  chmodSync(bin, 0o755);
  return { bin, modelsDir };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function groupPids(pgid: number): number[] {
  try {
    return execFileSync("pgrep", ["-g", String(pgid)], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

async function supervised(extra: Record<string, string> = {}) {
  const { bin, modelsDir } = fakeBinary();
  const port = await freePort();
  const app = await server({
    PENUMBRA_LLAMA_BIN: bin,
    PENUMBRA_LLAMA_MODELS_DIR: modelsDir,
    PENUMBRA_LLAMA_PORT: String(port),
    PENUMBRA_LLAMA_ARGS: "--models-max 1",
    ...extra,
  });
  const ready = () =>
    until(
      () => runtime(app),
      (s) => s.supervisor?.state === "ready",
    );
  return { app, port, ready };
}

describe.skipIf(!supported)("compute runtime: supervised llama-server", () => {
  it("starts the router, restarts it after a crash, and stops it", async () => {
    const { app, port, ready } = await supervised();
    const first = await ready();
    expect(first.supervisor?.state).toBe("ready");
    expect(first.endpoints).toEqual([
      {
        id: "managed",
        label: "llama.cpp",
        kind: "managed",
        baseURL: `http://127.0.0.1:${port}`,
        hasKey: false,
        editable: false,
        state: "ready",
      },
    ]);
    const log = first.supervisor?.log.join("\n") ?? "";
    expect(log).toContain("--api-key [key]");
    expect(log).toContain(`--port ${port}`);
    expect(log).toContain("--models-max 1");

    await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-a",
    });
    expect(
      await until(
        () => statusOf(app, "managed", "qwen-a"),
        (s) => s === "loaded",
      ),
    ).toBe("loaded");

    const pid = first.supervisor?.pid ?? 0;
    process.kill(pid, "SIGKILL");
    const back = await until(
      () => runtime(app),
      (s) =>
        s.supervisor?.state === "ready" &&
        s.supervisor.pid !== pid &&
        s.supervisor.restarts >= 1,
    );
    expect(back.supervisor?.restarts).toBe(1);
    expect(back.supervisor?.pid).not.toBe(pid);
    expect(groupPids(pid)).toEqual([]);

    const stopped = await post(app, "/compute/managed/stop");
    expect(stopped.status).toBe(202);
    const off = await until(
      () => runtime(app),
      (s) => s.supervisor?.state === "off",
    );
    expect(off.supervisor?.pid).toBeNull();
    expect(off.endpoints[0]?.state).toBe("unreachable");
    expect(alive(back.supervisor?.pid ?? 0)).toBe(false);

    await post(app, "/compute/managed/start");
    expect((await ready()).supervisor?.state).toBe("ready");
  });

  it("leaves nothing running when the server stops", async () => {
    const { app, ready } = await supervised({ FAKE_ROUTER_ORPHAN: "1" });
    const pid = (await ready()).supervisor?.pid ?? 0;
    await post(app, "/compute/endpoints/managed/models/load", {
      model: "qwen-a",
    });
    await until(
      () => statusOf(app, "managed", "qwen-a"),
      (s) => s === "loaded",
    );
    const before = groupPids(pid);
    expect(before.length).toBe(2);
    await app.stop();
    expect(groupPids(pid)).toEqual([]);
    for (const child of before) expect(alive(child)).toBe(false);
  });

  it("waits for a start when autostart is off", async () => {
    const { app, ready } = await supervised({
      PENUMBRA_LLAMA_AUTOSTART: "false",
    });
    expect((await runtime(app)).supervisor).toEqual({
      state: "off",
      pid: null,
      restarts: 0,
      log: [],
    });
    await post(app, "/compute/managed/start");
    expect((await ready()).supervisor?.state).toBe("ready");
  });

  it("reports a binary that cannot start", async () => {
    const app = await server({
      PENUMBRA_LLAMA_BIN: "/nonexistent/llama-server",
      PENUMBRA_LLAMA_MODELS_DIR: "/tmp",
      PENUMBRA_LLAMA_PORT: String(await freePort()),
    });
    const state = await until(
      () => runtime(app),
      (s) => s.supervisor?.state === "crashed",
    );
    expect(state.supervisor?.state).toBe("crashed");
    expect(state.supervisor?.log.join("\n")).toContain("could not start");
  });

  it("gives up after repeated crashes", async () => {
    const app = await server({
      PENUMBRA_LLAMA_BIN: "/usr/bin/false",
      PENUMBRA_LLAMA_MODELS_DIR: "/tmp",
      PENUMBRA_LLAMA_PORT: String(await freePort()),
    });
    const state = await until(
      () => runtime(app),
      (s) => s.supervisor?.state === "crashed",
      25_000,
    );
    expect(state.supervisor?.state).toBe("crashed");
    expect(state.supervisor?.restarts).toBe(4);
    expect(state.supervisor?.log.join("\n")).toContain("kept crashing");
  }, 30_000);
});
