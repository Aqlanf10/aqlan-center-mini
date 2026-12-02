
CREATE TABLE staff_restore_hold (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  hold_id UUID NOT NULL,
  source_manifest_digest TEXT NOT NULL CHECK (source_manifest_digest ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  state TEXT NOT NULL DEFAULT 'held' CHECK (state = 'held')
);
CREATE FUNCTION staff_restore_hold_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  state_relation regclass;
  sealed boolean := false;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'restore hold cannot be truncated'; END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'restore hold is immutable'; END IF;
  IF TG_OP = 'DELETE' THEN
    -- The identity state of THIS table's schema only (never the caller's search_path).
    state_relation := to_regclass(format('%I.staff_identity_state', TG_TABLE_SCHEMA));
    IF state_relation IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE singleton AND status = %L)', state_relation, 'ready') INTO sealed;
    END IF;
    IF NOT sealed THEN
      RAISE EXCEPTION 'restore hold is released only by the reviewed seal of this target';
    END IF;
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER staff_restore_hold_guard_row BEFORE INSERT OR UPDATE OR DELETE ON staff_restore_hold
  FOR EACH ROW EXECUTE FUNCTION staff_restore_hold_guard();
CREATE TRIGGER staff_restore_hold_no_truncate BEFORE TRUNCATE ON staff_restore_hold
  FOR EACH STATEMENT EXECUTE FUNCTION staff_restore_hold_guard();
