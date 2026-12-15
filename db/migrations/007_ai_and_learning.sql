-- Phase 3: the pinned model, and the learning lifecycle's bookkeeping.
INSERT INTO settings (key, version, value, changed_by) VALUES
  ('ai.model', 1, '"claude-opus-5-5"', 'seed'),
  -- Used when AI_PROVIDER=groq. Any Groq model with tool calling works.
  ('ai.groq_model', 1, '"openai/gpt-oss-120b"', 'seed'),
  -- USD per million tokens [input, output], for models the gateway has no price for (e.g. Groq's).
  -- Unpriced models count at $10/$50, so the daily cap errs on the safe side.
  ('ai.prices', 1, '{}', 'seed')
ON CONFLICT DO NOTHING;

-- How a profile is doing: which document it came from, and when and why its state last changed.
ALTER TABLE layout_profiles ADD COLUMN approved_docs int NOT NULL DEFAULT 0;
ALTER TABLE layout_profiles ADD COLUMN state_reason text;
ALTER TABLE layout_profiles ADD COLUMN state_changed_by text;
CREATE INDEX IF NOT EXISTS model_calls_created_at ON model_calls (created_at);

-- Trusting a learned layout needs approvals from more than one person.
INSERT INTO settings (key, version, value, changed_by) VALUES
  ('learning.min_distinct_approvers', 1, '2', 'seed')
ON CONFLICT DO NOTHING;
