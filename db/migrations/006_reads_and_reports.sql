-- Values never overwrite: each full read of a document (first read, re-read after a layout
-- correction) gets a number, and the review shows only the latest read. Earlier reads stay.
ALTER TABLE documents ADD COLUMN read_no int NOT NULL DEFAULT 0;
ALTER TABLE extracted_values ADD COLUMN read_no int NOT NULL DEFAULT 1;
ALTER TABLE extracted_values DROP CONSTRAINT extracted_values_document_id_value_ref_value_version_key;
ALTER TABLE extracted_values ADD CONSTRAINT extracted_values_read_version_key UNIQUE (document_id, read_no, value_ref, value_version);
UPDATE documents d SET read_no = 1 WHERE EXISTS (SELECT 1 FROM extracted_values v WHERE v.document_id = d.id);

-- Testers' "report a problem" notes, with the place they were looking at.
CREATE TABLE problem_reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid REFERENCES documents(id),
  page         int,
  value_ref    text,
  message      text NOT NULL,
  context      jsonb,
  reported_by  uuid REFERENCES users(id),
  state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
