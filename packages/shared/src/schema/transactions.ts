import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Finances slice 2 (docs/FINANCES.md). Money is integer cents, negative is
// money out; `date` is the day it happened, YYYY-MM-DD, with no time zone.
export const transactions = sqliteTable("transactions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  date: text("date").notNull(),
  amountCents: integer("amount_cents").notNull(),
  payee: text("payee").notNull(),
  category: text("category").notNull().default(""),
  notes: text("notes"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  // Sync columns (docs/SYNC.md).
  deletedAt: text("deleted_at"),
  rev: integer("rev"),
});

export type TransactionRow = typeof transactions.$inferSelect;
export type NewTransactionRow = typeof transactions.$inferInsert;
