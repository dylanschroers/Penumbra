import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTargetStore, type TargetStore } from "../compute/targets";
import { UnslothEngine } from "./UnslothEngine";

// The protocol loop is tested in OpenAiEngine's tests; this covers Tier 1
// config only.
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function res(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

const bindings = { tools: [], system: "sys", runTool: vi.fn() };

async function probe(engine: UnslothEngine) {
  mockFetch.mockResolvedValueOnce(res({ data: [] }));
  await engine.getStatus();
  const [url, init] = mockFetch.mock.calls[0] ?? [];
  return { url, headers: (init?.headers ?? {}) as Record<string, string> };
}

beforeEach(() => mockFetch.mockReset());

describe("UnslothEngine", () => {
  it("defaults to Studio's address when the environment is empty", async () => {
    const { url } = await probe(new UnslothEngine({ bindings, env: {} }));
    expect(url).toBe("http://127.0.0.1:8888/v1/models");
  });

  it("reads address, model, and key from the environment", async () => {
    const engine = new UnslothEngine({
      bindings,
      env: {
        UNSLOTH_BASE_URL: "http://gpu-host:8888",
        UNSLOTH_MODEL: "gpt-oss-20b",
        UNSLOTH_API_KEY: "sk-unsloth-abc",
      },
    });
    const { url, headers } = await probe(engine);

    expect(url).toBe("http://gpu-host:8888/v1/models");
    expect(headers.Authorization).toBe("Bearer sk-unsloth-abc");

    // Routed by URL: a turn reads /v1/models before the chat call.
    mockFetch.mockImplementation(async (target: string) =>
      String(target).includes("/v1/models")
        ? res({ data: [] })
        : res({ choices: [{ message: { content: "hi" } }] }),
    );
    await engine.runAgent([{ role: "user", content: "x" }]).next();
    const chat = mockFetch.mock.calls.find((c) =>
      String(c[0]).includes("/v1/chat/completions"),
    );
    const body = JSON.parse(chat?.[1]?.body as string);
    expect(body.model).toBe("gpt-oss-20b");
  });

  it("prefers explicit config over the environment", async () => {
    const { url, headers } = await probe(
      new UnslothEngine({
        bindings,
        baseURL: "http://explicit:9000",
        apiKey: "sk-explicit",
        env: {
          UNSLOTH_BASE_URL: "http://from-env:8888",
          UNSLOTH_API_KEY: "sk-from-env",
        },
      }),
    );
    expect(url).toBe("http://explicit:9000/v1/models");
    expect(headers.Authorization).toBe("Bearer sk-explicit");
  });

  // Studio rejects an empty bearer as malformed.
  it("omits the Authorization header when no key is configured", async () => {
    const { headers } = await probe(new UnslothEngine({ bindings, env: {} }));
    expect(headers.Authorization).toBeUndefined();
  });

  it("waits longer for a status probe than the localhost default", async () => {
    const engine = new UnslothEngine({ bindings, env: {} });
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_url: string, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      return Promise.resolve(res({ data: [] }));
    });

    await engine.getStatus();
    // AbortSignal.timeout exposes no duration; check it outlives the 1.5s default.
    await new Promise((r) => setTimeout(r, 1800));
    expect(signal?.aborted).toBe(false);
  });

  it("allows more tool steps than the Tier-0 default", async () => {
    const runTool = vi.fn().mockResolvedValue("ok");
    mockFetch.mockResolvedValue(
      res({
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                { id: "c1", function: { name: "list_tasks", arguments: "{}" } },
              ],
            },
          },
        ],
      }),
    );

    const engine = new UnslothEngine({
      bindings: { tools: [], system: "sys", runTool },
      env: {},
    });
    for await (const _ of engine.runAgent([{ role: "user", content: "x" }]));
    expect(runTool).toHaveBeenCalledTimes(8);
  });
});

describe("UnslothEngine with a resolved compute target", () => {
  const env = {
    UNSLOTH_BASE_URL: "http://local-studio:8888",
    UNSLOTH_API_KEY: "sk-local-env",
  };

  function chatEngine(configure: (targets: TargetStore) => void) {
    const targets = createTargetStore(new Database(":memory:"), env);
    configure(targets);
    return new UnslothEngine({ bindings, env, ...targets.resolve("chat") });
  }

  it("never sends the local key to a Colab target that has none", async () => {
    const engine = chatEngine((targets) => {
      targets.set("colab", { baseURL: "https://tunnel.example.test" });
      targets.assign("chat", "colab");
    });
    const { url, headers } = await probe(engine);
    expect(url).toBe("https://tunnel.example.test/v1/models");
    expect(headers.Authorization).toBeUndefined();
  });

  it("sends no key once the local key is cleared in settings", async () => {
    const engine = chatEngine((targets) => {
      targets.set("local", { apiKey: "" });
    });
    const { headers } = await probe(engine);
    expect(headers.Authorization).toBeUndefined();
  });

  it("still uses the local environment key by default", async () => {
    const { headers } = await probe(chatEngine(() => {}));
    expect(headers.Authorization).toBe("Bearer sk-local-env");
  });
});
