import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCoinbase, readCache, writeCache } from "./coinbase";

vi.mock("../../api", async () => {
  const real = await vi.importActual<typeof import("../../api")>("../../api");
  return { ...real, getServerUrl: vi.fn(() => "http://a:3000"), api: vi.fn() };
});

const api = await import("../../api");
const snapshot = {
  asOf: "2026-11-30T00:00:00Z",
  balances: [],
  trades: [],
  prices: {},
};

afterEach(() => {
  localStorage.clear();
  vi.mocked(api.getServerUrl).mockReturnValue("http://a:3000");
});

describe("coinbase cache", () => {
  it("shows a cached copy only to the server it came from", () => {
    writeCache(snapshot);
    expect(readCache()).toEqual(snapshot);
    vi.mocked(api.getServerUrl).mockReturnValue("http://b:3000");
    expect(readCache()).toBeNull();
  });

  it("ignores a cache in the old shape", () => {
    localStorage.setItem("app.finances.coinbase.v1", JSON.stringify(snapshot));
    expect(readCache()).toBeNull();
  });

  it("reports a refused token as denied", async () => {
    vi.mocked(api.api).mockRejectedValueOnce(new api.ApiError("revoked", 401));
    expect(await fetchCoinbase(false)).toEqual({
      kind: "denied",
      message: "revoked",
    });
    vi.mocked(api.api).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await fetchCoinbase(false)).toEqual({
      kind: "error",
      message: "can't reach the server at http://a:3000",
    });
  });
});
