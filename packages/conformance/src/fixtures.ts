import { resolve } from "node:path";
import proxyAddr from "@fastify/proxy-addr";
import { issueDeviceInput, syncTask } from "@penumbra/shared";
import { parse as parseQuery } from "fast-querystring";
import { parse as secureJsonParse } from "secure-json-parse";
import { trustProxyFromEnv } from "../../../apps/server/src/http/trustProxy";

export const FIXTURES_PATH = resolve(
  import.meta.dirname,
  "../../../contracts/fixtures.json",
);

type JsNumber = number | "NaN" | "Infinity" | "-Infinity" | "-0";

function encodeNumber(value: number): JsNumber {
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "Infinity";
  if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
  if (Object.is(value, -0)) return "-0";
  return value;
}

function decodeNumber(value: JsNumber): number {
  if (value === "NaN") return Number.NaN;
  if (value === "Infinity") return Number.POSITIVE_INFINITY;
  if (value === "-Infinity") return Number.NEGATIVE_INFINITY;
  if (value === "-0") return -0;
  return value;
}

const DATETIMES = [
  "2026-01-01T00:00:00.000Z",
  "2026-01-01T00:00:00Z",
  "2026-01-01T00:00Z",
  "2026-01-01T23:59:59.999999999Z",
  "2026-01-01T00:00:00.Z",
  "2026-01-01T24:00:00Z",
  "2026-01-01T23:60:00Z",
  "2026-01-01T23:59:60Z",
  "2026-01-01T00:00:00+00:00",
  "2026-01-01T00:00:00",
  "2026-01-01t00:00:00z",
  "2026-01-01",
  "2024-02-29T00:00:00Z",
  "2026-02-29T00:00:00Z",
  "2000-02-29T00:00:00Z",
  "1900-02-29T00:00:00Z",
  "2100-02-29T00:00:00Z",
  "0000-02-29T00:00:00Z",
  "0000-01-01T00:00:00Z",
  "9999-12-31T23:59:59Z",
  "2026-04-30T00:00:00Z",
  "2026-04-31T00:00:00Z",
  "2026-12-31T00:00:00Z",
  "2026-13-01T00:00:00Z",
  "2026-00-01T00:00:00Z",
  "2026-01-00T00:00:00Z",
  "2026-1-01T00:00:00Z",
  "+002026-01-01T00:00:00Z",
  " 2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z ",
  "2026-01-01T00:00:00.1e3Z",
  "２０２６-01-01T00:00:00Z",
  "",
];

const STRINGS = [
  "",
  "a",
  "  padded  ",
  "\t\n\v\f\r x \r\n",
  " x ",
  "﻿x﻿",
  " x      　",
  "᠎x᠎",
  "\u0085x\u0085",
  "​x​",
  "😀",
  "😀".repeat(40),
  "é",
  "汉字",
];

const NUMBERS = [
  "",
  " ",
  "0",
  "-0",
  "+0",
  "1",
  " 42 ",
  "  7 ﻿",
  "1.5",
  ".5",
  "5.",
  "-.5",
  "1e3",
  "1E-3",
  "1e+21",
  "1e21",
  "1e400",
  "-1e400",
  "0x10",
  "0X1f",
  "-0x10",
  "0o17",
  "0b101",
  "0b102",
  "0x",
  "010",
  "1_000",
  "Infinity",
  "+Infinity",
  "-Infinity",
  "infinity",
  "NaN",
  "abc",
  "1a",
  "1 2",
  "--1",
  "+-1",
  ".",
  "e5",
  "9007199254740993",
];

const QUERIES = [
  "",
  "since=",
  "since=5",
  "since=%20",
  "since=1+",
  "since=%2B1",
  "since=1&since=0",
  "since=1&since=1",
  "since[]=1",
  "SINCE=1",
  "since",
  "since=1=2",
  "since=%E2",
  "since=%E2%80%831",
  "since=%31",
  "a=1&since=2&b=3",
  "since=1&",
  "&since=3",
  "since=0x10",
  "since=-1",
];

const JSON_TEXTS = [
  '{"rows":[]}',
  '﻿{"rows":[]}',
  '  {"rows":[]}  ',
  '{"rows":"x","rows":[]}',
  '{"rows":[],"__proto__":{}}',
  '{"rows":[],"__proto__":null}',
  '{"rows":[],"\\u005f_proto__":{}}',
  '{"rows":[{"__proto__":{"a":1}}]}',
  '[{"__proto__":1}]',
  '{"rows":[],"constructor":{"a":1}}',
  '{"rows":[],"constructor":{"prototype":null}}',
  '{"rows":[],"constructor":{"prototype":{}}}',
  '{"rows":[],"constructor":null}',
  '{"rows":[],"constructor":"prototype"}',
  '{"a":{"constructor":{"prototype":1}}}',
  '{"rows":[],}',
  '{"rows":NaN}',
  "",
  "null",
  "[]",
  '"text"',
  "1e300",
];

const PROXY_TRUST = [
  undefined,
  "",
  " ",
  "0",
  "1",
  "2",
  " 2 ",
  "true",
  "FALSE",
  "-1",
  "bogus",
  "loopback",
  "linklocal",
  "uniquelocal",
  "127.0.0.1",
  "127.0.0.0/8",
  "127.0.0.0/255.0.0.0",
  "127.0.0.0/255.0.255.0",
  "10.0.0.0/33",
  "10.0.0.0/0",
  "10.0.0.1,127.0.0.1",
  "10.0.0.1 , 127.0.0.1",
  "10.0.0.1,,127.0.0.1",
  "::1",
  "::ffff:127.0.0.1",
  "::ffff:127.0.0.1/128",
  "::/0",
  "127.1",
  "0x7f.0.0.1",
  "2130706433",
  "fe80::1%eth0",
  "10.0.0.1",
];

const FORWARDED = [
  undefined,
  "",
  "203.0.113.9",
  " 203.0.113.9 ",
  "198.51.100.1, 127.0.0.1",
  "198.51.100.1,127.0.0.1",
  "198.51.100.1 ,  , 127.0.0.1",
  "a b, c",
  "127.0.0.1",
  "::1",
  "::ffff:127.0.0.1",
  "127.1",
  "10.1.2.3, 192.168.0.4",
  "unknown",
];

const PEERS = ["127.0.0.1", "10.0.0.5"];

interface ProxyCase {
  trust: string | null;
  peer: string;
  forwardedFor: string | null;
  client: string | null;
}

function proxyCases(): ProxyCase[] {
  const cases: ProxyCase[] = [];
  for (const trust of PROXY_TRUST) {
    let fn: ((address: string, index: number) => boolean) | null;
    try {
      const value = trustProxyFromEnv(trust);
      if (!value) {
        fn = null;
      } else if (typeof value === "number") {
        fn = (_address, index) => index < value;
      } else {
        fn = proxyAddr.compile(value.split(",").map((item) => item.trim()));
      }
    } catch {
      cases.push({
        trust: trust ?? null,
        peer: "",
        forwardedFor: null,
        client: null,
      });
      continue;
    }
    for (const peer of PEERS) {
      for (const forwardedFor of FORWARDED) {
        const request = {
          headers:
            forwardedFor === undefined
              ? {}
              : { "x-forwarded-for": forwardedFor },
          socket: { remoteAddress: peer },
        };
        cases.push({
          trust: trust ?? null,
          peer,
          forwardedFor: forwardedFor ?? null,
          client: fn ? proxyAddr(request as never, fn as never) : peer,
        });
      }
    }
  }
  return cases;
}

function jsonCase(text: string) {
  try {
    const value = secureJsonParse(text, undefined, {
      constructorAction: "error",
      protoAction: "error",
    });
    return { text, valid: true, value: JSON.stringify(value) ?? null };
  } catch {
    return { text, valid: false, value: null };
  }
}

const datetime = syncTask.shape.updatedAt;
const label = issueDeviceInput.shape.label;

export function renderFixtures(): string {
  const fixtures = {
    formatVersion: 1,
    datetimes: DATETIMES.map((text) => ({
      text,
      valid: datetime.safeParse(text).success,
    })),
    strings: STRINGS.map((text) => ({
      text,
      utf16Length: text.length,
      trimmed: text.trim(),
      validLabel: label.safeParse(text).success,
    })),
    numbers: NUMBERS.map((text) => ({
      text,
      value: encodeNumber(Number(text)),
    })),
    queries: QUERIES.map((query) => {
      const since = parseQuery(query).since as string | string[] | undefined;
      return { query, since: encodeNumber(Number(since ?? 0)) };
    }),
    numberJson: (
      [
        0,
        "-0",
        1,
        -1,
        16,
        0.5,
        1e21,
        1e20,
        2 ** 53,
        9.5e18,
        "NaN",
        "Infinity",
        "-Infinity",
      ] as JsNumber[]
    ).map((value) => ({
      value,
      json: JSON.stringify({ cursor: decodeNumber(value) }),
    })),
    json: JSON_TEXTS.map(jsonCase),
    proxy: proxyCases(),
  };
  return `${JSON.stringify(fixtures, null, 2)}\n`;
}
