-- Sign-in for invited testers. No passwords: an admin issues a one-time invite link; opening it
-- starts a session. Tokens are stored only as SHA-256 hashes.
CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       text NOT NULL UNIQUE,
  name        text NOT NULL,
  role        text NOT NULL DEFAULT 'reviewer' CHECK (role IN ('admin','reviewer')),
  disabled    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invites (
  token_hash  char(64) PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  created_by  uuid REFERENCES users(id),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  char(64) PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  expires_at  timestamptz NOT NULL,
  last_seen   timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

ALTER TABLE files ADD COLUMN uploaded_by_user uuid REFERENCES users(id);

INSERT INTO settings (key, version, value, changed_by) VALUES
  ('auth.invite_days',  1, '7',  'seed'),
  ('auth.session_days', 1, '30', 'seed');
