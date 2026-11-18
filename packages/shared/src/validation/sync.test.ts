import { describe, expect, it } from "vitest";
import { nextUpdatedAt, syncTask } from "./sync";
import { createTaskInput, updateTaskInput } from "./task";

describe("nextUpdatedAt", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");

  it("uses the clock when it is ahead of the row", () => {
    expect(nextUpdatedAt("2025-12-31T00:00:00.000Z", now)).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });

  it("moves just past a row stamped ahead of the clock", () => {
    expect(nextUpdatedAt("2026-01-01T00:00:10.000Z", now)).toBe(
      "2026-01-01T00:00:10.001Z",
    );
  });

  it("moves past a row stamped at the same instant", () => {
    expect(nextUpdatedAt("2026-01-01T00:00:00.000Z", now)).toBe(
      "2026-01-01T00:00:00.001Z",
    );
  });

  it("falls back to the clock for an unreadable stamp", () => {
    expect(nextUpdatedAt("not a date", now)).toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("syncTask wire schema", () => {
  const fullRow = {
    id: "1",
    userId: "local",
    title: "buy milk",
    priority: "medium",
    status: "todo",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    notes: null,
    dueAt: null,
    deletedAt: null,
    rev: null,
  };

  it("accepts null for the nullable stored columns", () => {
    expect(syncTask.safeParse(fullRow).success).toBe(true);
  });

  it("accepts a tombstoned (deleted) row carrying its full data", () => {
    const deleted = {
      ...fullRow,
      deletedAt: "2026-01-02T00:00:00.000Z",
      rev: 5,
    };
    expect(syncTask.safeParse(deleted).success).toBe(true);
  });
});

describe("task input schemas", () => {
  it("defaults priority to medium on create", () => {
    const parsed = createTaskInput.parse({ title: "x" });
    expect(parsed.priority).toBe("medium");
  });

  it("injects no defaults on update", () => {
    expect(updateTaskInput.parse({})).toEqual({});
  });

  it("rejects an empty title", () => {
    expect(createTaskInput.safeParse({ title: "" }).success).toBe(false);
  });
});
