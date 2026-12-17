import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Finances: progress through a checklist whose steps live in code. One row
// per step, its id the step's key; untouched steps have no row.
export const checks = sqliteTable("checks", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  status: text("status", { enum: ["done", "skipped"] }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  rev: integer("rev"),
});

export type CheckRow = typeof checks.$inferSelect;
