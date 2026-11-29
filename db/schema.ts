import {
  pgTable,
  uuid,
  varchar,
  numeric,
  timestamp,
  index,
  text,
  integer,
  serial,
  bigserial,
  jsonb,
  unique,
  boolean,
  date,
} from "drizzle-orm/pg-core";

export const betSettlements = pgTable(
  "bet_settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull().unique(),
    sessionId: varchar("session_id", { length: 64 }).notNull().unique(),
    userId: varchar("user_id", { length: 64 }).notNull(),
    wagerAmount: numeric("wager_amount", { precision: 18, scale: 4 }).notNull(),
    multiplier: numeric("multiplier", { precision: 10, scale: 4 }).notNull(),
    payoutAmount: numeric("payout_amount", { precision: 18, scale: 4 }).notNull().default("0"),
    status: varchar("status", { length: 20 }).notNull().default("SETTLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [index("idx_user_settlements").on(table.userId, table.status)]
);

export const userBalances = pgTable("user_balances", {
  userId: varchar("user_id", { length: 64 }).primaryKey(),
  availableBalance: numeric("available_balance", { precision: 18, scale: 4 }).notNull().default("1000.0000"),
  promoBalance: numeric("promo_balance", { precision: 14, scale: 4 }).notNull().default("0"),
  profitBalance: numeric("profit_balance", { precision: 14, scale: 4 }).notNull().default("0"),
  lockedProfitBalance: numeric("locked_profit_balance", { precision: 14, scale: 4 }).notNull().default("0"),
  dailySpendUsed: numeric("daily_spend_used", { precision: 14, scale: 4 }).notNull().default("0"),
  spendDate: date("spend_date").notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const betHistory = pgTable(
  "bet_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    requestHash: varchar("request_hash", { length: 64 }),
    userId: varchar("user_id", { length: 64 }).notNull(),
    marketType: varchar("market_type", { length: 24 }).notNull(),
    stakeAmount: numeric("stake_amount", { precision: 14, scale: 4 }).notNull(),
    usedPromo: numeric("used_promo", { precision: 14, scale: 4 }).notNull().default("0"),
    usedProfit: numeric("used_profit", { precision: 14, scale: 4 }).notNull().default("0"),
    oddsOrMultiplier: numeric("odds_or_multiplier", { precision: 10, scale: 4 }).notNull(),
    payoutAmount: numeric("payout_amount", { precision: 14, scale: 4 }).notNull().default("0"),
    outcome: varchar("outcome", { length: 20 }).notNull().default("PENDING"),
    selections: jsonb("selections").notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_bet_history_user").on(table.userId, table.createdAt)]
);
