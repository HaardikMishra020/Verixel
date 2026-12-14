-- Pipeline bookkeeping: hand-written profiles are synced by their own id; documents keep a status
-- summary, notes and a log of the steps they went through.
CREATE UNIQUE INDEX layout_profiles_profile_id_idx ON layout_profiles ((profile->>'id'));

ALTER TABLE documents
  ADD COLUMN summary     jsonb,          -- counts by value status
  ADD COLUMN notes       text[] NOT NULL DEFAULT '{}',
  ADD COLUMN steps       jsonb  NOT NULL DEFAULT '[]', -- [{step, ms, outcome}]
  ADD COLUMN fingerprint text;

CREATE INDEX extracted_values_document_idx ON extracted_values (document_id);
CREATE INDEX check_results_document_idx ON check_results (document_id);
