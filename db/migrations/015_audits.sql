-- Known-answer audits (Phase 5.3). An admin turns an approved document into a known-answer item: a
-- copy of it goes into the review queue unmarked, and its approved values are the answers. A
-- reviewer who "corrects" it wrongly is shown, and their recent corrections are held back.
ALTER TABLE documents ADD COLUMN audit_of uuid REFERENCES documents(id) ON DELETE SET NULL;
CREATE INDEX documents_audit_of_idx ON documents (audit_of) WHERE audit_of IS NOT NULL;

CREATE TABLE audit_items (
  document_id         uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  source_document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  answers             jsonb NOT NULL,          -- {value_ref: value} as approved on the source
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  result              text NOT NULL DEFAULT 'waiting' CHECK (result IN ('waiting','passed','failed')),
  mistakes            jsonb NOT NULL DEFAULT '[]', -- [{value_ref, answer, given, by, when}]
  reviewed_by         text,
  finished_at         timestamptz
);

CREATE TABLE reviewer_holds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_email          text NOT NULL,
  reason              text NOT NULL,
  audit_document_id   uuid REFERENCES documents(id) ON DELETE SET NULL,
  held_corrections    int NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  cleared_by          text,
  cleared_at          timestamptz
);
CREATE INDEX reviewer_holds_active_idx ON reviewer_holds (user_email) WHERE cleared_at IS NULL;

ALTER TABLE corrections ADD COLUMN held boolean NOT NULL DEFAULT false;
