import { describe, expect, it, vi } from "vitest";
import { updateLine } from "./Settings";
import { createUpdater } from "./updater";

const now = () => 1_000;

describe("updater", () => {
  it("reports up to date when there is nothing newer", async () => {
    const u = createUpdater({ check: async () => null, now });
    await u.run();
    expect(u.get()).toEqual({ phase: "current", checkedAt: 1_000 });
  });

  it("installs a newer build and then holds it for a restart", async () => {
    const install = vi.fn(async () => {});
    const check = vi.fn(async () => ({
      version: "0.2.3",
      downloadAndInstall: install,
    }));
    const u = createUpdater({ check, now });
    await u.run();
    expect(u.get()).toEqual({ phase: "ready", version: "0.2.3" });
    await u.run();
    expect(check).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("keeps the error so it can be shown", async () => {
    const u = createUpdater({
      check: async () => {
        throw new Error("could not fetch a valid release JSON");
      },
      now,
    });
    await u.run();
    expect(u.get()).toMatchObject({
      phase: "failed",
      error: "could not fetch a valid release JSON",
    });
    expect(updateLine(u.get())).toContain("could not fetch");
  });

  it("does not start a second check while one runs", async () => {
    let finish: (v: null) => void = () => {};
    const check = vi.fn(
      () =>
        new Promise<null>((done) => {
          finish = done;
        }),
    );
    const u = createUpdater({ check, now });
    const first = u.run();
    void u.run();
    finish(null);
    await first;
    expect(check).toHaveBeenCalledTimes(1);
  });
});
