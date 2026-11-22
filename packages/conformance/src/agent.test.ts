import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { CONTRACTS_PATH } from "./contracts";
import {
  pull,
  push,
  startServer,
  syncRow,
  type TestServer,
  temporaryDbPath,
} from "./harness";
import {
  answer,
  chat,
  type FakeUpstream,
  type Recorded,
  seedSettings,
  startUpstream,
  stopAllUpstreams,
  toolCall,
} from "./upstream";

afterAll(stopAllUpstreams);

const contracts = JSON.parse(readFileSync(CONTRACTS_PATH, "utf8")) as {
  prompts: {
    policy: string;
    personaDefault: string;
    system: string;
    filesPolicyTemplate: string;
  };
  tools: {
    server: { function: { name: string } }[];
    client: { function: { name: string } }[];
  };
};

const STUDIO = "unsloth studio";
const identity = (model: string, backend: string) =>
  `\n\nYou are currently running as the model "${model}", served by the ${backend} backend. If the user asks which model, backend, or version they are talking to, answer with exactly that and nothing invented.`;
const routedIdentity = (route: string, label: string) =>
  `\n\nYou are reached through "${route}", a route on the ${label} backend that can hand each request to a different underlying model, so you cannot know which model is writing this reply. If the user asks which model, backend, or version they are talking to, say exactly that and do not name or guess a specific model.`;
const USER = [{ role: "user", content: "hi" }];

interface Options {
  env?: Record<string, string>;
  settings?: Record<string, string>;
}

async function agentServer(
  upstream: FakeUpstream,
  { env = {}, settings }: Options = {},
): Promise<TestServer> {
  const dbPath = temporaryDbPath();
  if (settings) seedSettings(dbPath, settings);
  return startServer({
    dbPath,
    env: { PENUMBRA_LAB: "off", UNSLOTH_BASE_URL: upstream.url, ...env },
  });
}

const body = (request: Recorded | undefined) =>
  request?.body as {
    model: string;
    messages: { role: string; content: string | null }[];
    tools: { function: { name: string } }[];
    tool_choice: string;
    max_tokens: number;
    temperature: number;
  };

async function status(server: TestServer) {
  const response = await server.request("GET", "/agent/status");
  expect(response.status).toBe(200);
  return response.json<Record<string, unknown>>();
}

const LOCAL = { id: "local", label: "Local Studio" };

describe("prompt settings", () => {
  it("starts from the shipped persona", async () => {
    const server = await agentServer(await startUpstream());
    const response = await server.request("GET", "/agent/prompt");
    expect(response.json()).toEqual({
      persona: contracts.prompts.personaDefault,
      fallback: contracts.prompts.personaDefault,
      policy: contracts.prompts.policy,
      source: "default",
      maxLength: 4000,
      maxTokens: null,
    });
  });

  it("saves, refuses whole patches, and resets only the persona", async () => {
    const server = await agentServer(await startUpstream());
    const put = (json: unknown) =>
      server.request("PUT", "/agent/prompt", { json });

    const saved = await put({ persona: "", maxTokens: 300 });
    expect(saved.status).toBe(200);
    expect(saved.json()).toMatchObject({
      persona: "",
      source: "settings",
      maxTokens: 300,
    });

    for (const [json, error] of [
      [{ persona: "😀".repeat(2001) }, "too_long"],
      [{ maxTokens: 127 }, "out_of_range"],
      [{ maxTokens: 8193 }, "out_of_range"],
      [{ persona: "ok", maxTokens: 9000 }, "out_of_range"],
    ] as const) {
      const refused = await put(json);
      expect(refused.status).toBe(400);
      expect(refused.json()).toEqual({ error });
    }
    for (const json of [
      { maxTokens: 1.5 },
      { maxTokens: "300" },
      { persona: 5 },
      [],
    ]) {
      const bad = await put(json);
      expect(bad.status).toBe(400);
      expect(bad.json()).toEqual({ error: "bad_request" });
    }
    expect((await server.request("GET", "/agent/prompt")).json()).toMatchObject(
      { persona: "", maxTokens: 300 },
    );

    expect((await put({ persona: "😀".repeat(2000) })).status).toBe(200);
    expect((await put({ maxTokens: null })).json()).toMatchObject({
      maxTokens: null,
    });
    await put({ maxTokens: 128 });
    const reset = await server.request("DELETE", "/agent/prompt");
    expect(reset.json()).toMatchObject({
      persona: contracts.prompts.personaDefault,
      source: "default",
      maxTokens: 128,
    });
  });
});

describe("status", () => {
  it.each([
    [
      "a llama-server listing",
      { body: { data: [{ id: "m1", owned_by: "llamacpp" }] } },
      { state: "ready", model: "m1", backend: "llama.cpp" },
    ],
    [
      "an unknown backend name",
      { body: { data: [{ id: "m1", owned_by: " vllm " }] } },
      { state: "ready", model: "m1", backend: "vllm" },
    ],
    [
      "Studio's loaded flags",
      {
        body: {
          data: [
            { id: "a", loaded: false },
            { id: "b", loaded: true },
          ],
        },
      },
      { state: "ready", model: "b" },
    ],
    [
      "nothing loaded",
      { body: { data: [{ id: "a", loaded: false }] } },
      { state: "no_model" },
    ],
    ["an empty listing", { body: { data: [] } }, { state: "no_model" }],
    ["a rejected key", { status: 401, body: {} }, { state: "unauthorized" }],
    ["a forbidden key", { status: 403, body: {} }, { state: "unauthorized" }],
    ["a server error", { status: 500, body: {} }, { state: "stopped" }],
    ["malformed JSON", { raw: "not json" }, { state: "stopped" }],
  ])("reports %s", async (_name, models, expected) => {
    const server = await agentServer(await startUpstream(models));
    expect(await status(server)).toEqual({ ...expected, target: LOCAL });
  });

  it("reports an unreachable Studio as stopped", async () => {
    const upstream = await startUpstream();
    await upstream.stop();
    const server = await agentServer(upstream);
    expect(await status(server)).toEqual({ state: "stopped", target: LOCAL });
  });

  it("sends the local key to the local Studio", async () => {
    const upstream = await startUpstream();
    const server = await agentServer(upstream, {
      env: { UNSLOTH_API_KEY: "sk-local" },
    });
    await status(server);
    expect(upstream.requests[0]?.headers.authorization).toBe("Bearer sk-local");
  });

  it("follows a Colab assignment without leaking the local key", async () => {
    const local = await startUpstream();
    const colab = await startUpstream({
      body: { data: [{ id: "c1", loaded: true }] },
    });
    const server = await agentServer(local, {
      env: { UNSLOTH_API_KEY: "sk-local" },
      settings: { "colab.baseURL": colab.url, "assign.chat": "colab" },
    });
    expect(await status(server)).toEqual({
      state: "ready",
      model: "c1",
      target: { id: "colab", label: "Colab" },
    });
    expect(local.requests).toEqual([]);
    expect(colab.requests[0]?.headers.authorization).toBeUndefined();
  });

  it("uses local when the assigned Colab has no address", async () => {
    const upstream = await startUpstream();
    const server = await agentServer(upstream, {
      settings: { "assign.chat": "colab" },
    });
    expect(await status(server)).toMatchObject({ target: LOCAL });
  });

  it("prefers a gateway that lists its route", async () => {
    const studio = await startUpstream();
    const gateway = await startUpstream({
      body: { data: [{ id: "route-a" }] },
    });
    const server = await agentServer(studio, {
      env: {
        PENUMBRA_GATEWAY_URL: gateway.url,
        PENUMBRA_GATEWAY_MODEL: "route-a",
        PENUMBRA_GATEWAY_KEY: "gw-key",
        PENUMBRA_GATEWAY_LABEL: "GoModel",
      },
    });
    expect(await status(server)).toEqual({
      state: "ready",
      model: "route-a",
      target: { id: "gateway", label: "GoModel" },
    });
    expect(gateway.requests[0]?.headers.authorization).toBe("Bearer gw-key");
  });

  it("falls back to Studio when the gateway lacks its route", async () => {
    const studio = await startUpstream();
    const gateway = await startUpstream({ body: { data: [{ id: "other" }] } });
    const server = await agentServer(studio, {
      env: {
        PENUMBRA_GATEWAY_URL: gateway.url,
        PENUMBRA_GATEWAY_MODEL: "route-a",
      },
    });
    expect(await status(server)).toEqual({
      state: "ready",
      model: "m1",
      backend: "llama.cpp",
      target: LOCAL,
    });
  });
});

describe("chat", () => {
  it("sends the composed prompt and streams the cleaned answer", async () => {
    const upstream = await startUpstream();
    upstream.queue(
      answer("Hi <think>secret</think>  there 👍🏽\nnext line   "),
    );
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });

    expect(result.status).toBe(200);
    expect(result.headers["content-type"]).toBe("text/event-stream");
    expect(result.headers["cache-control"]).toBe("no-cache");
    expect(result.frames).toEqual([
      { event: "agent", data: { kind: "answer", text: "Hi there\nnext line" } },
      { event: "done", data: {} },
    ]);
    expect(body(upstream.chats()[0])).toEqual({
      model: "unsloth",
      messages: [
        {
          role: "system",
          content: contracts.prompts.system + identity("m1", "llama.cpp"),
        },
        ...USER,
      ],
      tools: contracts.tools.server,
      tool_choice: "auto",
      max_tokens: 2048,
      temperature: 0,
    });
    expect(upstream.chats()[0]?.headers.authorization).toBeUndefined();
  });

  it("names the configured label when the backend names none", async () => {
    const upstream = await startUpstream({
      body: { data: [{ id: "b", loaded: true }] },
    });
    const server = await agentServer(upstream, {
      env: { UNSLOTH_MODEL: "custom-model" },
    });
    await chat(server, { messages: USER });
    const sent = body(upstream.chats()[0]);
    expect(sent.model).toBe("custom-model");
    expect(sent.messages[0]?.content).toBe(
      contracts.prompts.system + identity("b", STUDIO),
    );
  });

  it("leaves the identity out when no model is ready", async () => {
    const upstream = await startUpstream({ body: { data: [] } });
    const server = await agentServer(upstream);
    await chat(server, { messages: USER });
    expect(body(upstream.chats()[0]).messages[0]?.content).toBe(
      contracts.prompts.system,
    );
  });

  it("applies the saved persona and token cap", async () => {
    const upstream = await startUpstream();
    const server = await agentServer(upstream);
    await server.request("PUT", "/agent/prompt", {
      json: { persona: "  Be brief.  ", maxTokens: 300 },
    });
    await chat(server, { messages: USER });
    const sent = body(upstream.chats()[0]);
    expect(sent.max_tokens).toBe(300);
    expect(sent.messages[0]?.content).toBe(
      `${contracts.prompts.policy} Be brief.${identity("m1", "llama.cpp")}`,
    );
  });

  it("runs server tools and syncs their writes", async () => {
    const upstream = await startUpstream();
    upstream.queue(
      toolCall(
        "create_task",
        { title: "Buy milk", priority: "high", dueAt: "2026-03-01" },
        "call_1",
        { extra: "kept" },
      ),
      answer("Done."),
    );
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });

    const created = 'Created task "Buy milk" (high priority).';
    expect(result.frames).toEqual([
      {
        event: "agent",
        data: {
          kind: "tool",
          name: "create_task",
          args: { title: "Buy milk", priority: "high", dueAt: "2026-03-01" },
          result: created,
        },
      },
      { event: "agent", data: { kind: "answer", text: "Done." } },
      { event: "done", data: {} },
    ]);
    const second = body(upstream.chats()[1]).messages.slice(2);
    expect(second).toEqual([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "create_task",
              arguments: JSON.stringify({
                title: "Buy milk",
                priority: "high",
                dueAt: "2026-03-01",
              }),
            },
            extra: "kept",
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: created },
    ]);
    const [task] = (await pull(server)).rows;
    expect(task).toMatchObject({
      title: "Buy milk",
      priority: "high",
      status: "todo",
      dueAt: "2026-03-01T00:00:00.000Z",
      rev: 1,
    });
  });

  it("lists, completes, and deletes by title", async () => {
    const upstream = await startUpstream();
    const server = await agentServer(upstream);
    await push(server, [
      syncRow({
        id: "a",
        title: "Water plants",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
      syncRow({
        id: "b",
        title: "Call Sam",
        status: "doing",
        priority: "low",
        createdAt: "2026-01-02T00:00:00.000Z",
      }),
    ]);
    upstream.queue(
      toolCall("list_tasks", {}),
      toolCall("list_tasks", { status: "doing" }),
      toolCall("list_tasks", { status: "done" }),
      toolCall("complete_task", { title: "WATER" }),
      toolCall("delete_task", { title: "call sam" }),
      toolCall("complete_task", { title: " nothing " }),
      answer("ok"),
    );
    const result = await chat(server, { messages: USER });
    const results = result.frames
      .filter((frame) => (frame.data as { kind?: string }).kind === "tool")
      .map((frame) => (frame.data as { result: string }).result);
    expect(results).toEqual([
      "- Call Sam [doing, low]\n- Water plants [todo, medium]",
      "- Call Sam [doing, low]",
      "No matching tasks.",
      'Marked "Water plants" as done.',
      'Deleted "Call Sam".',
      'No task matching " nothing ".',
    ]);
    const rows = (await pull(server)).rows;
    expect(rows.find((row) => row.id === "a")?.status).toBe("done");
    expect(rows.find((row) => row.id === "b")?.deletedAt).toEqual(
      expect.any(String),
    );
  });

  it("reports bad calls to the model as text", async () => {
    const upstream = await startUpstream();
    upstream.queue(
      toolCall("create_task", {}),
      toolCall("nope", {}),
      toolCall("complete_task", "{bad"),
      toolCall("complete_task", ""),
      answer("ok"),
    );
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });
    const tools = result.frames
      .map(
        (frame) =>
          frame.data as { kind?: string; args?: unknown; result?: string },
      )
      .filter((data) => data.kind === "tool")
      .map(({ args, result }) => [args, result]);
    expect(tools).toEqual([
      [{}, "Invalid arguments for create_task — title: Required"],
      [{}, "Unknown tool: nope"],
      [{}, "Invalid arguments for complete_task — title: Required"],
      [{}, "Invalid arguments for complete_task — title: Required"],
    ]);
  });

  it("stops at the tool-step limit", async () => {
    const upstream = await startUpstream();
    upstream.queue(
      ...Array.from({ length: 8 }, () => toolCall("list_tasks", {})),
    );
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });
    expect(upstream.chats()).toHaveLength(8);
    expect(result.frames.at(-2)).toEqual({
      event: "agent",
      data: {
        kind: "answer",
        text: "I hit the tool-step limit before finishing.",
      },
    });
  });

  it("marks an answer cut off by the token cap", async () => {
    const upstream = await startUpstream();
    upstream.queue(answer("partial", "length"));
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });
    expect(result.frames[0]).toEqual({
      event: "agent",
      data: { kind: "answer", text: "partial", truncated: true },
    });
  });

  it("streams an upstream error instead of done", async () => {
    const upstream = await startUpstream();
    upstream.queue({ status: 500, body: {} });
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });
    expect(result.frames).toEqual([
      { event: "error", data: { message: "unsloth studio responded 500" } },
    ]);
  });

  it("streams an unreachable upstream as fetch failed", async () => {
    const upstream = await startUpstream();
    await upstream.stop();
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });
    expect(result.frames).toEqual([
      { event: "error", data: { message: "fetch failed" } },
    ]);
  });

  it("abandons the upstream call when the client leaves", async () => {
    const upstream = await startUpstream();
    upstream.queue({ ...answer("late"), delayMs: 1500 });
    const server = await agentServer(upstream);
    await chat(server, { messages: USER }, { abortAfterMs: 300 });
    await new Promise((done) => setTimeout(done, 2000));
    expect(upstream.chats()).toHaveLength(1);
    expect(upstream.chats()[0]?.aborted).toBe(true);
    expect((await server.request("GET", "/health")).status).toBe(200);
  });

  it("sends keep-alive comments during a slow turn", async () => {
    const upstream = await startUpstream();
    upstream.queue({ ...answer("slow"), delayMs: 16_000 });
    const server = await agentServer(upstream);
    const result = await chat(server, { messages: USER });
    expect(result.comments).toContain(": keep-alive");
    expect(result.text.indexOf(": keep-alive")).toBeLessThan(
      result.text.indexOf("event: agent"),
    );
  }, 30_000);

  it("forwards file tools to the client and resumes with its result", async () => {
    const upstream = await startUpstream();
    upstream.queue(
      toolCall("read_file", { path: "/notes/a.md" }),
      toolCall("write_file", { path: "/notes/b.md", content: "x" }),
      answer("Read it."),
    );
    const server = await agentServer(upstream);
    const calls: unknown[] = [];
    const result = await chat(
      server,
      {
        messages: USER,
        client: { tools: ["read_file", "not_a_tool"], roots: ["/notes"] },
      },
      {
        onFrame: async (frame) => {
          if (frame.event !== "client_tool") return;
          const call = frame.data as { id: string };
          calls.push(frame.data);
          await server.request("POST", "/agent/tool-result", {
            json: { id: call.id, result: "file body" },
          });
        },
      },
    );

    const sent = body(upstream.chats()[0]);
    const readFile = contracts.tools.client.find(
      (tool) => tool.function.name === "read_file",
    );
    expect(sent.tools).toEqual([...contracts.tools.server, readFile]);
    expect(sent.messages[0]?.content).toBe(
      `${contracts.prompts.system} ${contracts.prompts.filesPolicyTemplate.replace("{roots}", '"/notes"')}${identity("m1", "llama.cpp")}`,
    );
    expect(calls).toEqual([
      {
        id: expect.any(String),
        name: "read_file",
        args: { path: "/notes/a.md" },
      },
    ]);
    const tools = result.frames
      .map(
        (frame) =>
          frame.data as { kind?: string; name?: string; result?: string },
      )
      .filter((data) => data.kind === "tool")
      .map(({ name, result }) => [name, result]);
    expect(tools).toEqual([
      ["read_file", "file body"],
      ["write_file", "Unknown tool: write_file"],
    ]);
  });

  it("advertises no file tools without shared folders", async () => {
    const upstream = await startUpstream();
    const server = await agentServer(upstream);
    await chat(server, {
      messages: USER,
      client: { tools: ["read_file"], roots: [] },
    });
    const sent = body(upstream.chats()[0]);
    expect(sent.tools).toEqual(contracts.tools.server);
    expect(sent.messages[0]?.content).toBe(
      contracts.prompts.system + identity("m1", "llama.cpp"),
    );
  });

  it("answers tool results it is not waiting for", async () => {
    const server = await agentServer(await startUpstream());
    const unknown = await server.request("POST", "/agent/tool-result", {
      json: { id: randomUUID(), result: "x" },
    });
    expect(unknown.status).toBe(404);
    expect(unknown.json()).toEqual({ error: "unknown_call" });
    const bad = await server.request("POST", "/agent/tool-result", {
      json: { id: "not-a-uuid", result: "x" },
    });
    expect(bad.status).toBe(400);
    expect(bad.json()).toEqual({ error: "bad_request" });
  });

  it.each([
    ["no messages", {}],
    ["a system message", { messages: [{ role: "system", content: "x" }] }],
    ["non-text content", { messages: [{ role: "user", content: 1 }] }],
    [
      "too many client tools",
      {
        messages: USER,
        client: {
          tools: Array.from({ length: 33 }, () => "read_file"),
          roots: ["/a"],
        },
      },
    ],
    ["an empty root", { messages: USER, client: { tools: [], roots: [""] } }],
  ])("refuses a chat with %s", async (_name, json) => {
    const server = await agentServer(await startUpstream());
    const response = await server.request("POST", "/agent/chat", { json });
    expect(response.status).toBe(400);
    expect(response.json()).toEqual({ error: "bad_request" });
  });
});

describe("gateway", () => {
  const gatewayEnv = (url: string) => ({
    PENUMBRA_GATEWAY_URL: url,
    PENUMBRA_GATEWAY_MODEL: "route-a",
    PENUMBRA_GATEWAY_KEY: "gw-key",
    PENUMBRA_GATEWAY_LABEL: "GoModel",
  });

  it("sends chat to the route with the gateway's identity line", async () => {
    const studio = await startUpstream();
    const gateway = await startUpstream({
      body: { data: [{ id: "route-a" }] },
    });
    const server = await agentServer(studio, { env: gatewayEnv(gateway.url) });
    await chat(server, { messages: USER });
    const sent = body(gateway.chats()[0]);
    expect(sent.model).toBe("route-a");
    expect(sent.max_tokens).toBe(8192);
    expect(sent.messages[0]?.content).toBe(
      contracts.prompts.system + routedIdentity("route-a", "GoModel"),
    );
    expect(gateway.chats()[0]?.headers.authorization).toBe("Bearer gw-key");
    expect(studio.chats()).toEqual([]);
  });

  it("reports usage from the gateway's counters", async () => {
    const gateway = await startUpstream();
    gateway.admin["/admin/rate-limits"] = {
      body: {
        rate_limits: [
          {
            subject: "openai",
            period_seconds: 60,
            max_requests: 10,
            requests_used: 3,
            max_tokens: 1000,
            window_end: "2026-11-21T00:01:00Z",
          },
          { subject: "none", period_seconds: 1, window_end: "x" },
        ],
        server_time: "2026-11-21T00:00:00Z",
      },
    };
    gateway.admin["/admin/usage/summary"] = {
      body: { total_requests: 5, total_tokens: 42 },
    };
    const server = await agentServer(await startUpstream(), {
      env: { ...gatewayEnv(gateway.url), TZ: "America/Vancouver" },
    });
    const response = await server.request("GET", "/agent/usage");
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({
      limits: [
        {
          subject: "openai",
          periodSeconds: 60,
          resetsAt: "2026-11-21T00:01:00Z",
          unit: "requests",
          used: 3,
          max: 10,
        },
        {
          subject: "openai",
          periodSeconds: 60,
          resetsAt: "2026-11-21T00:01:00Z",
          unit: "tokens",
          used: 0,
          max: 1000,
        },
      ],
      today: { requests: 5, tokens: 42 },
      serverTime: "2026-11-21T00:00:00Z",
    });
    const summary = gateway.requests.find((request) =>
      request.path.startsWith("/admin/usage/summary"),
    );
    expect(summary?.path).toBe("/admin/usage/summary?days=1");
    expect(summary?.headers["x-gomodel-timezone"]).toBe("America/Vancouver");
    expect(summary?.headers.authorization).toBe("Bearer gw-key");
  });

  it("answers 502 when the gateway fails and 404 without one", async () => {
    const gateway = await startUpstream();
    gateway.admin["/admin/rate-limits"] = { status: 500, body: {} };
    const server = await agentServer(await startUpstream(), {
      env: gatewayEnv(gateway.url),
    });
    const failed = await server.request("GET", "/agent/usage");
    expect(failed.status).toBe(502);
    expect(failed.json()).toEqual({ error: "gateway_unavailable" });

    const plain = await agentServer(await startUpstream());
    const missing = await plain.request("GET", "/agent/usage");
    expect(missing.status).toBe(404);
    expect(missing.json()).toEqual({ error: "no_gateway" });
  });
});

describe("agent route access", () => {
  const routes: [string, string][] = [
    ["GET", "/agent/status"],
    ["GET", "/agent/usage"],
    ["GET", "/agent/prompt"],
    ["PUT", "/agent/prompt"],
    ["DELETE", "/agent/prompt"],
    ["POST", "/agent/chat"],
    ["POST", "/agent/tool-result"],
  ];

  it.each(routes)("gates %s %s", async (method, path) => {
    const upstream = await startUpstream();
    const remote = await agentServer(upstream, {
      env: { PENUMBRA_TRUST_PROXY: "1" },
    });
    const json = method === "GET" || method === "DELETE" ? undefined : {};
    const refused = await remote.request(method, path, {
      headers: { "x-forwarded-for": "203.0.113.9" },
      json,
    });
    expect(refused.status).toBe(403);

    const secret = await agentServer(upstream, {
      env: { PENUMBRA_AGENT_TOKEN: "secret" },
    });
    const unauthorized = await secret.request(method, path, { json });
    expect(unauthorized.status).toBe(401);
  });

  it("keeps CORS headers on the event stream", async () => {
    const server = await agentServer(await startUpstream());
    const result = await chat(
      server,
      { messages: USER },
      { headers: { origin: "http://localhost:5173" } },
    );
    expect(result.headers["access-control-allow-origin"]).toBe(
      "http://localhost:5173",
    );
  });
});
