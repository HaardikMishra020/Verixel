-- Verixel schema v1: the sixteen tables of the build plan plus settings.
-- Values never overwrite each other: a correction adds a new value version.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── Definitions ──────────────────────────────────────────────────────────────

CREATE TABLE document_types (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  version      int  NOT NULL,
  pattern      text NOT NULL CHECK (pattern IN ('ledger','fields','hierarchy','clauses')),
  definition   jsonb NOT NULL,           -- fields, table, checks, hints, export
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

CREATE TABLE issuers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL,            -- bank, ...
  name         text NOT NULL,
  aliases      text[] NOT NULL DEFAULT '{}',
  sector       text,                     -- public, private
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, name)
);

-- ── Documents ────────────────────────────────────────────────────────────────

CREATE TABLE files (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256         char(64) NOT NULL,
  original_name  text NOT NULL,
  kind           text NOT NULL,          -- pdf, image, xlsx, xls, gsheet, docx
  mime_type      text,
  size_bytes     bigint NOT NULL,
  storage_key    text NOT NULL,
  has_password   boolean NOT NULL DEFAULT false,
  duplicate_of   uuid REFERENCES files(id),
  uploaded_by    text,
  is_test_set    boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_sha256_idx ON files (sha256);

CREATE TABLE layout_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer_id       uuid REFERENCES issuers(id),
  document_type   text NOT NULL,
  fingerprint     text NOT NULL,
  version         int  NOT NULL DEFAULT 1,
  profile         jsonb NOT NULL,         -- header regions, column map, row rules
  scope           jsonb NOT NULL,         -- issuer + layout by default
  state           text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','trusted','retired')),
  uses            int  NOT NULL DEFAULT 0,
  corrections     int  NOT NULL DEFAULT 0,
  check_failures  int  NOT NULL DEFAULT 0,
  source          text NOT NULL,          -- hand-written, investigator, map-correction
  created_at      timestamptz NOT NULL DEFAULT now(),
  state_changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX layout_profiles_fp_idx ON layout_profiles (fingerprint);

CREATE TABLE documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id             uuid NOT NULL REFERENCES files(id),
  document_type_id    uuid REFERENCES document_types(id),
  issuer_id           uuid REFERENCES issuers(id),
  status              text NOT NULL DEFAULT 'received'
                       CHECK (status IN ('received','processing','declined','in_review','approved','failed')),
  decline_reason      text,
  matched_profile_id  uuid REFERENCES layout_profiles(id),
  page_from           int,
  page_to             int,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id          uuid NOT NULL REFERENCES files(id),
  document_id      uuid REFERENCES documents(id),
  page_number      int  NOT NULL,
  page_kind        text NOT NULL DEFAULT 'unknown', -- statement, cover, terms, blank, unknown
  quality_score    real,
  quality_detail   jsonb,
  text_layer_trust text NOT NULL DEFAULT 'unknown' CHECK (text_layer_trust IN ('trusted','distrusted','none','unknown')),
  width            real,
  height           real,
  image_key        text,
  UNIQUE (file_id, page_number)
);

CREATE TABLE elements (
  id          text NOT NULL,             -- stable element ID, e.g. p1-w0012
  page_id     uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('word','line','cell')),
  text        text NOT NULL,
  x0 real, y0 real, x1 real, y1 real,
  row_index   int,                       -- cells
  col_index   int,
  children    text[],                    -- a line's word IDs
  source      text NOT NULL,             -- text_layer, ocr:<engine>, sheet
  PRIMARY KEY (page_id, id)
);

CREATE TABLE extracted_values (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  value_ref       text NOT NULL,         -- field:opening_balance | row:12:debit
  value_version   int  NOT NULL DEFAULT 1,
  raw_text        text,
  value           jsonb,                 -- typed value (paise, ISO date, string)
  grounding       text[] NOT NULL DEFAULT '{}', -- element IDs
  grounding_page  int,
  status          text NOT NULL CHECK (status IN ('verified','needs_look','check_failed','cannot_check')),
  status_reason   text,
  read_by         text NOT NULL,         -- profile:<id>, ocr:<engine>, correction, ...
  model_confidence real,                 -- recorded, never changes a status
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, value_ref, value_version)
);

CREATE TABLE check_results (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  run_id        uuid NOT NULL,
  check_id      text NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('passed','failed','not_applicable','could_not_run')),
  covers        text[] NOT NULL DEFAULT '{}',  -- value refs
  location      jsonb,
  message       text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ── Review ───────────────────────────────────────────────────────────────────

CREATE TABLE corrections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES documents(id),
  value_ref     text,
  from_value    jsonb,
  to_value      jsonb,
  method        text NOT NULL CHECK (method IN ('edit','map','words','repair')),
  reason        text,
  not_on_page   boolean NOT NULL DEFAULT false,
  corrected_by  text NOT NULL,
  learned_item  jsonb,                   -- which candidate it produced
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE repair_suggestions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  check_id      text NOT NULL,
  kind          text NOT NULL,           -- missed_row, swapped_dr_cr, misread_digit
  before        jsonb NOT NULL,
  after         jsonb NOT NULL,
  state         text NOT NULL DEFAULT 'open' CHECK (state IN ('open','accepted','dismissed')),
  decided_by    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE approvals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id      uuid NOT NULL REFERENCES documents(id),
  approved_by      text NOT NULL,
  accepted_failures jsonb,               -- check failures accepted with reasons
  versions         jsonb NOT NULL,       -- profile, rules, models, prompts, definition
  is_audit_sample  boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- ── Learning ─────────────────────────────────────────────────────────────────

CREATE TABLE rules (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type      text NOT NULL,
  condition          jsonb NOT NULL,
  action             jsonb NOT NULL,
  source_instruction text,
  scope              jsonb NOT NULL,
  state              text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','trusted','retired')),
  uses               int NOT NULL DEFAULT 0,
  corrections        int NOT NULL DEFAULT 0,
  created_by         text NOT NULL,
  approved_by        text[],
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE aliases (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label       text NOT NULL,
  field       text NOT NULL,
  scope       jsonb NOT NULL,
  state       text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','trusted','retired')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE examples (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crop_key    text NOT NULL,
  reading     jsonb NOT NULL,
  scope       jsonb NOT NULL,
  state       text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','trusted','retired')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE model_calls (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     uuid REFERENCES documents(id),
  purpose         text NOT NULL,         -- investigator, interpreter, ocr, second_reading
  provider        text NOT NULL,
  model           text NOT NULL,
  prompt_version  text,
  input_tokens    int,
  output_tokens   int,
  cost_usd        numeric(12,6),
  duration_ms     int,
  result          jsonb,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- ── Settings (versioned, tune behaviour without code changes) ───────────────

CREATE TABLE settings (
  key         text NOT NULL,
  version     int  NOT NULL,
  value       jsonb NOT NULL,
  changed_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, version)
);

INSERT INTO settings (key, version, value, changed_by) VALUES
  ('learning.trusted_after_approved_docs', 1, '3', 'seed'),
  ('learning.retire_after_corrections',   1, '3', 'seed'),
  ('agents.investigator_step_limit',      1, '12', 'seed'),
  ('agents.interpreter_step_limit',       1, '6', 'seed'),
  ('review.audit_sample_rate',            1, '0.05', 'seed'),
  ('checks.money_tolerance_paise',        1, '1', 'seed'),
  ('retention.upload_days',               1, '30', 'seed'),
  ('ai.daily_spend_cap_usd',              1, '20', 'seed');
