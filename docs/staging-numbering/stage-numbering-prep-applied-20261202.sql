-- Staging rehearsal reference only. Do not apply in Production or as a migration.
BEGIN;
SET LOCAL lock_timeout = '1200ms';
SET LOCAL statement_timeout = '7s';
DO $prepare$
DECLARE
  floor_before bigint;
  version_before bigint;
  next_before numeric;
  found_policy boolean;
BEGIN
  IF current_database() <> 'aqlan_center_mini_v2'
     OR pg_catalog.to_regnamespace('numbering_bridge') IS NOT NULL
     OR pg_catalog.to_regclass('public.patient_number_retirements') IS NOT NULL
     OR pg_catalog.to_regclass('public.retired_patient_numbers') IS NULL
     OR pg_catalog.to_regprocedure('public.aqlan_patient_number_next()') IS NULL
  THEN RAISE EXCEPTION 'Unexpected target; rollback'; END IF;
  LOCK TABLE public.patient_numbering_policy IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='public.patient_numbering_policy'::regclass AND tgname='patient_number_policy_monotonic' AND tgenabled IN ('O','A'))
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='public.patients'::regclass AND tgname='patient_number_identity_guard' AND tgenabled IN ('O','A'))
     OR EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid='public.patient_numbering_policy'::regclass AND attname IN ('prefix','first_number') AND attnum>0 AND NOT attisdropped)
     OR EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid='public.patient_numbering_policy'::regclass AND conname='patient_numbering_managed_first_range')
  THEN RAISE EXCEPTION 'Legacy guards or target schema differ; rollback'; END IF;
  SELECT minimum_next, version INTO floor_before, version_before FROM public.patient_numbering_policy WHERE singleton;
  found_policy := FOUND;
  SELECT public.aqlan_patient_number_next() INTO STRICT next_before;
  IF found_policy AND (floor_before < 7000 OR version_before < 1) THEN RAISE EXCEPTION 'Unexpected legacy policy'; END IF;
  ALTER TABLE public.patient_numbering_policy
    ADD COLUMN prefix text COLLATE "C",
    ADD COLUMN first_number bigint,
    ADD CONSTRAINT patient_numbering_preflight_pair CHECK (
      (prefix IS NULL AND first_number IS NULL)
      OR (prefix IS NOT NULL AND first_number IS NOT NULL AND prefix ~ '^[A-Z]{1,6}$'
          AND first_number BETWEEN CASE WHEN prefix='P' THEN 7000 ELSE 1 END AND repeat('9',19-length(prefix))::bigint)
    );
  IF (found_policy AND NOT EXISTS (SELECT FROM public.patient_numbering_policy WHERE singleton AND minimum_next=floor_before AND version=version_before AND prefix IS NULL AND first_number IS NULL))
     OR (NOT found_policy AND EXISTS (SELECT FROM public.patient_numbering_policy))
     OR public.aqlan_patient_number_next() IS DISTINCT FROM next_before
  THEN RAISE EXCEPTION 'Legacy state changed; rollback'; END IF;
END
$prepare$;
COMMIT;
SELECT 'STAGE_NUMBERING_PREPARED_LOCKED' WHERE to_regnamespace('numbering_bridge') IS NULL AND EXISTS (
  SELECT FROM pg_constraint WHERE conrelid='public.patient_numbering_policy'::regclass AND conname='patient_numbering_preflight_pair'
);
