-- Phase 4.6: repair suggestions. Code proposes them when a document is opened for review: a single
-- explanation for a failed arithmetic check (swapped debit/credit, a misread digit, a missed row).
-- Each is kept per read of the document, so a dismissed suggestion stays dismissed; one that no
-- longer applies (the values changed) is simply not shown. Accepting one is a correction with
-- method 'repair'; nothing is ever applied without a person's click.

ALTER TABLE repair_suggestions
  ADD COLUMN read_no     int NOT NULL DEFAULT 1,
  ADD COLUMN signature   text,
  ADD COLUMN explanation text,
  ADD COLUMN fixes       text[] NOT NULL DEFAULT '{}',
  ADD COLUMN suggestion  jsonb,
  ADD COLUMN decided_at  timestamptz;
CREATE UNIQUE INDEX repair_suggestions_sig_idx ON repair_suggestions (document_id, read_no, signature);
