-- Staging rehearsal reference only. Do not apply in Production or as a migration.
BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='7s';
DO $revert$
DECLARE prior_next numeric;
BEGIN
  IF current_database() <> 'aqlan_center_mini_v2'
     OR to_regnamespace('numbering_bridge') IS NOT NULL
     OR to_regclass('public.patient_number_retirements') IS NOT NULL
  THEN RAISE EXCEPTION 'Not a locked Stage preparation'; END IF;
  LOCK TABLE public.patient_numbering_policy IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.patient_numbering_policy'::regclass AND conname='patient_numbering_preflight_pair')
     OR EXISTS (SELECT FROM public.patient_numbering_policy WHERE prefix IS NOT NULL OR first_number IS NOT NULL)
  THEN RAISE EXCEPTION 'Prepared fields are absent or not empty; no changes'; END IF;
  SELECT public.aqlan_patient_number_next() INTO STRICT prior_next;
  ALTER TABLE public.patient_numbering_policy DROP CONSTRAINT patient_numbering_preflight_pair, DROP COLUMN prefix, DROP COLUMN first_number;
  IF public.aqlan_patient_number_next() IS DISTINCT FROM prior_next THEN
    RAISE EXCEPTION 'Legacy number changed; rolling back';
  END IF;
END
$revert$;
COMMIT;
SELECT 'STAGE_NUMBERING_PREP_REVERTED_NO_DATA_CHANGE' WHERE NOT EXISTS (
  SELECT FROM pg_attribute WHERE attrelid='public.patient_numbering_policy'::regclass AND attname IN ('prefix','first_number') AND attnum>0 AND NOT attisdropped
);
