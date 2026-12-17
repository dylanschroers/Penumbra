import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Finances: one row per sportsbook's sign-up offer, its id the book's feed
// key. Conversions and profit come from the bets logged against it.
export const promos = sqliteTable("promos", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  offer: text("offer").notNull().default(""),
  offerKind: text("offer_kind", { enum: ["bet_and_get", "second_chance"] })
    .notNull()
    .default("bet_and_get"),
  stage: text("stage", {
    enum: ["fund", "qualify", "bonus", "withdraw", "done", "skipped"],
  }).notNull(),
  depositedCents: integer("deposited_cents").notNull().default(0),
  withdrawnCents: integer("withdrawn_cents").notNull().default(0),
  bonusCount: integer("bonus_count").notNull().default(0),
  bonusCents: integer("bonus_cents").notNull().default(0),
  nextExpiry: text("next_expiry"),
  notes: text("notes"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  rev: integer("rev"),
});

export type PromoRow = typeof promos.$inferSelect;
