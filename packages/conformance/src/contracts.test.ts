import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_FIXTURES_PATH, renderAgentFixtures } from "./agentFixtures";
import { CONTRACTS_PATH, renderContracts } from "./contracts";
import { FIXTURES_PATH, renderFixtures } from "./fixtures";

describe("generated server contracts", () => {
  it("match the shared TypeScript source (run pnpm contracts)", () => {
    expect(readFileSync(CONTRACTS_PATH, "utf8")).toBe(renderContracts());
  });

  it("fixtures match the reference libraries (run pnpm contracts)", () => {
    expect(readFileSync(FIXTURES_PATH, "utf8")).toBe(renderFixtures());
  });

  it("agent fixtures match the Node implementation (run pnpm contracts)", async () => {
    expect(readFileSync(AGENT_FIXTURES_PATH, "utf8")).toBe(
      await renderAgentFixtures(),
    );
  });

  it("exclude Model Lab tools", () => {
    expect(renderContracts()).not.toMatch(
      /start_finetune|run_benchmark|lab_history/,
    );
  });
});
