-- The feedback store (D1 database tracks-feedback; tracks-feedback-staging for the staging copy).
-- One table. Written only by POST /api/feedback (feedback-api.js). Rows are kept 12 months.
-- `visitor` is a salted hash used for the hourly rate limit, cleared after an hour; the raw IP
-- address is never stored.
-- Apply: npx wrangler@4 d1 execute tracks-feedback --remote --file db/feedback.sql
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  source TEXT NOT NULL,
  rating TEXT,
  message TEXT NOT NULL DEFAULT '',
  email TEXT,
  path TEXT NOT NULL,
  build TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  screen TEXT NOT NULL,
  visitor TEXT,
  topic TEXT,
  response TEXT
);
CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created_at);
CREATE INDEX IF NOT EXISTS feedback_visitor ON feedback (visitor, created_at);
CREATE INDEX IF NOT EXISTS feedback_response ON feedback (response);
