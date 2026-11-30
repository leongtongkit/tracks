-- The coffee order store (D1 database tracks-feedback; tracks-feedback-staging for the staging copy).
-- Written only by POST /api/coffee/webhook (coffee-api.js); no personal data is stored.
-- Apply: npx wrangler@4 d1 execute tracks-feedback --remote --file db/coffee.sql
CREATE TABLE IF NOT EXISTS coffee_orders (
  session_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  amount_usd INTEGER,
  quantity INTEGER NOT NULL,
  livemode INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coffee_orders_created ON coffee_orders (created_at);
