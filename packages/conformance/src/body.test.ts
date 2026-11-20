import { beforeAll, describe, expect, it } from "vitest";
import { pull, startServer, syncRow, type TestServer } from "./harness";

const JSON_TYPE = { "content-type": "application/json" };
const EMPTY_PUSH = '{"rows":[]}';

describe("request bodies", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  const post = (headers: Record<string, string>, body?: string) =>
    server.request("POST", "/sync/tasks", { body, headers });

  it.each([
    ["no type and no body", {}, undefined, 400],
    ["no type with a body", {}, "{}", 415],
    ["an unknown type", { "content-type": "application/xml" }, "<a/>", 415],
    [
      "a structured JSON suffix",
      { "content-type": "application/vnd.api+json" },
      EMPTY_PUSH,
      415,
    ],
    ["plain text", { "content-type": "text/plain" }, EMPTY_PUSH, 400],
    [
      "plain text with a charset",
      { "content-type": "text/plain; charset=utf-8" },
      "{}",
      400,
    ],
    ["octet stream", { "content-type": "application/octet-stream" }, "{}", 400],
    [
      "JSON with a charset",
      { "content-type": "application/json; charset=utf-8" },
      EMPTY_PUSH,
      200,
    ],
    [
      "JSON with another charset",
      { "content-type": "application/json; charset=latin1" },
      EMPTY_PUSH,
      200,
    ],
    ["uppercase JSON", { "content-type": "APPLICATION/JSON" }, EMPTY_PUSH, 200],
  ])("handles %s", async (_name, headers, body, status) => {
    expect((await post(headers, body)).status).toBe(status);
  });

  it.each([
    ["a byte order mark", `﻿${EMPTY_PUSH}`, 200],
    ["surrounding whitespace", `  ${EMPTY_PUSH}  `, 200],
    ["a duplicate key, last wins", '{"rows":"x","rows":[]}', 200],
    ["a __proto__ key", '{"rows":[],"__proto__":{}}', 400],
    ["an escaped __proto__ key", '{"rows":[],"\\u005f_proto__":{}}', 400],
    ["a nested __proto__ key", '{"rows":[{"__proto__":{"a":1}}]}', 400],
    [
      "constructor.prototype",
      '{"rows":[],"constructor":{"prototype":null}}',
      400,
    ],
    ["a harmless constructor key", '{"rows":[],"constructor":{"a":1}}', 200],
    ["a trailing comma", '{"rows":[],}', 400],
    ["a JSON null", "null", 400],
    ["a JSON array", "[]", 400],
  ])("handles %s", async (_name, body, status) => {
    expect((await post(JSON_TYPE, body)).status).toBe(status);
  });

  it("accepts a body of exactly 16 MiB", async () => {
    const row = syncRow();
    const prefix = `{"rows":[${JSON.stringify(row)}],"padding":"`;
    const suffix = '"}';
    const padding = "x".repeat(
      16 * 1024 * 1024 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix),
    );
    const response = await post(JSON_TYPE, `${prefix}${padding}${suffix}`);
    expect(response.status).toBe(200);
    expect((await pull(server)).rows.map((saved) => saved.id)).toContain(
      row.id,
    );
  });

  it("ignores a body on GET", async () => {
    const response = await server.request("GET", "/sync/tasks", {
      body: "{",
      headers: JSON_TYPE,
    });
    expect(response.status).toBe(200);
  });

  it.each([
    ["malformed JSON", JSON_TYPE, "{", 400],
    ["a body with no type", {}, "{}", 415],
  ])("parses a DELETE body with %s", async (_name, headers, body, status) => {
    const response = await server.request("DELETE", "/auth/devices/x", {
      body,
      headers,
    });
    expect(response.status).toBe(status);
  });
});

describe("body errors and the auth gate", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({ env: { PENUMBRA_AGENT_TOKEN: "secret" } });
  });

  it.each([
    ["malformed JSON", JSON_TYPE, "{", 400],
    ["a body with no type", {}, "x", 415],
    ["a valid body", JSON_TYPE, '{"label":"Phone"}', 401],
    ["an invalid label", JSON_TYPE, '{"label":""}', 401],
  ])("answers %s before or after auth as Node does", async (_name, headers, body, status) => {
    const response = await server.request("POST", "/auth/devices", {
      body,
      headers,
    });
    expect(response.status).toBe(status);
  });
});
