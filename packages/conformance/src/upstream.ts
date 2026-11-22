import http from "node:http";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";
import type { TestServer } from "./harness";

export interface Reply {
  status?: number;
  body?: unknown;
  raw?: string;
  delayMs?: number;
}

export interface Recorded {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
  aborted: boolean;
}

export interface FakeUpstream {
  url: string;
  requests: Recorded[];
  chats(): Recorded[];
  models: Reply;
  admin: Record<string, Reply>;
  queue(...replies: Reply[]): void;
  stop(): Promise<void>;
}

const running = new Set<http.Server>();

export function answer(content: string, finish = "stop"): Reply {
  return {
    body: { choices: [{ message: { content }, finish_reason: finish }] },
  };
}

export function toolCall(
  name: string,
  args: unknown,
  id = `call_${name}`,
  extra: Record<string, unknown> = {},
): Reply {
  return {
    body: {
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id,
                type: "function",
                function: {
                  name,
                  arguments:
                    typeof args === "string" ? args : JSON.stringify(args),
                },
                ...extra,
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    },
  };
}

/** A scripted OpenAI-compatible backend that records every request. */
export async function startUpstream(
  models: Reply = { body: { data: [{ id: "m1", owned_by: "llamacpp" }] } },
): Promise<FakeUpstream> {
  const requests: Recorded[] = [];
  const replies: Reply[] = [];
  const upstream: FakeUpstream = {
    url: "",
    requests,
    chats: () => requests.filter((r) => r.path === "/v1/chat/completions"),
    models,
    admin: {},
    queue: (...next) => replies.push(...next),
    stop: () =>
      new Promise((done) => {
        running.delete(server);
        server.closeAllConnections();
        server.close(() => done());
      }),
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const record: Recorded = {
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: text ? JSON.parse(text) : undefined,
        aborted: false,
      };
      requests.push(record);
      res.on("close", () => {
        if (!res.writableFinished) record.aborted = true;
      });

      const path = (req.url ?? "").split("?")[0];
      const reply =
        path === "/v1/models"
          ? upstream.models
          : path === "/v1/chat/completions"
            ? (replies.shift() ?? answer("ok"))
            : (upstream.admin[path ?? ""] ?? { status: 404, body: {} });

      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(reply.status ?? 200, {
          "content-type": "application/json",
        });
        res.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  running.add(server);
  upstream.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return upstream;
}

export async function stopAllUpstreams(): Promise<void> {
  await Promise.all(
    [...running].map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    ),
  );
  running.clear();
}

/** Writes compute target settings before a server opens the database. */
export function seedSettings(
  dbPath: string,
  settings: Record<string, string>,
): void {
  const db = new Database(dbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS lab_settings (
  key text PRIMARY KEY NOT NULL,
  value text NOT NULL
);`);
  const insert = db.prepare(
    "INSERT INTO lab_settings (key, value) VALUES (?, ?)",
  );
  for (const [key, value] of Object.entries(settings)) insert.run(key, value);
  db.close();
}

export interface SseFrame {
  event: string;
  data: unknown;
}

export interface ChatResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  frames: SseFrame[];
  comments: string[];
  text: string;
}

export interface ChatOptions {
  headers?: Record<string, string>;
  onFrame?: (frame: SseFrame) => void | Promise<void>;
  abortAfterMs?: number;
}

/** POST /agent/chat and read the event stream to its end. */
export function chat(
  server: TestServer,
  body: unknown,
  { headers = {}, onFrame, abortAfterMs }: ChatOptions = {},
): Promise<ChatResult> {
  const payload = JSON.stringify(body);
  return new Promise((done, fail) => {
    const frames: SseFrame[] = [];
    const comments: string[] = [];
    let buffer = "";
    let text = "";
    let status = 0;
    let responseHeaders: http.IncomingHttpHeaders = {};
    const finish = () =>
      done({ status, headers: responseHeaders, frames, comments, text });
    const request = http.request(
      {
        agent: false,
        headers: {
          "content-length": String(Buffer.byteLength(payload)),
          "content-type": "application/json",
          ...headers,
        },
        host: "127.0.0.1",
        method: "POST",
        path: "/agent/chat",
        port: server.port,
      },
      (response) => {
        status = response.statusCode ?? 0;
        responseHeaders = response.headers;
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          buffer += chunk;
          let end = buffer.indexOf("\n\n");
          while (end !== -1) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            end = buffer.indexOf("\n\n");
            const lines = block.split("\n");
            if (lines.every((line) => line.startsWith(":"))) {
              comments.push(...lines);
              continue;
            }
            const event = lines
              .find((line) => line.startsWith("event: "))
              ?.slice("event: ".length);
            const data = lines
              .find((line) => line.startsWith("data: "))
              ?.slice("data: ".length);
            if (event === undefined) continue;
            const frame = { event, data: data ? JSON.parse(data) : undefined };
            frames.push(frame);
            void onFrame?.(frame);
          }
        });
        response.on("end", finish);
        response.on("close", finish);
      },
    );
    request.on("error", (error) => {
      if (abortAfterMs !== undefined) finish();
      else fail(error);
    });
    request.end(payload);
    if (abortAfterMs !== undefined) {
      setTimeout(() => request.destroy(), abortAfterMs);
    }
  });
}
