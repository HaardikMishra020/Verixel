-- Phase 3.7: aliases and corrected examples, the two learned items besides layout profiles.
--
-- Alias: a label on the page and the field it means ("Withdrawal Amt." → debit). Every label in a
-- layout profile becomes an alias of that profile, so aliases come from every way a profile is
-- made: a person mapping the page, the investigator, or a developer. A trigger does this, so no path
-- that saves a profile can forget it. An alias follows its profile's state (a layout trusted after
-- replay vouches for its labels) unless a person switched it off; that choice sticks.
-- Aliases are hints only: they help a person or the investigator find a column on a new layout;
-- code still reads and checks every value.
--
-- Corrected example: the lines of a page around a corrected value, the wrong reading and the right
-- one. Kept from every correction, scoped to the layout it was read with. The crop image is cut from
-- the region later (Phase 4, page images), so crop_key stays empty until then.

ALTER TABLE aliases
  ADD COLUMN document_type    text,
  ADD COLUMN kind             text CHECK (kind IN ('column', 'field')),
  ADD COLUMN profile_id       uuid REFERENCES layout_profiles(id),
  ADD COLUMN switched_off     boolean NOT NULL DEFAULT false,
  ADD COLUMN state_reason     text,
  ADD COLUMN state_changed_by text,
  ADD COLUMN state_changed_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX aliases_profile_label_idx ON aliases (profile_id, kind, field, label);
CREATE INDEX aliases_label_idx ON aliases (lower(label));

CREATE FUNCTION aliases_from_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO aliases (document_type, kind, field, label, profile_id, scope, state, state_reason, state_changed_by)
    SELECT NEW.document_type, l.kind, l.field, l.label, NEW.id,
           jsonb_build_object('issuer', NEW.profile->>'issuer', 'layoutVersion', (NEW.profile->>'layoutVersion')::int),
           NEW.state, 'from layout ' || (NEW.profile->>'id'), 'system'
    FROM (
      SELECT 'column' AS kind, c.key AS field, jsonb_array_elements_text(c.value->'labels') AS label
        FROM jsonb_each(COALESCE(NEW.profile->'table'->'columns', '{}'::jsonb)) c
      UNION
      SELECT 'field', h.key, jsonb_array_elements_text(h.value->'labels')
        FROM jsonb_each(COALESCE(NEW.profile->'header', '{}'::jsonb)) h
    ) l
    ON CONFLICT DO NOTHING;
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    UPDATE aliases
       SET state = NEW.state, state_changed_at = now(), state_changed_by = 'system',
           state_reason = 'follows layout ' || (NEW.profile->>'id') || ' (' || NEW.state || ')'
     WHERE profile_id = NEW.id AND NOT switched_off;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER layout_profiles_aliases
  AFTER INSERT OR UPDATE OF state ON layout_profiles
  FOR EACH ROW EXECUTE FUNCTION aliases_from_profile();

-- Profiles saved before this migration get their aliases now.
INSERT INTO aliases (document_type, kind, field, label, profile_id, scope, state, state_reason, state_changed_by)
SELECT p.document_type, l.kind, l.field, l.label, p.id,
       jsonb_build_object('issuer', p.profile->>'issuer', 'layoutVersion', (p.profile->>'layoutVersion')::int),
       p.state, 'from layout ' || (p.profile->>'id'), 'system'
FROM layout_profiles p,
LATERAL (
  SELECT 'column' AS kind, c.key AS field, jsonb_array_elements_text(c.value->'labels') AS label
    FROM jsonb_each(COALESCE(p.profile->'table'->'columns', '{}'::jsonb)) c
  UNION
  SELECT 'field', h.key, jsonb_array_elements_text(h.value->'labels')
    FROM jsonb_each(COALESCE(p.profile->'header', '{}'::jsonb)) h
) l
ON CONFLICT DO NOTHING;

ALTER TABLE examples
  ALTER COLUMN crop_key DROP NOT NULL,
  ADD COLUMN document_id      uuid REFERENCES documents(id) ON DELETE CASCADE,
  ADD COLUMN profile_id       uuid REFERENCES layout_profiles(id),
  ADD COLUMN correction_id    uuid REFERENCES corrections(id),
  ADD COLUMN value_ref        text,
  ADD COLUMN field            text,
  -- {page, line_ids, lines: [text], bbox: [x0,y0,x1,y1] | null}
  ADD COLUMN region           jsonb,
  ADD COLUMN created_by       text,
  ADD COLUMN state_reason     text,
  ADD COLUMN state_changed_by text,
  ADD COLUMN state_changed_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX examples_profile_idx ON examples (profile_id);
CREATE INDEX examples_document_idx ON examples (document_id, value_ref);
