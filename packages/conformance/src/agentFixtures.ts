import { resolve } from "node:path";
import {
  clampMaxTokens,
  fetchWeather,
  normalizeBaseUrl,
  OpenAiEngine,
  pickLoadedModel,
  type SyncTask,
} from "@penumbra/shared";
import Database from "better-sqlite3";
import { createServerTools } from "../../../apps/server/src/agent/tools";
import { createServerTaskStore } from "../../../apps/server/src/store/tasks";
import { createTaskSyncStore } from "../../../apps/server/src/sync/store";
import { servingBackend } from "../../shared/src/engine/catalog";

export const AGENT_FIXTURES_PATH = resolve(
  import.meta.dirname,
  "../../../contracts/agent-fixtures.json",
);

/** Dates without an offset are local time, so the corpus pins one zone. */
export const FIXTURE_TIME_ZONE = "America/Vancouver";

const SEED: Partial<SyncTask>[] = [
  { id: "a", title: "Water plants", createdAt: "2026-01-01T00:00:00.000Z" },
  {
    id: "b",
    title: "Call Sam",
    status: "doing",
    priority: "low",
    createdAt: "2026-01-02T00:00:00.000Z",
  },
  { id: "c", title: "École forms", createdAt: "2026-01-03T00:00:00.000Z" },
  { id: "e", title: "Call", createdAt: "2026-01-01T12:00:00.000Z" },
  { id: "d", title: "İstanbul trip", createdAt: "2026-01-04T00:00:00.000Z" },
];

const TOOL_CALLS: [string, unknown][] = [
  ["create_task", { title: "Buy milk" }],
  ["create_task", { title: "Buy milk", priority: "high", notes: "2%" }],
  ["create_task", { title: "x".repeat(200) }],
  ["create_task", { title: "x".repeat(201) }],
  ["create_task", { title: "" }],
  ["create_task", { title: 5 }],
  ["create_task", { title: null }],
  ["create_task", {}],
  ["create_task", { title: "t", priority: "urgent" }],
  ["create_task", { title: "t", priority: null }],
  ["create_task", { title: "t", notes: "n".repeat(10_001) }],
  ["create_task", { title: "t", notes: 5, priority: 1 }],
  ["create_task", { title: "t", unknown: true }],
  ["create_task", []],
  ["create_task", "text"],
  ["create_task", null],
  ...[
    "2026-03-01",
    "2026-03-01T09:30",
    "2026-03-01T09:30:15",
    "2026-03-01T09:30:15.5",
    "2026-03-01T09:30Z",
    "2026-03-01T09:30:00+02:00",
    "2026-03-01T09:30:00.123-0700",
    "2026-03-01 09:30",
    "2026-03",
    "2026",
    "+002026-03-01",
    "2026-02-30",
    "2026-13-01",
    "2026-03-01T24:00",
    "March 1, 2026",
    "1 March 2026",
    "Mar 1 2026 9:30 AM",
    "2026/03/01",
    "03/01/2026",
    "Sun, 01 Mar 2026 09:30:00 GMT",
    "tomorrow",
    "",
    "275760-09-13",
  ].map((dueAt): [string, unknown] => ["create_task", { title: "t", dueAt }]),
  ["create_task", { title: "t", dueAt: 5 }],
  ["list_tasks", {}],
  ["list_tasks", { status: "doing" }],
  ["list_tasks", { status: "done" }],
  ["list_tasks", { status: "blocked" }],
  ["complete_task", { title: "WATER" }],
  ["complete_task", { title: "water plants" }],
  ["complete_task", { title: "  call  " }],
  ["complete_task", { title: "CALL" }],
  ["complete_task", { title: "all s" }],
  ["complete_task", { title: "école" }],
  ["complete_task", { title: "i̇stanbul" }],
  ["complete_task", { title: "istanbul" }],
  ["complete_task", { title: "nothing" }],
  ["complete_task", { title: "" }],
  ["delete_task", { title: "Call" }],
  ["delete_task", { title: "nothing" }],
  ["get_weather", { location: "" }],
  ["get_weather", { location: "x".repeat(201) }],
  ["unknown_tool", {}],
];

async function toolCase(name: string, args: unknown) {
  const db = new Database(":memory:");
  const sync = createTaskSyncStore(db);
  sync.push(
    SEED.map((row) => ({
      userId: "local",
      notes: null,
      priority: "medium",
      status: "todo",
      dueAt: null,
      updatedAt: "2026-01-05T00:00:00.000Z",
      deletedAt: null,
      rev: null,
      ...row,
    })) as SyncTask[],
  );
  const store = createServerTaskStore(db, sync);
  const tools = createServerTools(store);
  const result = await tools.runTool(name, args as Record<string, unknown>);
  const tasks = sync
    .pull(0)
    .rows.map(({ id, title, notes, priority, status, dueAt, deletedAt }) => ({
      id: SEED.some((row) => row.id === id) ? id : "new",
      title,
      notes,
      priority,
      status,
      dueAt,
      deleted: deletedAt !== null,
    }));
  db.close();
  return { name, args, result, tasks };
}

const ANSWERS = [
  "plain",
  "  padded  ",
  "Hi <think>secret</think>  there",
  "<think>\nmulti\nline\n</think>\n\nAnswer",
  "<think>a</think>b<think>c</think>d",
  "<think>unclosed answer",
  "Done 👍🏽 now",
  "Family 👨‍👩‍👧 trip",
  "Flags 🇨🇦 and keycap 1️⃣",
  "Marks © ® ™ ‼ ⌛ ☀️",
  "Tabs\t\tand  spaces  \nline two   \t\nthree",
  "Smile 😀😀😀",
  "Hearts ❤️‍🔥 ♥",
  "",
];

async function cleanAnswer(content: string): Promise<string> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const payload = String(url).endsWith("/v1/models")
      ? { data: [] }
      : { choices: [{ message: { content }, finish_reason: "stop" }] };
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;
  try {
    const engine = new OpenAiEngine({
      bindings: { tools: [], system: "s", runTool: async () => "" },
      baseURL: "http://fixture.test",
      model: "m",
    });
    for await (const event of engine.runAgent([])) {
      if (event.kind === "answer") return event.text;
    }
    return "";
  } finally {
    globalThis.fetch = original;
  }
}

type FakeResponse =
  | { status: number; body?: unknown; raw?: string }
  | { throws: "timeout" | "network" };

const GEO_PARIS = {
  results: [
    {
      name: "Paris",
      latitude: 48.85341,
      longitude: 2.3488,
      country: "France",
      admin1: "Île-de-France",
    },
  ],
};

const WEATHER: [string, string, FakeResponse, FakeResponse?][] = [
  [
    "full report",
    "  Paris & Co/ö+ ",
    { status: 200, body: GEO_PARIS },
    {
      status: 200,
      body: {
        current: {
          temperature_2m: 12.5,
          apparent_temperature: 10.2,
          weather_code: 61,
          wind_speed_10m: 14.5,
        },
      },
    },
  ],
  [
    "negative halves",
    "Oslo",
    {
      status: 200,
      body: { results: [{ name: "Oslo", latitude: 59.9, longitude: 10.75 }] },
    },
    {
      status: 200,
      body: {
        current: {
          temperature_2m: -2.5,
          apparent_temperature: -2.4,
          weather_code: 99,
        },
      },
    },
  ],
  [
    "unknown code and empty labels",
    "Somewhere",
    {
      status: 200,
      body: {
        results: [{ latitude: 0, longitude: -0.5, admin1: "", country: "" }],
      },
    },
    { status: 200, body: { current: { temperature_2m: 0, weather_code: 42 } } },
  ],
  ["no place", "Nowhere", { status: 200, body: { results: [] } }],
  ["no results key", "Nowhere", { status: 200, body: {} }],
  [
    "missing longitude",
    "Half",
    { status: 200, body: { results: [{ latitude: 1 }] } },
  ],
  [
    "no conditions",
    "Paris",
    { status: 200, body: GEO_PARIS },
    { status: 200, body: { current: {} } },
  ],
  ["geocoder refused", "Paris", { status: 503, body: {} }],
  [
    "forecast refused",
    "Paris",
    { status: 200, body: GEO_PARIS },
    { status: 429, body: {} },
  ],
  ["timeout", "Paris", { throws: "timeout" }],
  ["no network", "Paris", { throws: "network" }],
  ["malformed JSON", "Paris", { status: 200, raw: "not json" }],
];

async function weatherCase(
  name: string,
  location: string,
  geocode: FakeResponse,
  forecast?: FakeResponse,
) {
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    const reply = urls.length === 1 ? geocode : forecast;
    if (!reply) throw new Error("unexpected request");
    if ("throws" in reply) {
      if (reply.throws === "timeout") {
        throw new DOMException("timed out", "TimeoutError");
      }
      throw new TypeError("fetch failed");
    }
    return new Response(reply.raw ?? JSON.stringify(reply.body ?? {}), {
      status: reply.status,
    });
  }) as typeof fetch;
  try {
    const result = await fetchWeather({ location });
    return {
      name,
      location,
      geocode,
      forecast: forecast ?? null,
      urls,
      result,
    };
  } finally {
    globalThis.fetch = original;
  }
}

export async function renderAgentFixtures(): Promise<string> {
  process.env.TZ = FIXTURE_TIME_ZONE;
  const tools = [];
  for (const [name, args] of TOOL_CALLS) tools.push(await toolCase(name, args));
  const answers = [];
  for (const content of ANSWERS) {
    answers.push({ content, text: await cleanAnswer(content) });
  }
  const weather = [];
  for (const [name, location, geocode, forecast] of WEATHER) {
    weather.push(await weatherCase(name, location, geocode, forecast));
  }
  const fixtures = {
    formatVersion: 1,
    timeZone: FIXTURE_TIME_ZONE,
    seed: SEED,
    tools,
    answers,
    weather,
    clampMaxTokens: [
      0,
      127,
      128,
      300.4,
      300.5,
      8192,
      8193,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ].map((value) => ({
      value: Number.isNaN(value)
        ? "NaN"
        : value === Number.POSITIVE_INFINITY
          ? "Infinity"
          : value,
      clamped: clampMaxTokens(value),
    })),
    baseUrls: [
      "127.0.0.1:8888",
      " http://host:1/ ",
      "https://a.test///",
      "HTTP://Upper.test",
      "ftp://x",
      "localhost",
      "",
      "a+b.c-d://x",
      "1http://x",
    ].map((url) => ({ url, normalized: normalizeBaseUrl(url) })),
    catalogs: [
      [],
      [{ id: "a" }, { id: "b" }],
      [
        { id: "a", loaded: false },
        { id: "b", loaded: true },
      ],
      [{ id: "a", loaded: false }],
      [{ loaded: true }, { id: "b", loaded: true }],
      [{ id: "a", loaded: "yes" }, { id: "b" }],
      [{ id: "a", owned_by: "llamacpp" }],
      [{ id: "a", owned_by: "  " }],
      [{ id: "a", owned_by: " custom " }],
    ].map((entries) => {
      const model = pickLoadedModel(entries as never);
      return {
        entries,
        model: model ?? null,
        backend: (model && servingBackend(entries as never, model)) ?? null,
      };
    }),
  };
  return `${JSON.stringify(fixtures, null, 2)}\n`;
}
