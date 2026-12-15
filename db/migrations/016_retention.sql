-- Upload retention: after retention.upload_days (0 = keep forever) the original and its page text
-- are deleted; the extracted values and the review history stay, so exports still work.
ALTER TABLE files ADD COLUMN purged_at timestamptz;
CREATE INDEX files_retention_idx ON files (created_at) WHERE purged_at IS NULL AND NOT is_test_set;
