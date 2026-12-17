import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Finances: sports bets (docs/FINANCES.md). Profit, record and ROI are
// derived, never stored.
export const bets = sqliteTable("bets", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  date: text("date").notNull(),
  sport: text("sport").notNull().default(""),
  event: text("event").notNull().default(""),
  pick: text("pick").notNull(),
  market: text("market").notNull().default(""),
  book: text("book").notNull().default(""),
  odds: integer("odds").notNull(),
  stakeCents: integer("stake_cents").notNull(),
  status: text("status", {
    enum: ["pending", "won", "lost", "push", "void"],
  }).notNull(),
  /** A bonus bet's stake is the book's, not yours: it costs nothing if it loses. */
  kind: text("kind", { enum: ["cash", "bonus"] })
    .notNull()
    .default("cash"),
  /** Shared by a promo bet and its hedge; a pending promo bet alone in its pair is unhedged. */
  pair: text("pair"),
  /** When the game starts, for the unhedged countdown. */
  startsAt: text("starts_at"),
  notes: text("notes"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  rev: integer("rev"),
});

export type BetRow = typeof bets.$inferSelect;
export type NewBetRow = typeof bets.$inferInsert;
