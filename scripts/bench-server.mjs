import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const USAGE =
  "usage: node scripts/bench-server.mjs [port] [-- command [args...]]";
const STARTUP_TIMEOUT_MS = 30_000;
const TASK_COUNT = 5_000;
const PUSH_BATCH = 200;
const MIXED_REQUESTS = 2_000;
const MIXED_CONCURRENCY = 32;

const args = process.argv.slice(2);
const separator = args.indexOf("--");
const options = separator === -1 ? args : args.slice(0, separator);
const command =
  separator === -1
    ? ["apps/server-rs/target/release/penumbra-server"]
    : args.slice(separator + 1);
const port = Number(options[0] ?? 3194);
if (options.length > 1 || !Number.isInteger(port) || command.length === 0) {
  console.error(USAGE);
  process.exit(2);
}

const root = resolve(import.meta.dirname, "..");
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), "penumbra-bench-"));
const started = performance.now();
const child = spawn(command[0], command.slice(1), {
  cwd: root,
  env: { ...process.env, PORT: String(port), DB_PATH: join(dir, "bench.db") },
  stdio: "ignore",
});
let exited = false;
child.once("exit", () => {
  exited = true;
});
child.once("error", () => {
  exited = true;
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const rssMb = () =>
  Math.round(
    Number(
      execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)]).toString(),
    ) / 1024,
  );

function task(index) {
  const at = new Date(1_800_000_000_000 + index).toISOString();
  return {
    id: `task-${index}`,
    userId: "local",
    title: `Benchmark task ${index}`,
    notes: "A short note attached to this task.",
    priority: "medium",
    status: "todo",
    dueAt: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    rev: null,
  };
}

async function push(rows) {
  const response = await fetch(`${base}/sync/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rows }),
  });
  if (!response.ok) throw new Error(`push failed: ${response.status}`);
  await response.arrayBuffer();
}

async function pull(since) {
  const response = await fetch(`${base}/sync/tasks?since=${since}`);
  if (!response.ok) throw new Error(`pull failed: ${response.status}`);
  return response.json();
}

async function latency(count, work) {
  const samples = [];
  for (let index = 0; index < count; index++) {
    const start = performance.now();
    await work(index);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const percentile = (value) =>
    Number(
      samples[
        Math.min(samples.length - 1, Math.floor(samples.length * value))
      ].toFixed(2),
    );
  return { p50Ms: percentile(0.5), p99Ms: percentile(0.99) };
}

async function waitForServer() {
  while (performance.now() - started < STARTUP_TIMEOUT_MS) {
    if (exited) throw new Error("server exited during startup");
    try {
      await pull(0);
      return Math.round(performance.now() - started);
    } catch {
      await sleep(10);
    }
  }
  throw new Error("server did not start in time");
}

let code = 0;
try {
  const startupMs = await waitForServer();
  await sleep(1_000);
  const idleRssMb = rssMb();

  for (let offset = 0; offset < TASK_COUNT; offset += PUSH_BATCH) {
    await push(
      Array.from({ length: PUSH_BATCH }, (_, index) => task(offset + index)),
    );
  }
  const { rows, cursor } = await pull(0);
  if (rows.length !== TASK_COUNT) {
    throw new Error(`expected ${TASK_COUNT} tasks, got ${rows.length}`);
  }

  const noChangePull = await latency(1_000, () => pull(cursor));
  const pushOneTask = await latency(500, (index) =>
    push([
      {
        ...task(index),
        updatedAt: new Date(1_900_000_000_000 + index).toISOString(),
      },
    ]),
  );
  const fullPull = await latency(30, () => pull(0));

  const mixedStart = performance.now();
  let nextRequest = 0;
  await Promise.all(
    Array.from({ length: MIXED_CONCURRENCY }, async () => {
      while (nextRequest < MIXED_REQUESTS) {
        const index = nextRequest++;
        await pull(index % 40 === 0 ? 0 : cursor);
      }
    }),
  );
  const mixedRequestsPerSecond = Math.round(
    MIXED_REQUESTS / ((performance.now() - mixedStart) / 1_000),
  );

  console.log(
    JSON.stringify(
      {
        command: command.join(" "),
        startupMs,
        idleRssMb,
        tasks: rows.length,
        fullPullBytes: JSON.stringify(rows).length,
        noChangePull,
        pushOneTask,
        fullPull,
        mixedRequestsPerSecond,
        loadedRssMb: rssMb(),
      },
      null,
      2,
    ),
  );
} catch (error) {
  code = 1;
  console.error(error);
} finally {
  child.kill("SIGTERM");
  await sleep(200);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
