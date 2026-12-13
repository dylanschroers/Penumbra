import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Finances: stocks and hand-entered crypto (docs/FINANCES.md). Quantities are
// integer 1e-8 units; money is integer cents. Positions are derived from
// trades, never stored.
export const trades = sqliteTable("trades", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  kind: text("kind", { enum: ["stock", "crypto"] }).notNull(),
  date: text("date").notNull(),
  symbol: text("symbol").notNull(),
  side: text("side", { enum: ["buy", "sell", "in", "out"] }).notNull(),
  qtyE8: integer("qty_e8").notNull(),
  priceCents: integer("price_cents").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  account: text("account").notNull().default(""),
  notes: text("notes"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  rev: integer("rev"),
});

// One row per symbol, its id the symbol itself, so two devices pricing the
// same symbol write the same row.
export const prices = sqliteTable("prices", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  priceCents: integer("price_cents").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  rev: integer("rev"),
});

export type TradeRow = typeof trades.$inferSelect;
export type NewTradeRow = typeof trades.$inferInsert;
export type PriceRow = typeof prices.$inferSelect;
