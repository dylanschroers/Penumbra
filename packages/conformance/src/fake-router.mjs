// A llama-server in router mode, as recorded from b12627: per-model status
// on /models and /v1/models, async load and unload, LRU eviction past
// --models-max, a failed load for any model named broken*, and autoload on
// chat. Each loaded model is a child process, like the real router's.
//
// Run directly it takes llama-server's flags. FAKE_ROUTER_LOAD_MS sets the
// load time; FAKE_ROUTER_ORPHAN=1 exits on SIGTERM without stopping its
// children, which ignore SIGTERM, so only a group SIGKILL cleans them up.

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import http from "node:http";
import { pathToFileURL } from "node:url";

const error = (code, type, message) => ({ error: { code, type, message } });

export function createRouter({
  models,
  apiKey,
  modelsMax = 4,
  loadMs = 50,
  orphan = false,
}) {
  const entries = new Map(
    models.map((id) => [id, { value: "unloaded", child: null, used: 0 }]),
  );
  const requests = [];
  let clock = 0;

  const stopChild = (entry) => {
    entry.child?.kill("SIGKILL");
    entry.child = null;
  };

  const load = (id) => {
    const entry = entries.get(id);
    entry.value = "loading";
    delete entry.failed;
    delete entry.exit_code;
    return new Promise((done) => {
      setTimeout(() => {
        if (id.startsWith("broken")) {
          entry.value = "unloaded";
          entry.failed = true;
          entry.exit_code = 1;
          return done(false);
        }
        const running = [...entries.entries()].filter(
          ([other, e]) => other !== id && e.value === "loaded",
        );
        if (running.length >= modelsMax) {
          const [, oldest] = running.sort((a, b) => a[1].used - b[1].used)[0];
          oldest.value = "unloaded";
          stopChild(oldest);
        }
        const script = `${orphan ? "process.on('SIGTERM', () => {});" : ""} process.stdout.write("ready\\n"); setInterval(() => {}, 1e6)`;
        const child = spawn(process.execPath, ["-e", script], {
          stdio: ["ignore", "pipe", "ignore"],
        });
        entry.child = child;
        child.stdout.once("data", () => {
          child.stdout.destroy();
          entry.value = "loaded";
          entry.used = ++clock;
          done(true);
        });
      }, loadMs);
    });
  };

  const listing = () => ({
    object: "list",
    data: [...entries.entries()].map(([id, e]) => ({
      id,
      object: "model",
      owned_by: "llamacpp",
      status: {
        value: e.value,
        ...(e.failed ? { failed: true, exit_code: e.exit_code } : {}),
        ...(e.child ? { pid: e.child.pid } : {}),
      },
    })),
  });

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", async () => {
      const send = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {}
      requests.push({
        method: req.method,
        path: req.url,
        auth: req.headers.authorization,
        body,
      });
      if (req.url === "/health") return send(200, { status: "ok" });
      if (apiKey && req.headers.authorization !== `Bearer ${apiKey}`) {
        return send(401, error(401, "authentication_error", "Invalid API Key"));
      }
      if (
        req.method === "GET" &&
        (req.url === "/models" || req.url === "/v1/models")
      ) {
        return send(200, listing());
      }
      const entry = entries.get(body.model);
      if (req.method === "POST" && req.url === "/models/load") {
        if (!entry)
          return send(404, error(404, "not_found_error", "File Not Found"));
        if (entry.value !== "unloaded") {
          return send(
            400,
            error(400, "invalid_request_error", "model is already running"),
          );
        }
        void load(body.model);
        return send(200, { success: true });
      }
      if (req.method === "POST" && req.url === "/models/unload") {
        if (!entry)
          return send(404, error(404, "not_found_error", "File Not Found"));
        if (entry.value === "unloaded") {
          return send(
            400,
            error(400, "invalid_request_error", "model is not running"),
          );
        }
        setTimeout(() => {
          entry.value = "unloaded";
          stopChild(entry);
        }, 20);
        return send(200, { success: true });
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        if (!body.model) {
          return send(
            400,
            error(
              400,
              "invalid_request_error",
              "model name is missing from the request",
            ),
          );
        }
        if (!entry) {
          return send(
            400,
            error(
              400,
              "invalid_request_error",
              `model '${body.model}' not found`,
            ),
          );
        }
        if (entry.value === "unloaded" && !(await load(body.model))) {
          return send(
            500,
            error(
              500,
              "server_error",
              `model name=${body.model} failed to load`,
            ),
          );
        }
        entry.used = ++clock;
        return send(200, {
          model: body.model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: `reply from ${body.model}`,
              },
              finish_reason: "stop",
            },
          ],
        });
      }
      send(404, error(404, "not_found_error", "File Not Found"));
    });
  });

  const stopAll = () => {
    for (const entry of entries.values()) stopChild(entry);
  };

  return {
    server,
    requests,
    entries,
    async listen(port = 0, host = "127.0.0.1") {
      await new Promise((done) => server.listen(port, host, done));
      return `http://${host}:${server.address().port}`;
    },
    async close() {
      if (!orphan) stopAll();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

function flag(args, name) {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const dir = flag(args, "--models-dir");
  const router = createRouter({
    models: dir
      ? readdirSync(dir)
          .filter((name) => name.endsWith(".gguf"))
          .map((name) => name.slice(0, -".gguf".length))
          .sort()
      : [],
    apiKey: flag(args, "--api-key"),
    modelsMax: Number(flag(args, "--models-max") ?? 4),
    loadMs: Number(process.env.FAKE_ROUTER_LOAD_MS ?? 50),
    orphan: process.env.FAKE_ROUTER_ORPHAN === "1",
  });
  await router.listen(
    Number(flag(args, "--port") ?? 8080),
    flag(args, "--host") ?? "127.0.0.1",
  );
  console.log(`fake router listening, args: ${args.join(" ")}`);
  process.on("SIGTERM", async () => {
    await router.close();
    process.exit(0);
  });
}
