-- Profile health (Phase 5.5): one row per read of a document with a layout profile, as read (before
-- any correction), so a rise in check failures over recent documents can demote a drifting layout.
CREATE TABLE profile_reads (
  profile_id    uuid NOT NULL REFERENCES layout_profiles(id) ON DELETE CASCADE,
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  read_no       int NOT NULL,
  values_read   int NOT NULL,
  check_failed  int NOT NULL,
  needs_look    int NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, document_id, read_no)
);
CREATE INDEX profile_reads_recent_idx ON profile_reads (profile_id, created_at DESC);
