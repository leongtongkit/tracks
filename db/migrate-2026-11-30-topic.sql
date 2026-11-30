-- Production: npx wrangler@4 d1 execute tracks-feedback --remote --file db/migrate-2026-11-30-topic.sql
-- Staging: npx wrangler@4 d1 execute tracks-feedback-staging --env staging --remote --file db/migrate-2026-11-30-topic.sql
ALTER TABLE feedback ADD COLUMN topic TEXT;
ALTER TABLE feedback ADD COLUMN response TEXT;
CREATE INDEX feedback_response ON feedback (response);
