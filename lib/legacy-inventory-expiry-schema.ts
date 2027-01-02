import { checksumOf, type MigrationFile } from "./migration-files";

export const LEGACY_INVENTORY_EXPIRY_SQL = String.raw`-- 0178: immutable forward legacy inventory issue allocation, no backfill.
-- NULL is the historical aggregate ledger. New ordinary issue writers record
-- one versioned witness on the same movement as the quantity and audit.
ALTER TABLE public.inventory_movements ADD COLUMN legacy_issue_allocation JSONB;

CREATE FUNCTION public.aqlan_legacy_inventory_issue_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.legacy_issue_allocation IS DISTINCT FROM OLD.legacy_issue_allocation
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'legacy_inventory_issue_allocation_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER legacy_inventory_issue_allocation_immutable
  BEFORE UPDATE OF legacy_issue_allocation, id, created_at ON public.inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.aqlan_legacy_inventory_issue_immutable();

-- Deferred so a complete backup can restore rows in any physical heap order.
-- Ordinary issue still validates actual residual capacity under the item lock
-- before INSERT; this independent DB witness guard additionally rejects bogus
-- shape, chronology, cross-item source, zero/overprecise quantity, duplicate
-- source, wrong sum, and explicit source over-allocation. It does not reinterpret
-- historical unmarked movement attribution or authorize a clinical lot.
CREATE FUNCTION public.aqlan_validate_legacy_inventory_issue_allocation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  witness JSONB := NEW.legacy_issue_allocation;
  line JSONB; issued_on DATE; clinic_zone TEXT; requires_expiry BOOLEAN; source_id INTEGER; source RECORD;
  seen INTEGER[] := ARRAY[]::INTEGER[]; allocated NUMERIC := 0;
  line_qty NUMERIC; witnessed_qty NUMERIC;
BEGIN
  IF witness IS NULL THEN RETURN NEW; END IF;
  -- The application already holds this lock; independently serialize witness
  -- validation even for a directly inserted marker.
  PERFORM 1 FROM public.inventory_items WHERE id = NEW.item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'legacy_inventory_issue_allocation_missing_item'; END IF;
  IF NEW.kind <> 'out' OR NEW.qty <= 0 OR NEW.is_return
     OR jsonb_typeof(witness) IS DISTINCT FROM 'object'
     OR witness->'version' IS DISTINCT FROM '1'::jsonb
     OR jsonb_typeof(witness->'issuedOn') IS DISTINCT FROM 'string'
     OR (witness->>'issuedOn') !~ '^\d{4}-\d{2}-\d{2}$'
     OR jsonb_typeof(witness->'clinicZone') IS DISTINCT FROM 'string'
     OR jsonb_typeof(witness->'requiresExpiry') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(witness->'sources') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'legacy_inventory_issue_allocation_invalid';
  END IF;
  issued_on := (witness->>'issuedOn')::date;
  clinic_zone := witness->>'clinicZone';
  requires_expiry := (witness->>'requiresExpiry')::boolean;
  IF length(clinic_zone) NOT BETWEEN 1 AND 100 OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = clinic_zone
  ) THEN RAISE EXCEPTION 'legacy_inventory_issue_allocation_invalid_zone'; END IF;
  -- The app captures this exact server instant while holding the item lock.
  -- Restores preserve the original timestamp and zone; arbitrary privileged
  -- SQL that forges both is outside the application trust boundary.
  IF (NEW.created_at AT TIME ZONE clinic_zone)::date <> issued_on THEN
    RAISE EXCEPTION 'legacy_inventory_issue_allocation_day_mismatch';
  END IF;
  IF NOT requires_expiry AND EXISTS (
    SELECT 1 FROM public.inventory_movements m
    WHERE m.item_id = NEW.item_id AND m.id < NEW.id AND m.kind = 'in' AND m.expiry_date IS NOT NULL
  ) THEN RAISE EXCEPTION 'legacy_inventory_issue_allocation_expiry_policy_mismatch'; END IF;
  IF jsonb_array_length(witness->'sources') = 0 THEN
    RAISE EXCEPTION 'legacy_inventory_issue_allocation_empty';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(witness->'sources') LOOP
    IF jsonb_typeof(line) IS DISTINCT FROM 'object'
       OR jsonb_typeof(line->'movementId') IS DISTINCT FROM 'number'
       OR (line->>'movementId') !~ '^[1-9][0-9]*$'
       OR jsonb_typeof(line->'quantity') IS DISTINCT FROM 'string'
       OR (line->>'quantity') !~ '^[0-9]+(\.[0-9]{1,3})?$' THEN
      RAISE EXCEPTION 'legacy_inventory_issue_allocation_invalid_line';
    END IF;
    source_id := (line->>'movementId')::integer;
    line_qty := (line->>'quantity')::numeric;
    IF source_id >= NEW.id OR source_id = ANY(seen) OR line_qty <= 0 THEN
      RAISE EXCEPTION 'legacy_inventory_issue_allocation_invalid_source';
    END IF;
    seen := array_append(seen, source_id);
    SELECT m.item_id, m.kind, m.qty, m.expiry_date INTO source
      FROM public.inventory_movements m WHERE m.id = source_id;
    IF NOT FOUND OR source.item_id <> NEW.item_id
       OR source.kind NOT IN ('in','adjust') OR source.qty <= 0 OR line_qty > source.qty
       OR (source.kind = 'in' AND source.expiry_date IS NOT NULL AND source.expiry_date < issued_on)
       OR ((source.kind = 'adjust' OR source.expiry_date IS NULL) AND requires_expiry) THEN
      RAISE EXCEPTION 'legacy_inventory_issue_allocation_ineligible_source';
    END IF;
    SELECT COALESCE(SUM((entry->>'quantity')::numeric), 0) INTO witnessed_qty
      FROM public.inventory_movements m
      CROSS JOIN LATERAL jsonb_array_elements(m.legacy_issue_allocation->'sources') entry
      WHERE m.item_id = NEW.item_id AND m.legacy_issue_allocation IS NOT NULL
        AND entry->>'movementId' = source_id::text;
    IF witnessed_qty > source.qty THEN
      RAISE EXCEPTION 'legacy_inventory_issue_allocation_source_overdrawn';
    END IF;
    allocated := allocated + line_qty;
  END LOOP;
  IF allocated <> NEW.qty THEN
    RAISE EXCEPTION 'legacy_inventory_issue_allocation_sum_mismatch';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER legacy_inventory_issue_allocation_valid
  AFTER INSERT ON public.inventory_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.legacy_issue_allocation IS NOT NULL)
  EXECUTE FUNCTION public.aqlan_validate_legacy_inventory_issue_allocation();
`;
export const LEGACY_INVENTORY_EXPIRY_MIGRATION: MigrationFile = { version: "0178", name: "legacy_inventory_expiry_issue_evidence", filename: "0178_legacy_inventory_expiry_issue_evidence.sql", sql: LEGACY_INVENTORY_EXPIRY_SQL, checksum: checksumOf(LEGACY_INVENTORY_EXPIRY_SQL) };
