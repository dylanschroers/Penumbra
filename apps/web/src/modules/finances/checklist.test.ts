import { stepKey } from "@penumbra/shared";
import { describe, expect, it } from "vitest";
import {
  allSteps,
  CHECKLIST,
  nextStep,
  progress,
  stepStatus,
} from "./checklist";

describe("checklist", () => {
  it("has unique keys the server accepts", () => {
    const keys = allSteps().map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(stepKey.safeParse(key).success).toBe(true);
  });

  it("counts shipped Claude steps as done and skips unshipped ones for next", () => {
    const [first] = allSteps();
    expect(first).toMatchObject({ who: "claude", shipped: "v0.2.9" });
    if (!first) throw new Error("empty checklist");
    expect(stepStatus(first, {})).toBe("done");
    expect(nextStep({})?.key).toBe("taxes");
    const bet365 = CHECKLIST.find((s) => s.key === "bet365");
    const marks = Object.fromEntries(
      allSteps()
        .filter((s) => s.who === "you")
        .map((s) => [s.key, "done" as const]),
    );
    expect(nextStep(marks)).toBeNull();
    expect(bet365?.steps[0]?.who).toBe("claude");
    const { finished, total } = progress(marks);
    expect(total - finished).toBe(
      allSteps().filter((s) => s.who === "claude" && !s.shipped).length,
    );
  });

  it("moves past skipped steps", () => {
    expect(nextStep({ taxes: "done", "books-used": "skipped" })?.key).toBe(
      "novig",
    );
  });
});
