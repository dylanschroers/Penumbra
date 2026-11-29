import { describe, expect, it } from "vitest";
import type { FailoverServer } from "../serverAddress";
import { createFailover, RETURN_CHECK_MS } from "./failover";

const A = { url: "http://a:3000", token: "ta" };
const B = { url: "http://b:3000", token: "tb" };
const C = { url: "http://c:3000", token: "tc" };

function setup(list: FailoverServer[], current: string, up: string[]) {
  const state = { current, up: new Set(up), now: 0, probes: [] as string[] };
  const round = createFailover({
    list: () => list,
    current: () => state.current,
    probe: async (url) => {
      state.probes.push(url);
      return state.up.has(url);
    },
    now: () => state.now,
  });
  return { state, round };
}

describe("failover", () => {
  it("moves to the next healthy server after two failed rounds", async () => {
    const { round } = setup([A, B, C], A.url, [C.url]);
    expect(await round(false)).toBeNull();
    expect(await round(false)).toEqual(C);
  });

  it("counts only consecutive failures", async () => {
    const { round } = setup([A, B], A.url, [B.url]);
    expect(await round(false)).toBeNull();
    expect(await round(true)).toBeNull();
    expect(await round(false)).toBeNull();
    expect(await round(false)).toEqual(B);
  });

  it("keeps trying while every other server is down", async () => {
    const { state, round } = setup([A, B], A.url, []);
    await round(false);
    expect(await round(false)).toBeNull();
    state.up.add(B.url);
    expect(await round(false)).toEqual(B);
  });

  it("returns to a preferred server once a minute at most", async () => {
    const { state, round } = setup([A, B], B.url, []);
    expect(await round(true)).toBeNull();
    state.up.add(A.url);
    state.now = RETURN_CHECK_MS - 1;
    expect(await round(true)).toBeNull();
    state.now = RETURN_CHECK_MS;
    expect(await round(true)).toEqual(A);
  });

  it("leaves a server that is not in the list alone", async () => {
    const { state, round } = setup([A, B], "http://elsewhere:3000", [B.url]);
    await round(false);
    expect(await round(false)).toBeNull();
    expect(state.probes).toEqual([]);
  });

  it("needs two servers to do anything", async () => {
    const { round } = setup([A], A.url, [A.url]);
    await round(false);
    expect(await round(false)).toBeNull();
  });
});
