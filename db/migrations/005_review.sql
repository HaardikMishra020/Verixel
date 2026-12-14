-- Review: trust flags are stored with each value so a re-check after a correction sees them.
ALTER TABLE extracted_values ADD COLUMN flags text[] NOT NULL DEFAULT '{}';
ALTER TABLE corrections ADD COLUMN corrected_by_user uuid REFERENCES users(id);
ALTER TABLE approvals ADD COLUMN approved_by_user uuid REFERENCES users(id);
