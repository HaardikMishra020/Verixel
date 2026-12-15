-- Phase 5: rules as structured data, with a lifecycle like layout profiles.
ALTER TABLE rules ADD COLUMN IF NOT EXISTS from_document uuid REFERENCES documents(id);
ALTER TABLE rules ADD COLUMN IF NOT EXISTS state_reason text;
ALTER TABLE rules ADD COLUMN IF NOT EXISTS state_changed_by text;
ALTER TABLE rules ADD COLUMN IF NOT EXISTS state_changed_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE rules ADD COLUMN IF NOT EXISTS last_replay jsonb;  -- {documents, harmed, fixed, at, scope}

-- Which reads a rule changed, and how: a correction to a value a rule touched counts against it,
-- and approvals of documents it changed count towards trusting it.
CREATE TABLE IF NOT EXISTS rule_applications (
  rule_id      uuid NOT NULL REFERENCES rules(id),
  document_id  uuid NOT NULL REFERENCES documents(id),
  read_no      int NOT NULL,
  changes      jsonb NOT NULL,       -- [{row, action, description}]
  touched      text[] NOT NULL,      -- value refs the rule touched, in the read's rows
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rule_id, document_id, read_no)
);
CREATE INDEX IF NOT EXISTS rule_applications_document ON rule_applications (document_id, read_no);
