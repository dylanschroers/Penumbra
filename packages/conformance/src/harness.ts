import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingHttpHeaders } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SyncTask } from "@penumbra/shared";

const ROOT = resolve(import.meta.dirname, "../../..");
const STARTUP_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 3_000;

export const REFERENCE_COMMAND = [
  process.execPath,
  join(ROOT, "apps/server/dist/main.js"),
];

export function targetCommand(): string[] {
  const raw = process.env.PENUMBRA_SERVER_CMD?.trim();
  if (!raw) return REFERENCE_COMMAND;
  return raw
    .split(/\s+/)
    .map((part, index) =>
      index === 0 && part.includes("/") ? resolve(ROOT, part) : part,
    );
}

export interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json<T>(): T;
}

export interface RequestOptions {
  headers?: Record<string, string | string[]>;
  json?: unknown;
  body?: string;
}

export interface TestServer {
  port: number;
  dbPath: string;
  request(
    method: string,
    path: string,
    options?: RequestOptions,
  ): Promise<HttpResponse>;
  stop(): Promise<void>;
}

export interface StartOptions {
  command?: string[];
  dbPath?: string;
  env?: Record<string, string>;
}

interface Running {
  child: ChildProcess;
  exited: Promise<number | null>;
}

const running = new Set<Running>();
const directories = new Set<string>();

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "penumbra-conformance-"));
  directories.add(directory);
  return directory;
}

export function temporaryDbPath(): string {
  return join(temporaryDirectory(), "server.db");
}

export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address && typeof address === "object") done(address.port);
        else fail(new Error("no port assigned"));
      });
    });
  });
}

function send(
  port: number,
  method: string,
  path: string,
  { headers = {}, json, body }: RequestOptions = {},
): Promise<HttpResponse> {
  const payload = json === undefined ? body : JSON.stringify(json);
  const requestHeaders = {
    ...(json === undefined ? {} : { "content-type": "application/json" }),
    ...(payload === undefined
      ? {}
      : { "content-length": String(Buffer.byteLength(payload)) }),
    ...headers,
  };
  return new Promise((done, fail) => {
    const request = http.request(
      {
        agent: false,
        headers: requestHeaders,
        host: "127.0.0.1",
        method,
        path,
        port,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          done({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text,
            json: <T>() => JSON.parse(text) as T,
          });
        });
      },
    );
    request.on("error", fail);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

function launch(port: number, options: StartOptions, dbPath: string) {
  const [program, ...args] = options.command ?? targetCommand();
  if (!program) throw new Error("server command is empty");
  const cwd = temporaryDirectory();
  const child = spawn(program, args, {
    cwd,
    env: {
      DB_PATH: dbPath,
      HOME: cwd,
      PATH: process.env.PATH ?? "",
      PORT: String(port),
      ...options.env,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-4_000);
  });
  const exited = new Promise<number | null>((done) => {
    child.once("exit", (code) => done(code));
    child.once("error", () => done(null));
  });
  const entry: Running = { child, exited };
  running.add(entry);
  void exited.then(() => running.delete(entry));
  return { entry, stderr: () => stderr };
}

async function stopProcess({ child, exited }: Running): Promise<void> {
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
  await exited;
  clearTimeout(timer);
}

export async function startServer(
  options: StartOptions = {},
): Promise<TestServer> {
  const port = await freePort();
  const dbPath = options.dbPath ?? temporaryDbPath();
  const { entry, stderr } = launch(port, options, dbPath);
  let hasExited = false;
  void entry.exited.then(() => {
    hasExited = true;
  });

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  for (;;) {
    if (hasExited) throw new Error(`server exited early: ${stderr()}`);
    try {
      const health = await send(port, "GET", "/health");
      if (health.status === 200) break;
    } catch {}
    if (Date.now() > deadline) {
      await stopProcess(entry);
      throw new Error(`server did not start: ${stderr()}`);
    }
    await new Promise((done) => setTimeout(done, 20));
  }

  return {
    port,
    dbPath,
    request: (method, path, requestOptions) =>
      send(port, method, path, requestOptions),
    stop: () => stopProcess(entry),
  };
}

export async function bootExitCode(
  env: Record<string, string>,
): Promise<number | null> {
  const port = await freePort();
  const { entry } = launch(port, { env }, temporaryDbPath());
  const timer = setTimeout(() => entry.child.kill("SIGKILL"), 5_000);
  const code = await entry.exited;
  clearTimeout(timer);
  return code;
}

export async function stopAllServers(): Promise<void> {
  await Promise.all([...running].map(stopProcess));
  for (const directory of directories) {
    rmSync(directory, { force: true, recursive: true });
  }
  directories.clear();
}

let nextId = 0;

export function syncRow(overrides: Partial<SyncTask> = {}): SyncTask {
  nextId += 1;
  return {
    id: `task-${nextId}`,
    userId: "local",
    title: "A task",
    notes: null,
    priority: "medium",
    status: "todo",
    dueAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    rev: null,
    ...overrides,
  };
}

export interface PullResult {
  rows: SyncTask[];
  cursor: number | null;
  serverId: string;
}

export interface PushResult {
  cursor: number;
  serverId: string;
}

export async function pull(server: TestServer, since = 0): Promise<PullResult> {
  const response = await server.request("GET", `/sync/tasks?since=${since}`);
  if (response.status !== 200) throw new Error(`pull: ${response.status}`);
  return response.json<PullResult>();
}

export async function push(
  server: TestServer,
  rows: unknown[],
): Promise<PushResult> {
  const response = await server.request("POST", "/sync/tasks", {
    json: { rows },
  });
  if (response.status !== 200) throw new Error(`push: ${response.status}`);
  return response.json<PushResult>();
}
