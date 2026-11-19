import { beforeAll, describe, expect, it } from "vitest";
import { startServer, type TestServer } from "./harness";

const APP_ORIGIN = "http://localhost:5173";
const EXTRA_ORIGIN = "https://app.example.test";
const OTHER_EXTRA_ORIGIN = "https://other.example.test";

describe("CORS", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({
      env: {
        PENUMBRA_AGENT_TOKEN: "secret",
        PENUMBRA_ALLOWED_ORIGINS: `${EXTRA_ORIGIN}, ${OTHER_EXTRA_ORIGIN}`,
      },
    });
  });

  it.each([
    "tauri://localhost",
    "http://tauri.localhost",
    APP_ORIGIN,
    "http://127.0.0.1:5173",
    EXTRA_ORIGIN,
    OTHER_EXTRA_ORIGIN,
  ])("allows %s", async (origin) => {
    const response = await server.request("GET", "/health", {
      headers: { origin },
    });
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe(origin);
    expect(response.headers.vary).toContain("Origin");
  });

  it("omits the allow header for other origins", async () => {
    const response = await server.request("GET", "/health", {
      headers: { origin: "https://evil.example.test" },
    });
    expect(response.status).toBe(200);
    expect(response.headers).not.toHaveProperty("access-control-allow-origin");
  });

  it("answers an allowed preflight", async () => {
    const response = await server.request("OPTIONS", "/auth/devices/device", {
      headers: {
        "access-control-request-headers": "authorization,content-type",
        "access-control-request-method": "DELETE",
        origin: APP_ORIGIN,
      },
    });
    expect(response.status).toBe(204);
    expect(response.text).toBe("");
    expect(response.headers["access-control-allow-origin"]).toBe(APP_ORIGIN);
    expect(response.headers["access-control-allow-methods"]).toBe(
      "GET, HEAD, POST, PUT, DELETE",
    );
    expect(response.headers["access-control-allow-headers"]).toBe(
      "authorization,content-type",
    );
  });

  it("does not allow a preflight from another origin", async () => {
    const response = await server.request("OPTIONS", "/sync/tasks", {
      headers: {
        "access-control-request-method": "POST",
        origin: "https://evil.example.test",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers).not.toHaveProperty("access-control-allow-origin");
  });

  it("keeps CORS headers on auth failures", async () => {
    const response = await server.request("GET", "/auth/devices", {
      headers: { origin: APP_ORIGIN },
    });
    expect(response.status).toBe(401);
    expect(response.headers["access-control-allow-origin"]).toBe(APP_ORIGIN);
  });
});
