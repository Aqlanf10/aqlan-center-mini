/** Coordinated idempotent runtime schemas for migrations 0152..0161. Byte-identical to migrations/*.sql. */

export const INVOICE_ARCHIVE_SQL = String.raw`-- 0081: immutable invoice action evidence; empty reset only, never history deletion.
-- Documentary state only: no invoice status, debt, receipt, clinical or commission mutation.
CREATE TABLE IF NOT EXISTS invoice_archive_events (
  id BIGSERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL,
  invoice_created_at TIMESTAMPTZ NOT NULL,
  currency TEXT NOT NULL CONSTRAINT invoice_archive_currency CHECK (currency IN ('YER','SAR','USD')),
  version INTEGER NOT NULL CONSTRAINT invoice_archive_version_positive CHECK (version > 0),
  action TEXT NOT NULL CONSTRAINT invoice_archive_action CHECK (action IN ('archive','restore')),
  reason TEXT NOT NULL CONSTRAINT invoice_archive_reason CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  idempotency_key TEXT NOT NULL UNIQUE CONSTRAINT invoice_archive_key CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  request_hash TEXT NOT NULL CONSTRAINT invoice_archive_hash CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor TEXT NOT NULL CONSTRAINT invoice_archive_actor CHECK (length(btrim(actor)) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT invoice_archive_invoice_version UNIQUE (invoice_id, version)
);
CREATE INDEX IF NOT EXISTS invoice_archive_patient_idx ON invoice_archive_events(patient_id, invoice_id, version DESC);

-- Terminal refusals do not advance documentary state or change financial history.
CREATE TABLE IF NOT EXISTS invoice_archive_rejections (
  idempotency_key TEXT PRIMARY KEY CONSTRAINT invoice_archive_rejection_key CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_hash TEXT NOT NULL CONSTRAINT invoice_archive_rejection_hash CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  code TEXT NOT NULL CONSTRAINT invoice_archive_rejection_code CHECK (code IN ('period_locked','policy_decision_required')),
  message TEXT NOT NULL CONSTRAINT invoice_archive_rejection_message CHECK (length(btrim(message)) > 0),
  rejected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION aqlan_invoice_archive_rejection_guard() RETURNS TRIGGER AS $$
DECLARE has_rows BOOLEAN;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'invoice action reset requires READ COMMITTED';
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I)', TG_TABLE_SCHEMA, TG_TABLE_NAME) INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'invoice action history cannot be truncated'; END IF;
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'invoice archive refusal evidence is append-only'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('invoice-archive:' || NEW.idempotency_key));
  IF EXISTS (SELECT 1 FROM invoice_archive_events WHERE idempotency_key=NEW.idempotency_key) THEN
    RAISE EXCEPTION 'invoice archive command already succeeded';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS invoice_archive_rejections_guard ON invoice_archive_rejections;
CREATE TRIGGER invoice_archive_rejections_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_archive_rejections
  FOR EACH ROW EXECUTE FUNCTION aqlan_invoice_archive_rejection_guard();
DROP TRIGGER IF EXISTS invoice_archive_rejections_no_truncate ON invoice_archive_rejections;
CREATE TRIGGER invoice_archive_rejections_no_truncate BEFORE TRUNCATE ON invoice_archive_rejections
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_invoice_archive_rejection_guard();

CREATE OR REPLACE FUNCTION aqlan_invoice_archive_event_guard() RETURNS TRIGGER AS $$
DECLARE target invoices%ROWTYPE; previous invoice_archive_events%ROWTYPE; has_rows BOOLEAN;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'invoice action reset requires READ COMMITTED';
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I)', TG_TABLE_SCHEMA, TG_TABLE_NAME) INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'invoice action history cannot be truncated'; END IF;
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'invoice archive evidence is append-only'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('invoice-archive:' || NEW.idempotency_key));
  IF EXISTS (SELECT 1 FROM invoice_archive_rejections WHERE idempotency_key=NEW.idempotency_key) THEN
    RAISE EXCEPTION 'invoice archive command was permanently refused';
  END IF;
  SELECT * INTO target FROM invoices WHERE id=NEW.invoice_id FOR UPDATE;
  IF target.id IS NULL OR target.patient_id <> NEW.patient_id OR target.invoice_number <> NEW.invoice_number
    OR target.created_at <> NEW.invoice_created_at OR target.base_currency <> NEW.currency THEN
    RAISE EXCEPTION 'invoice archive ownership mismatch';
  END IF;
  -- Actor identity is historical evidence. Current role/name/activity is checked
  -- by the transactional writer, never during append-only backup replay.
  SELECT * INTO previous FROM invoice_archive_events WHERE invoice_id=NEW.invoice_id ORDER BY version DESC LIMIT 1;
  IF NEW.version <> COALESCE(previous.version,0)+1 OR NEW.action=COALESCE(previous.action,'restore') THEN
    RAISE EXCEPTION 'invoice archive version/state mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS invoice_archive_events_guard ON invoice_archive_events;
CREATE TRIGGER invoice_archive_events_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_archive_events
  FOR EACH ROW EXECUTE FUNCTION aqlan_invoice_archive_event_guard();

DROP TRIGGER IF EXISTS invoice_archive_events_no_truncate ON invoice_archive_events;
CREATE TRIGGER invoice_archive_events_no_truncate BEFORE TRUNCATE ON invoice_archive_events
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_invoice_archive_event_guard();
`;

export const INVOICE_SERVICE_ADDITIONS_SQL = String.raw`-- 0082: immutable invoice action evidence; empty reset only, never history deletion.
CREATE TABLE IF NOT EXISTS invoice_service_additions (
  id BIGSERIAL PRIMARY KEY,
  original_invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  additional_invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE RESTRICT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL CHECK (currency IN ('YER','SAR','USD')),
  source_hash TEXT NOT NULL CHECK (source_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_by TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  receipt JSONB NOT NULL CHECK (jsonb_typeof(receipt)='object'),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (original_invoice_id<>additional_invoice_id)
);
CREATE INDEX IF NOT EXISTS invoice_service_additions_original_idx ON invoice_service_additions(original_invoice_id,id);
CREATE TABLE IF NOT EXISTS invoice_service_addition_rejections (
  idempotency_key TEXT PRIMARY KEY CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  original_invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  expected_source_hash TEXT NOT NULL CHECK (expected_source_hash ~ '^[a-f0-9]{64}$'),
  observed_source_hash TEXT NOT NULL CHECK (observed_source_hash ~ '^[a-f0-9]{64}$'),
  rejected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION aqlan_invoice_service_addition_immutable() RETURNS TRIGGER AS $$
DECLARE has_rows BOOLEAN;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'invoice action reset requires READ COMMITTED';
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I)', TG_TABLE_SCHEMA, TG_TABLE_NAME) INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'invoice action history cannot be truncated'; END IF;
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'invoice service addition evidence is immutable';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS invoice_service_additions_immutable ON invoice_service_additions;
CREATE TRIGGER invoice_service_additions_immutable BEFORE UPDATE OR DELETE ON invoice_service_additions
  FOR EACH ROW EXECUTE FUNCTION aqlan_invoice_service_addition_immutable();
DROP TRIGGER IF EXISTS invoice_service_additions_no_truncate ON invoice_service_additions;
CREATE TRIGGER invoice_service_additions_no_truncate BEFORE TRUNCATE ON invoice_service_additions
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_invoice_service_addition_immutable();
DROP TRIGGER IF EXISTS invoice_service_addition_rejections_immutable ON invoice_service_addition_rejections;
CREATE TRIGGER invoice_service_addition_rejections_immutable BEFORE UPDATE OR DELETE ON invoice_service_addition_rejections
  FOR EACH ROW EXECUTE FUNCTION aqlan_invoice_service_addition_immutable();
DROP TRIGGER IF EXISTS invoice_service_addition_rejections_no_truncate ON invoice_service_addition_rejections;
CREATE TRIGGER invoice_service_addition_rejections_no_truncate BEFORE TRUNCATE ON invoice_service_addition_rejections
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_invoice_service_addition_immutable();
CREATE OR REPLACE FUNCTION aqlan_invoice_service_addition_validate() RETURNS TRIGGER AS $$
DECLARE original invoices%ROWTYPE; additional invoices%ROWTYPE;
BEGIN
  SELECT * INTO original FROM invoices WHERE id=NEW.original_invoice_id;
  SELECT * INTO additional FROM invoices WHERE id=NEW.additional_invoice_id;
  IF original.id IS NULL OR additional.id IS NULL
    OR original.patient_id<>NEW.patient_id OR additional.patient_id<>NEW.patient_id
    OR original.base_currency<>NEW.currency OR additional.base_currency<>NEW.currency
    OR additional.total_minor-additional.discount_minor<=0
    OR additional.idempotency_key IS DISTINCT FROM NEW.idempotency_key
    OR additional.created_by IS DISTINCT FROM NEW.created_by
    OR (SELECT count(*) FROM invoice_items WHERE invoice_id=additional.id)<>1
    OR EXISTS(SELECT 1 FROM invoice_service_addition_rejections WHERE idempotency_key=NEW.idempotency_key)
    OR (NEW.receipt->>'originalInvoiceId')::integer IS DISTINCT FROM original.id
    OR (NEW.receipt->>'additionalInvoiceId')::integer IS DISTINCT FROM additional.id
    OR NEW.receipt->>'additionalInvoiceNumber' IS DISTINCT FROM additional.invoice_number
    OR (NEW.receipt->>'patientId')::integer IS DISTINCT FROM NEW.patient_id
    OR NEW.receipt->>'currency' IS DISTINCT FROM NEW.currency
    OR NEW.receipt->>'idempotencyKey' IS DISTINCT FROM NEW.idempotency_key
    OR NEW.receipt->>'requestHash' IS DISTINCT FROM NEW.request_hash
    OR NEW.receipt->>'createdBy' IS DISTINCT FROM NEW.created_by
    OR (NEW.receipt->>'addedNetMinor')::bigint IS DISTINCT FROM additional.total_minor-additional.discount_minor
    OR (NEW.receipt->>'cashMovementMinor')::integer IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'invoice service addition ownership or acknowledgement mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS invoice_service_additions_validate ON invoice_service_additions;
CREATE TRIGGER invoice_service_additions_validate BEFORE INSERT ON invoice_service_additions
  FOR EACH ROW EXECUTE FUNCTION aqlan_invoice_service_addition_validate();
`;

export const INSURANCE_BILLING_SQL = String.raw`-- 0154: Insurance billing automation (companies, approvals, append-only payments).
-- Source: docs/handoffs/mini-port-schema/0098_insurance_billing_automation.sql
-- Billing & Insurance Automation: insurance companies, documented insurer approvals,
-- and append-only insurer payments/refunds. Strictly multi-currency isolated.

CREATE SEQUENCE IF NOT EXISTS insurance_receipt_number_seq START 1;

CREATE TABLE IF NOT EXISTS insurance_companies (
  id               SERIAL PRIMARY KEY,
  name             TEXT NOT NULL,
  code             TEXT UNIQUE,
  phone            TEXT,
  email            TEXT,
  contact_person   TEXT,
  default_currency TEXT NOT NULL DEFAULT 'YER' CHECK (default_currency IN ('YER', 'SAR', 'USD')),
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  note             TEXT,
  created_by       TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_insurance_companies_active_name
  ON insurance_companies (is_active, name);

CREATE TABLE IF NOT EXISTS insurance_approvals (
  id                    SERIAL PRIMARY KEY,
  insurance_company_id  INTEGER NOT NULL REFERENCES insurance_companies(id) ON DELETE RESTRICT,
  insurer_name_snapshot TEXT NOT NULL,
  patient_id            INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  invoice_id            INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  plan_id               INTEGER REFERENCES treatment_plans(id) ON DELETE SET NULL,
  approval_number       TEXT NOT NULL,
  approval_date         DATE NOT NULL,
  approved_minor        BIGINT NOT NULL CHECK (approved_minor > 0),
  currency              TEXT NOT NULL CHECK (currency IN ('YER', 'SAR', 'USD')),
  status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
  void_reason           TEXT,
  voided_by             TEXT,
  voided_at             TIMESTAMPTZ,
  note                  TEXT,
  idempotency_key       TEXT UNIQUE,
  request_hash          TEXT,
  recorded_by           TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (status = 'active' AND voided_at IS NULL)
    OR (status = 'voided' AND voided_at IS NOT NULL AND void_reason IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_insurance_approvals_active_unique
  ON insurance_approvals (insurance_company_id, invoice_id, LOWER(TRIM(approval_number)))
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_insurance_approvals_invoice_status
  ON insurance_approvals (invoice_id, status, currency);

CREATE INDEX IF NOT EXISTS idx_insurance_approvals_patient_status
  ON insurance_approvals (patient_id, status, currency);

CREATE INDEX IF NOT EXISTS idx_insurance_approvals_company_currency
  ON insurance_approvals (insurance_company_id, currency, status, approval_date);

CREATE TABLE IF NOT EXISTS insurance_payments (
  id                    SERIAL PRIMARY KEY,
  receipt_number        TEXT NOT NULL UNIQUE,
  insurance_company_id  INTEGER NOT NULL REFERENCES insurance_companies(id) ON DELETE RESTRICT,
  approval_id           INTEGER NOT NULL REFERENCES insurance_approvals(id) ON DELETE RESTRICT,
  invoice_id            INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  patient_id            INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  kind                  TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment', 'refund')),
  reversal_of_id        INTEGER REFERENCES insurance_payments(id) ON DELETE RESTRICT,
  amount_minor          BIGINT NOT NULL CHECK (amount_minor > 0),
  currency              TEXT NOT NULL CHECK (currency IN ('YER', 'SAR', 'USD')),
  method                TEXT NOT NULL DEFAULT 'transfer' CHECK (method IN ('cash', 'transfer')),
  payment_date          DATE NOT NULL,
  reference_number      TEXT,
  shift_id              INTEGER REFERENCES cashier_shifts(id) ON DELETE RESTRICT,
  note                  TEXT,
  idempotency_key       TEXT UNIQUE,
  request_hash          TEXT,
  recorded_by           TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (kind = 'payment' AND reversal_of_id IS NULL)
    OR (kind = 'refund' AND reversal_of_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_insurance_payments_approval_kind
  ON insurance_payments (approval_id, kind, currency);

CREATE INDEX IF NOT EXISTS idx_insurance_payments_company_currency
  ON insurance_payments (insurance_company_id, currency, payment_date);

CREATE INDEX IF NOT EXISTS idx_insurance_payments_invoice
  ON insurance_payments (invoice_id, currency);
`;

export const INSURANCE_COMPANY_SETTINGS_SQL = String.raw`-- 0155: Insurance company coverage rules & GL account mapping.
-- Source: docs/handoffs/mini-port-schema/0099_insurance_company_settings.sql
-- Insurance company coverage rules & GL account mapping (receivable + settlement asset).
-- Strictly additive and idempotent so databases with earlier insurance-billing upgrade cleanly.

ALTER TABLE insurance_companies
  ADD COLUMN IF NOT EXISTS default_coverage_percent SMALLINT NOT NULL DEFAULT 80,
  ADD COLUMN IF NOT EXISTS max_coverage_minor BIGINT,
  ADD COLUMN IF NOT EXISTS receivable_account_code TEXT NOT NULL DEFAULT '1202',
  ADD COLUMN IF NOT EXISTS settlement_asset_account_code TEXT NOT NULL DEFAULT '1111';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'insurance_companies_default_coverage_percent_check'
      AND conrelid = 'public.insurance_companies'::regclass
  ) THEN
    ALTER TABLE insurance_companies
      ADD CONSTRAINT insurance_companies_default_coverage_percent_check
      CHECK (default_coverage_percent >= 0 AND default_coverage_percent <= 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'insurance_companies_max_coverage_minor_check'
      AND conrelid = 'public.insurance_companies'::regclass
  ) THEN
    ALTER TABLE insurance_companies
      ADD CONSTRAINT insurance_companies_max_coverage_minor_check
      CHECK (max_coverage_minor IS NULL OR max_coverage_minor >= 0);
  END IF;
END
$$;
`;

export const LAB_WORK_INTENTS_SQL = String.raw`-- 0074 locally reserved: explicit lab identity and restore-safe deferred graph.
-- Lab-only local candidate; registration and deployment require combined review.
-- Original plan geometry only: amended/authorized replacement sources remain unsupported.
-- No dependency on deferred clinical authorization migration 0073 or cross-domain 0075.
-- Requires coordinated source-writer, replay, correction and deletion guards.
-- No legacy backfill, no financial writes, no release of identity on cancellation.

CREATE TABLE IF NOT EXISTS lab_work_intents (
  id UUID PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE NO ACTION,
  origin_kind TEXT NOT NULL CHECK (origin_kind IN ('visit','invoice')),
  origin_visit_id INTEGER REFERENCES visits(id) ON DELETE NO ACTION,
  origin_invoice_id INTEGER REFERENCES invoices(id) ON DELETE NO ACTION,
  group_kind TEXT NOT NULL CHECK (group_kind IN ('single','bridge')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','materialized','cancelled')),
  prescription JSONB NOT NULL CHECK (jsonb_typeof(prescription) = 'object'),
  initial_order_id INTEGER UNIQUE REFERENCES lab_orders(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE NO ACTION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id,patient_id),
  CHECK ((origin_kind='visit' AND origin_visit_id IS NOT NULL AND origin_invoice_id IS NULL)
      OR (origin_kind='invoice' AND origin_invoice_id IS NOT NULL AND origin_visit_id IS NULL)),
  CHECK (state <> 'materialized' OR initial_order_id IS NOT NULL),
  CHECK (state <> 'draft' OR initial_order_id IS NULL)
);

-- Explicit identity replaces visit/tooth dedup ONLY for new intent-bearing orders.
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS lab_work_intent_id UUID UNIQUE REFERENCES lab_work_intents(id) ON DELETE NO ACTION;
DROP INDEX IF EXISTS lab_orders_visit_tooth_uniq;
CREATE UNIQUE INDEX IF NOT EXISTS lab_orders_visit_tooth_uniq ON lab_orders(visit_id,tooth_code)
  WHERE visit_id IS NOT NULL AND status <> 'cancelled' AND lab_work_intent_id IS NULL;

CREATE TABLE IF NOT EXISTS lab_work_members (
  id UUID PRIMARY KEY,
  intent_id UUID NOT NULL,
  patient_id INTEGER NOT NULL,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE NO ACTION,
  source_category TEXT NOT NULL CHECK (source_category IN ('crown','bridge','veneer')),
  tooth_code INTEGER NOT NULL CHECK (
    tooth_code BETWEEN 11 AND 18 OR tooth_code BETWEEN 21 AND 28 OR
    tooth_code BETWEEN 31 AND 38 OR tooth_code BETWEEN 41 AND 48 OR
    tooth_code BETWEEN 51 AND 55 OR tooth_code BETWEEN 61 AND 65 OR
    tooth_code BETWEEN 71 AND 75 OR tooth_code BETWEEN 81 AND 85),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 64),
  plan_item_id INTEGER REFERENCES plan_items(id) ON DELETE NO ACTION,
  doctor_id INTEGER REFERENCES parties(id) ON DELETE NO ACTION,
  created_revision INTEGER NOT NULL CHECK (created_revision > 0),
  retired_revision INTEGER CHECK (retired_revision >= created_revision),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id,intent_id),
  UNIQUE (id,intent_id,patient_id),
  FOREIGN KEY (intent_id,patient_id) REFERENCES lab_work_intents(id,patient_id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS lab_work_members_intent_idx ON lab_work_members(intent_id,id);

-- Draft rows may be replaced. These point TO durable identities, never the reverse.
ALTER TABLE visit_procedures ADD COLUMN IF NOT EXISTS lab_work_intent_id UUID;
ALTER TABLE visit_procedures ADD COLUMN IF NOT EXISTS lab_work_member_id UUID;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'visit_procedure_lab_identity_pair' AND conrelid = 'visit_procedures'::regclass
  ) THEN
    ALTER TABLE visit_procedures ADD CONSTRAINT visit_procedure_lab_identity_pair CHECK ((lab_work_intent_id IS NULL) = (lab_work_member_id IS NULL));
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'visit_procedure_lab_member_fk' AND conrelid = 'visit_procedures'::regclass
  ) THEN
    ALTER TABLE visit_procedures ADD CONSTRAINT visit_procedure_lab_member_fk FOREIGN KEY (lab_work_member_id,lab_work_intent_id)
  REFERENCES lab_work_members(id,intent_id) ON DELETE NO ACTION;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS visit_procedure_lab_member_per_visit
  ON visit_procedures(visit_id,lab_work_member_id) WHERE lab_work_member_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS lab_prescription_source_memberships (
  id BIGSERIAL PRIMARY KEY,
  intent_id UUID NOT NULL,
  member_id UUID NOT NULL,
  patient_id INTEGER NOT NULL,
  plan_item_id INTEGER UNIQUE REFERENCES plan_items(id) ON DELETE NO ACTION,
  visit_procedure_id BIGINT UNIQUE REFERENCES visit_procedures(id) ON DELETE NO ACTION,
  invoice_item_id INTEGER UNIQUE REFERENCES invoice_items(id) ON DELETE NO ACTION,
  linked_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE NO ACTION,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nonnulls(plan_item_id,visit_procedure_id,invoice_item_id)=1),
  FOREIGN KEY (member_id,intent_id,patient_id)
    REFERENCES lab_work_members(id,intent_id,patient_id) ON DELETE NO ACTION
);
CREATE INDEX IF NOT EXISTS lab_prescription_sources_intent_idx ON lab_prescription_source_memberships(intent_id,id);

CREATE TABLE IF NOT EXISTS lab_work_commands (
  actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE NO ACTION,
  request_key TEXT NOT NULL CHECK (request_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE NO ACTION,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('visit','invoice')),
  source_id INTEGER NOT NULL CHECK (source_id > 0),
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id,request_key)
);
-- source_id here is an immutable audit scope, not a source-membership FK. The
-- source transaction validates it and stores the complete original response.
-- Writer MUST resolve same actor/key/hash replay before expected-revision checks.

-- Fence both parent-first application writes and parent-last isolated restore.
-- The identical transaction-scoped key is acquired BEFORE observing the parent.
-- No other transaction can supply a parent for an unresolved historical edge.
CREATE OR REPLACE FUNCTION aqlan_lab_intent_insert_lock() RETURNS TRIGGER AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('lab-intent'),hashtext(NEW.id::text)) THEN
    RAISE EXCEPTION 'lab identity is busy; retry the complete transaction' USING ERRCODE='55P03';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql VOLATILE;
DROP TRIGGER IF EXISTS lab_intent_insert_lock ON lab_work_intents;
CREATE TRIGGER lab_intent_insert_lock BEFORE INSERT ON lab_work_intents
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_intent_insert_lock();

CREATE OR REPLACE FUNCTION aqlan_lab_intent_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'lab work identity cannot be deleted'; END IF;
  IF ROW(NEW.id,NEW.patient_id,NEW.origin_kind,NEW.origin_visit_id,NEW.origin_invoice_id,
         NEW.group_kind,NEW.created_by_user_id,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id,OLD.patient_id,OLD.origin_kind,OLD.origin_visit_id,OLD.origin_invoice_id,
         OLD.group_kind,OLD.created_by_user_id,OLD.created_at)
     OR NEW.revision <> OLD.revision + 1
     OR (OLD.initial_order_id IS NOT NULL AND NEW.initial_order_id IS DISTINCT FROM OLD.initial_order_id)
     OR (OLD.state='cancelled')
     OR (OLD.state='materialized' AND NEW.state NOT IN ('materialized','cancelled'))
     OR ((OLD.state <> 'draft' OR OLD.initial_order_id IS NOT NULL) AND NEW.prescription IS DISTINCT FROM OLD.prescription)
  THEN RAISE EXCEPTION 'lab work identity or materialized specification is immutable'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_intent_immutable ON lab_work_intents;
CREATE TRIGGER lab_intent_immutable BEFORE UPDATE OR DELETE ON lab_work_intents
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_intent_immutable();

CREATE OR REPLACE FUNCTION aqlan_lab_member_scope() RETURNS TRIGGER AS $$
DECLARE intent_row lab_work_intents%ROWTYPE; plan_patient INTEGER;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('lab-intent'),hashtext(NEW.intent_id::text)) THEN
    RAISE EXCEPTION 'lab identity is busy; retry the complete transaction' USING ERRCODE='55P03';
  END IF;
  SELECT * INTO intent_row FROM lab_work_intents WHERE id=NEW.intent_id FOR UPDATE;
  IF NOT FOUND THEN
    -- VOLATILE READ COMMITTED lookup observes every parent committed before
    -- acquiring this key. Only this transaction may now insert a missing parent.
    -- Stable stale snapshots cannot establish absence and must fail closed.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'lab historical graph requires READ COMMITTED identity admission';
    END IF;
    RETURN NEW;
  END IF;
  IF intent_row.patient_id<>NEW.patient_id OR intent_row.state<>'draft'
    OR intent_row.initial_order_id IS NOT NULL OR NEW.created_revision<>intent_row.revision
    OR NEW.retired_revision IS NOT NULL
    THEN RAISE EXCEPTION 'lab member requires current active draft identity'; END IF;
  IF (intent_row.group_kind='bridge') IS DISTINCT FROM (NEW.source_category='bridge')
    OR (intent_row.group_kind='single' AND (NEW.quantity<>1 OR EXISTS (
      SELECT 1 FROM lab_work_members WHERE intent_id=NEW.intent_id AND retired_revision IS NULL)))
    THEN RAISE EXCEPTION 'lab member conflicts with explicit group kind'; END IF;
  IF NEW.plan_item_id IS NOT NULL THEN
    SELECT p.patient_id INTO plan_patient FROM plan_items i JOIN treatment_plans p ON p.id=i.plan_id WHERE i.id=NEW.plan_item_id;
    IF plan_patient IS DISTINCT FROM NEW.patient_id THEN RAISE EXCEPTION 'lab member plan patient mismatch'; END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql VOLATILE;
DROP TRIGGER IF EXISTS lab_member_scope ON lab_work_members;
CREATE TRIGGER lab_member_scope BEFORE INSERT ON lab_work_members
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_member_scope();

-- Historical edges are admissible only if the COMPLETE final graph is valid.
CREATE OR REPLACE FUNCTION aqlan_lab_member_graph() RETURNS TRIGGER AS $$
DECLARE parent lab_work_intents%ROWTYPE; plan_patient INTEGER; provider_kind TEXT;
BEGIN
  SELECT * INTO parent FROM lab_work_intents WHERE id=NEW.intent_id;
  IF NOT FOUND OR parent.patient_id<>NEW.patient_id
    OR NEW.created_revision>parent.revision
    OR (NEW.retired_revision IS NOT NULL AND (NEW.retired_revision<NEW.created_revision OR NEW.retired_revision>parent.revision))
    OR (parent.group_kind='bridge') IS DISTINCT FROM (NEW.source_category='bridge')
    OR (parent.group_kind='single' AND NEW.quantity<>1)
    OR (parent.group_kind='single' AND (SELECT count(*) FROM lab_work_members WHERE intent_id=NEW.intent_id AND retired_revision IS NULL)>1)
    OR (parent.group_kind='single' AND EXISTS (
      SELECT 1 FROM lab_work_members a JOIN lab_work_members b ON a.intent_id=b.intent_id AND a.id<b.id
      WHERE a.intent_id=NEW.intent_id
        AND (a.retired_revision IS NULL OR b.created_revision<a.retired_revision)
        AND (b.retired_revision IS NULL OR a.created_revision<b.retired_revision)))
    THEN RAISE EXCEPTION 'lab historical member graph is invalid'; END IF;
  IF NEW.plan_item_id IS NOT NULL THEN
    SELECT p.patient_id INTO plan_patient FROM plan_items i JOIN treatment_plans p ON p.id=i.plan_id WHERE i.id=NEW.plan_item_id;
    IF plan_patient IS DISTINCT FROM NEW.patient_id THEN RAISE EXCEPTION 'lab member plan patient mismatch'; END IF;
  END IF;
  IF NEW.doctor_id IS NOT NULL THEN
    SELECT kind INTO provider_kind FROM parties WHERE id=NEW.doctor_id;
    IF provider_kind IS DISTINCT FROM 'doctor' THEN RAISE EXCEPTION 'lab member performer is not a doctor'; END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_member_graph ON lab_work_members;
CREATE CONSTRAINT TRIGGER lab_member_graph AFTER INSERT OR UPDATE ON lab_work_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION aqlan_lab_member_graph();

CREATE OR REPLACE FUNCTION aqlan_lab_member_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'lab member must be retired, never deleted'; END IF;
  IF ROW(NEW.id,NEW.intent_id,NEW.patient_id,NEW.service_id,NEW.source_category,NEW.tooth_code,
         NEW.quantity,NEW.plan_item_id,NEW.doctor_id,NEW.created_revision,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.intent_id,OLD.patient_id,OLD.service_id,OLD.source_category,OLD.tooth_code,
         OLD.quantity,OLD.plan_item_id,OLD.doctor_id,OLD.created_revision,OLD.created_at)
    OR OLD.retired_revision IS NOT NULL OR NEW.retired_revision IS NULL
    OR EXISTS (SELECT 1 FROM lab_work_intents WHERE id=OLD.intent_id AND (state<>'draft' OR initial_order_id IS NOT NULL))
  THEN RAISE EXCEPTION 'lab member source cannot be repurposed or resurrected'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_member_immutable ON lab_work_members;
CREATE TRIGGER lab_member_immutable BEFORE UPDATE OR DELETE ON lab_work_members
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_member_immutable();

CREATE OR REPLACE FUNCTION aqlan_lab_append_only() RETURNS TRIGGER AS $$
BEGIN RAISE EXCEPTION 'lab source membership and replay receipts are append-only'; END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_sources_append_only ON lab_prescription_source_memberships;
CREATE TRIGGER lab_sources_append_only BEFORE UPDATE OR DELETE ON lab_prescription_source_memberships
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_append_only();
DROP TRIGGER IF EXISTS lab_commands_append_only ON lab_work_commands;
CREATE TRIGGER lab_commands_append_only BEFORE UPDATE OR DELETE ON lab_work_commands
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_append_only();

-- Deferred ownership validation allows source, order, aliases and sign timestamp
-- to be inserted in the same transaction while refusing cross-patient identities.
CREATE OR REPLACE FUNCTION aqlan_lab_intent_patient() RETURNS TRIGGER AS $$
DECLARE expected_patient INTEGER; order_intent UUID;
BEGIN
  IF NEW.origin_kind='visit' THEN SELECT patient_id INTO expected_patient FROM visits WHERE id=NEW.origin_visit_id;
  ELSE SELECT patient_id INTO expected_patient FROM invoices WHERE id=NEW.origin_invoice_id; END IF;
  IF expected_patient IS DISTINCT FROM NEW.patient_id THEN RAISE EXCEPTION 'lab origin patient mismatch'; END IF;
  IF NEW.initial_order_id IS NOT NULL THEN
    SELECT patient_id,lab_work_intent_id INTO expected_patient,order_intent FROM lab_orders WHERE id=NEW.initial_order_id;
    IF expected_patient IS DISTINCT FROM NEW.patient_id OR order_intent IS DISTINCT FROM NEW.id THEN RAISE EXCEPTION 'lab order identity/patient mismatch'; END IF;
  END IF;
  IF NEW.initial_order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM lab_work_members WHERE intent_id=NEW.id AND retired_revision IS NULL
  ) THEN RAISE EXCEPTION 'materialized lab identity requires active members'; END IF;
  IF EXISTS (SELECT 1 FROM lab_work_members m WHERE m.intent_id=NEW.id AND
    (m.patient_id<>NEW.patient_id OR m.created_revision>(SELECT revision FROM lab_work_intents WHERE id=NEW.id) OR m.retired_revision>(SELECT revision FROM lab_work_intents WHERE id=NEW.id)))
    THEN RAISE EXCEPTION 'lab identity revision graph is invalid'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_intent_patient ON lab_work_intents;
CREATE CONSTRAINT TRIGGER lab_intent_patient AFTER INSERT OR UPDATE ON lab_work_intents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION aqlan_lab_intent_patient();

CREATE OR REPLACE FUNCTION aqlan_lab_source_live_scope() RETURNS TRIGGER AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('lab-intent'),hashtext(NEW.intent_id::text)) THEN
    RAISE EXCEPTION 'lab identity is busy; retry the complete transaction' USING ERRCODE='55P03';
  END IF;
  -- Same intent fence as member creation/retirement: no live alias can race a
  -- retirement and be admitted from a stale active-member observation.
  PERFORM 1 FROM lab_work_intents WHERE id=NEW.intent_id FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM lab_work_members WHERE id=NEW.member_id AND retired_revision IS NOT NULL)
      THEN RAISE EXCEPTION 'retired lab member cannot gain source aliases'; END IF;
  ELSIF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'lab historical alias requires READ COMMITTED identity admission';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql VOLATILE;
DROP TRIGGER IF EXISTS lab_source_live_scope ON lab_prescription_source_memberships;
CREATE TRIGGER lab_source_live_scope BEFORE INSERT ON lab_prescription_source_memberships
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_source_live_scope();

-- Exact original source proof: no financial amendment is authority to replace
-- clinical service, category, quantity or tooth. Unsupported replacements refuse.
CREATE OR REPLACE FUNCTION aqlan_lab_source_patient() RETURNS TRIGGER AS $$
DECLARE m lab_work_members%ROWTYPE; pi plan_items%ROWTYPE;
  vp visit_procedures%ROWTYPE; item invoice_items%ROWTYPE; prior_item invoice_items%ROWTYPE;
  correction invoice_corrections%ROWTYPE; edge invoice_correction_lines%ROWTYPE;
  actual_patient INTEGER; signed_time TIMESTAMPTZ; seen INTEGER[] := ARRAY[]::INTEGER[];
BEGIN
  SELECT * INTO STRICT m FROM lab_work_members WHERE id=NEW.member_id;
  IF NOT EXISTS (SELECT 1 FROM lab_work_intents WHERE id=NEW.intent_id AND patient_id=NEW.patient_id)
    THEN RAISE EXCEPTION 'lab source parent is absent'; END IF;
  IF m.plan_item_id IS NOT NULL THEN
    SELECT * INTO STRICT pi FROM plan_items WHERE id=m.plan_item_id;
    IF NOT EXISTS (SELECT 1 FROM treatment_plans WHERE id=pi.plan_id AND patient_id=m.patient_id)
      THEN RAISE EXCEPTION 'lab plan source patient mismatch'; END IF;
    IF (pi.service_id,pi.tooth_code,pi.quantity,pi.category) IS DISTINCT FROM
       (m.service_id,m.tooth_code,m.quantity,m.source_category)
      THEN RAISE EXCEPTION 'lab immutable plan geometry mismatch'; END IF;
  END IF;
  IF m.plan_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM lab_prescription_source_memberships a WHERE a.plan_item_id=m.plan_item_id
      AND a.member_id=m.id AND a.intent_id=m.intent_id AND a.patient_id=m.patient_id
  ) THEN RAISE EXCEPTION 'lab source requires its canonical exact plan alias'; END IF;
  IF NEW.plan_item_id IS NOT NULL THEN
    IF NEW.plan_item_id IS DISTINCT FROM m.plan_item_id
      THEN RAISE EXCEPTION 'lab plan alias does not name its immutable member source'; END IF;
    RETURN NEW;
  END IF;
  IF m.retired_revision IS NOT NULL THEN RAISE EXCEPTION 'retired lab member cannot own materialized source aliases'; END IF;
  IF NEW.invoice_item_id IS NOT NULL THEN
    SELECT * INTO STRICT item FROM invoice_items WHERE id=NEW.invoice_item_id;
    LOOP
      IF item.id=ANY(seen) OR cardinality(seen)>=128 THEN RAISE EXCEPTION 'lab invoice lineage cycle or depth exceeded'; END IF;
      seen:=array_append(seen,item.id);
      SELECT patient_id INTO actual_patient FROM invoices WHERE id=item.invoice_id;
      IF actual_patient IS DISTINCT FROM m.patient_id THEN RAISE EXCEPTION 'lab invoice patient mismatch'; END IF;
      SELECT * INTO edge FROM invoice_correction_lines WHERE corrected_item_id=item.id;
      EXIT WHEN NOT FOUND;
      IF edge.original_item_id IS NULL THEN RAISE EXCEPTION 'lab invoice lineage has no original item'; END IF;
      SELECT * INTO STRICT correction FROM invoice_corrections WHERE id=edge.correction_id;
      SELECT * INTO STRICT prior_item FROM invoice_items WHERE id=edge.original_item_id;
      IF (correction.patient_id,correction.original_invoice_id,correction.corrected_invoice_id)
         IS DISTINCT FROM (m.patient_id,prior_item.invoice_id,item.invoice_id)
         OR ((item.source_type IS NOT NULL OR item.source_id IS NOT NULL) AND
             (item.source_type IS NULL OR item.source_id IS NULL OR
              (item.source_type,item.source_id) IS DISTINCT FROM (prior_item.source_type,prior_item.source_id)))
         OR (prior_item.service_id,prior_item.doctor_id,prior_item.quantity,prior_item.plan_item_id)
         IS DISTINCT FROM (item.service_id,item.doctor_id,item.quantity,item.plan_item_id)
        THEN RAISE EXCEPTION 'lab invoice correction changes source identity'; END IF;
      item:=prior_item;
    END LOOP;
    IF item.plan_item_id IS NOT NULL OR item.source_type='plan_item' THEN
      IF m.plan_item_id IS NULL OR (item.plan_item_id IS NOT NULL AND item.plan_item_id<>m.plan_item_id)
         OR (item.source_type='plan_item' AND item.source_id IS DISTINCT FROM m.plan_item_id)
         OR item.service_id IS DISTINCT FROM pi.service_id OR item.quantity IS DISTINCT FROM m.quantity
         OR (pi.doctor_id IS NOT NULL AND item.doctor_id IS DISTINCT FROM pi.doctor_id)
        THEN RAISE EXCEPTION 'lab invoice requires exact original plan item geometry'; END IF;
      IF item.source_type IS NULL AND item.source_id IS NULL OR item.source_type='plan_item' THEN RETURN NEW; END IF;
      -- Both typed pointers, when present, must independently agree.
    END IF;
    IF item.source_type IS DISTINCT FROM 'visit_procedure' OR item.source_id IS NULL
      THEN RAISE EXCEPTION 'lab invoice lacks exact typed source identity'; END IF;
    SELECT * INTO STRICT vp FROM visit_procedures WHERE id=item.source_id;
    IF item.service_id IS DISTINCT FROM vp.service_id OR item.quantity IS DISTINCT FROM vp.quantity
      THEN RAISE EXCEPTION 'lab invoice procedure geometry mismatch'; END IF;
  ELSE
    SELECT * INTO STRICT vp FROM visit_procedures WHERE id=NEW.visit_procedure_id;
  END IF;
  SELECT patient_id,signed_at INTO actual_patient,signed_time FROM visits WHERE id=vp.visit_id;
  IF signed_time IS NULL OR (actual_patient,vp.lab_work_intent_id,vp.lab_work_member_id,vp.plan_item_id,vp.service_id,vp.tooth_code)
      IS DISTINCT FROM (m.patient_id,m.intent_id,m.id,m.plan_item_id,m.service_id,m.tooth_code)
     OR (m.plan_item_id IS NULL AND vp.quantity IS DISTINCT FROM m.quantity)
    THEN RAISE EXCEPTION 'lab visit alias requires exact signed member geometry and authority'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_source_patient ON lab_prescription_source_memberships;
CREATE CONSTRAINT TRIGGER lab_source_patient AFTER INSERT ON lab_prescription_source_memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION aqlan_lab_source_patient();

-- Integration must additionally guard source deletion/correction/substitution,
-- source tuple and exact alias compatibility, group member-set revision, signed
-- source immutability and intent/order cancellation semantics inside established
-- patient -> source -> intent/member -> order lock ordering. These checks are
-- not replaced by the ownership constraints above. No cascade or legacy relink.

CREATE OR REPLACE FUNCTION aqlan_lab_order_intent_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.lab_work_intent_id IS DISTINCT FROM OLD.lab_work_intent_id THEN
    RAISE EXCEPTION 'lab order work identity cannot be assigned or changed retrospectively';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_order_intent_immutable ON lab_orders;
CREATE TRIGGER lab_order_intent_immutable BEFORE UPDATE ON lab_orders
  FOR EACH ROW EXECUTE FUNCTION aqlan_lab_order_intent_immutable();

CREATE OR REPLACE FUNCTION aqlan_lab_order_graph() RETURNS TRIGGER AS $$
DECLARE parent lab_work_intents%ROWTYPE; provider_kind TEXT;
BEGIN
  IF NEW.lab_work_intent_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO parent FROM lab_work_intents WHERE id=NEW.lab_work_intent_id;
  IF NOT FOUND OR parent.initial_order_id IS DISTINCT FROM NEW.id OR parent.patient_id<>NEW.patient_id
    THEN RAISE EXCEPTION 'lab order reciprocal identity is invalid'; END IF;
  IF NEW.party_id IS NOT NULL THEN
    SELECT kind INTO provider_kind FROM parties WHERE id=NEW.party_id;
    IF provider_kind IS DISTINCT FROM 'lab' THEN RAISE EXCEPTION 'lab order provider is not a laboratory'; END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS lab_order_graph ON lab_orders;
CREATE CONSTRAINT TRIGGER lab_order_graph AFTER INSERT OR UPDATE ON lab_orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION aqlan_lab_order_graph();

-- Durable source identity and terminal receipts cannot be erased by reset SQL.
-- Only READ COMMITTED plus a VOLATILE check can observe commits completed
-- while TRUNCATE waited for ACCESS EXCLUSIVE. Stable snapshots must fail closed.
CREATE OR REPLACE FUNCTION aqlan_lab_history_no_truncate() RETURNS TRIGGER AS $$
DECLARE has_rows BOOLEAN;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'lab history reset requires READ COMMITTED isolation';
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I)',TG_TABLE_SCHEMA,TG_TABLE_NAME) INTO has_rows;
  IF has_rows THEN RAISE EXCEPTION 'lab identity and terminal history cannot be truncated'; END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql VOLATILE;
DROP TRIGGER IF EXISTS lab_intents_no_truncate ON lab_work_intents;
CREATE TRIGGER lab_intents_no_truncate BEFORE TRUNCATE ON lab_work_intents
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_lab_history_no_truncate();
DROP TRIGGER IF EXISTS lab_members_no_truncate ON lab_work_members;
CREATE TRIGGER lab_members_no_truncate BEFORE TRUNCATE ON lab_work_members
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_lab_history_no_truncate();
DROP TRIGGER IF EXISTS lab_sources_no_truncate ON lab_prescription_source_memberships;
CREATE TRIGGER lab_sources_no_truncate BEFORE TRUNCATE ON lab_prescription_source_memberships
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_lab_history_no_truncate();
DROP TRIGGER IF EXISTS lab_commands_no_truncate ON lab_work_commands;
CREATE TRIGGER lab_commands_no_truncate BEFORE TRUNCATE ON lab_work_commands
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_lab_history_no_truncate();

-- Read-only capability checks require this exact marker, installed last and in
-- the SAME migration transaction as every table/constraint above.
CREATE TABLE IF NOT EXISTS lab_work_intent_schema (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  version INTEGER NOT NULL CHECK (version=1)
);
INSERT INTO lab_work_intent_schema(singleton,version) VALUES (TRUE,1) ON CONFLICT (singleton) DO NOTHING;
`;

export const LAB_DISPATCH_AND_UNITS_SQL = String.raw`-- 0157: Multi-crown prescriptions and revocable lab dispatch task grants.
-- Depends on: 0156_lab_work_intents.sql
-- Source: Aqlanf10/aqlan-center-classic migrations/0101_lab_dispatch_and_units.sql

-- Independent crowns can share a prescription, including upper and lower teeth.
-- Existing single-unit and bridge membership rules remain in force.
ALTER TABLE lab_work_intents DROP CONSTRAINT IF EXISTS lab_work_intents_group_kind_check;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'lab_work_intents_group_kind_check' AND conrelid = 'lab_work_intents'::regclass
  ) THEN
    ALTER TABLE lab_work_intents ADD CONSTRAINT lab_work_intents_group_kind_check CHECK (group_kind IN ('single','bridge','multi_crown'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION aqlan_multi_crown_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM lab_work_intents WHERE id=NEW.intent_id AND group_kind='multi_crown') THEN
    IF NEW.source_category <> 'crown' OR NEW.quantity <> 1 THEN
      RAISE EXCEPTION 'independent crown requires one crown per source tooth';
    END IF;
    IF NEW.retired_revision IS NULL AND EXISTS (SELECT 1 FROM lab_work_members WHERE intent_id=NEW.intent_id
        AND id<>NEW.id AND tooth_code=NEW.tooth_code AND retired_revision IS NULL) THEN
      RAISE EXCEPTION 'duplicate active crown for one source tooth';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS lab_multi_crown_member ON lab_work_members;
CREATE TRIGGER lab_multi_crown_member BEFORE INSERT OR UPDATE ON lab_work_members
FOR EACH ROW EXECUTE FUNCTION aqlan_multi_crown_member_guard();

-- A grant is local to one assignment and revocable by owner/admin. Never replay it
-- from a backup or accept an editable task link as permission.
-- Coordination note for Dot: in Mini without Classic durable session realm/generation/subject
-- columns, consider adding granted_by_user_id INTEGER NOT NULL REFERENCES users(id) and making
-- realm_id/generation_id/subject_id optional or bound to user session generation.
CREATE TABLE IF NOT EXISTS lab_dispatch_task_grants (
  task_id integer NOT NULL REFERENCES hr_tasks(id) ON DELETE CASCADE,
  order_id integer NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  realm_id uuid,
  generation_id uuid,
  subject_id uuid,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY(task_id,order_id,user_id)
);

CREATE OR REPLACE FUNCTION aqlan_revoke_reassigned_lab_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assignee_user_id IS DISTINCT FROM OLD.assignee_user_id OR NEW.assignee_staff_id IS DISTINCT FROM OLD.assignee_staff_id
    OR NEW.is_private OR NEW.status IN ('completed','cancelled') THEN
    DELETE FROM lab_dispatch_task_grants WHERE task_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS lab_dispatch_assignment_change ON hr_tasks;
CREATE TRIGGER lab_dispatch_assignment_change AFTER UPDATE ON hr_tasks
FOR EACH ROW EXECUTE FUNCTION aqlan_revoke_reassigned_lab_dispatch();
`;

export const LAB_OPERATIONS_CUSTODY_AND_AGREEMENTS_SQL = String.raw`-- 0158: Lab custody handoffs (8 steps + 9th doctor close), exceptions, daily drawer audits, and agreements.
-- Source: Aqlanf10/aqlan-center-classic migrations/0108_lab_operations_custody_and_agreements.sql

ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS requires_try_in BOOLEAN;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS piece_location TEXT CHECK (piece_location IS NULL OR piece_location IN ('clinic_prep','in_transit_to_lab','at_lab','in_transit_to_clinic','clinic_drawer','at_chair','delivered_to_patient','cancelled'));
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS storage_drawer TEXT;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS storage_slot TEXT;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS custody_nurse_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS coordinator_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS closing_doctor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS next_action_code TEXT;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS next_action_due_at TIMESTAMPTZ;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS next_action_owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS current_cycle_no INTEGER NOT NULL DEFAULT 1 CHECK (current_cycle_no >= 1);
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS try_in_ready_at TIMESTAMPTZ;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS final_ready_at TIMESTAMPTZ;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS doctor_closed_at TIMESTAMPTZ;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS doctor_closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS doctor_closing_notes TEXT;
ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS agreement_snapshot JSONB;

CREATE INDEX IF NOT EXISTS lab_orders_piece_location_idx ON lab_orders (piece_location, due_date);

ALTER TABLE appointments ADD COLUMN IF NOT EXISTS lab_order_id INTEGER REFERENCES lab_orders(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS lab_appointment_purpose TEXT CHECK (lab_appointment_purpose IS NULL OR lab_appointment_purpose IN ('try_in','final_delivery','adjustment_check'));
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'appointments_lab_link_paired' AND conrelid = 'appointments'::regclass
  ) THEN
    ALTER TABLE appointments ADD CONSTRAINT appointments_lab_link_paired CHECK ((lab_order_id IS NULL AND lab_appointment_purpose IS NULL) OR (lab_order_id IS NOT NULL AND lab_appointment_purpose IS NOT NULL));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS appointments_lab_order_active_uniq ON appointments (lab_order_id, lab_appointment_purpose) WHERE lab_order_id IS NOT NULL AND status IN ('booked','arrived','in_visit');
CREATE INDEX IF NOT EXISTS appointments_lab_order_idx ON appointments (lab_order_id) WHERE lab_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS lab_custody_handoffs (
  id BIGSERIAL PRIMARY KEY,
  lab_order_id INTEGER NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  cycle_no INTEGER NOT NULL DEFAULT 1 CHECK (cycle_no >= 1),
  stage_code TEXT NOT NULL CHECK (stage_code IN ('clinic_dispatch','lab_receive','try_in_dispatch','try_in_receive','adjustment_dispatch','adjustment_receive','final_dispatch','final_receive','doctor_close')),
  applicability TEXT NOT NULL DEFAULT 'recorded' CHECK (applicability IN ('recorded','not_applicable')),
  location_after TEXT NOT NULL CHECK (location_after IN ('clinic_prep','in_transit_to_lab','at_lab','in_transit_to_clinic','clinic_drawer','at_chair','delivered_to_patient','cancelled')),
  storage_drawer TEXT,
  storage_slot TEXT,
  handed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  handed_by_label TEXT,
  received_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  received_by_label TEXT,
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recorded_by_name TEXT NOT NULL,
  proof_kind TEXT NOT NULL CHECK (proof_kind IN ('clinic_user_ack','courier_paper_signed','lab_portal_ack','doctor_clinical_signoff','not_applicable_mark')),
  paper_receipt_ref TEXT,
  courier_name TEXT,
  notes TEXT,
  idempotency_key TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS lab_custody_handoffs_order_cycle_stage_uniq ON lab_custody_handoffs (lab_order_id, cycle_no, stage_code);
CREATE UNIQUE INDEX IF NOT EXISTS lab_custody_handoffs_idem_uniq ON lab_custody_handoffs (lab_order_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS lab_custody_handoffs_order_idx ON lab_custody_handoffs (lab_order_id, cycle_no, occurred_at);

CREATE OR REPLACE FUNCTION aqlan_lab_custody_handoffs_append_only() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'lab_custody_handoffs is append-only (immutable custody history)';
END
$$;

DROP TRIGGER IF EXISTS lab_custody_handoffs_append_only ON lab_custody_handoffs;
CREATE TRIGGER lab_custody_handoffs_append_only BEFORE UPDATE OR DELETE ON lab_custody_handoffs
FOR EACH ROW EXECUTE FUNCTION aqlan_lab_custody_handoffs_append_only();

CREATE TABLE IF NOT EXISTS lab_responsibility_handovers (
  id BIGSERIAL PRIMARY KEY,
  role_kind TEXT NOT NULL CHECK (role_kind IN ('custody_nurse','coordinator','closing_doctor')),
  lab_order_id INTEGER REFERENCES lab_orders(id) ON DELETE CASCADE,
  primary_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  substitute_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT CHECK (substitute_user_id <> primary_user_id),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_to TIMESTAMPTZ,
  reason TEXT NOT NULL,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ,
  closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS lab_responsibility_handovers_active_idx ON lab_responsibility_handovers (role_kind, primary_user_id) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS lab_contact_attempts (
  id BIGSERIAL PRIMARY KEY,
  lab_order_id INTEGER NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('patient','lab')),
  channel TEXT NOT NULL CHECK (channel IN ('phone_call','whatsapp_manual','in_person','sms_manual')),
  outcome TEXT NOT NULL CHECK (outcome IN ('answered_booked','answered_needs_followup','no_answer','busy_unreachable','patient_absent_reschedule','doctor_absent_reschedule','lab_confirmed_eta','lab_delayed')),
  next_attempt_at TIMESTAMPTZ,
  notes TEXT,
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recorded_by_name TEXT NOT NULL,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS lab_contact_attempts_idem_uniq ON lab_contact_attempts (lab_order_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS lab_contact_attempts_order_idx ON lab_contact_attempts (lab_order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS lab_daily_piece_audits (
  id BIGSERIAL PRIMARY KEY,
  audit_date DATE NOT NULL,
  conducted_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  conducted_by_name TEXT NOT NULL,
  expected_count INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  discrepancy_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lab_daily_piece_audit_items (
  id BIGSERIAL PRIMARY KEY,
  audit_id BIGINT NOT NULL REFERENCES lab_daily_piece_audits(id) ON DELETE CASCADE,
  lab_order_id INTEGER NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  expected_drawer TEXT,
  expected_slot TEXT,
  observed_status TEXT NOT NULL CHECK (observed_status IN ('present_matched','present_wrong_drawer','missing','unexpected_piece')),
  observed_drawer TEXT,
  observed_slot TEXT,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS lab_daily_piece_audit_items_audit_idx ON lab_daily_piece_audit_items (audit_id);

CREATE TABLE IF NOT EXISTS lab_exceptions (
  id BIGSERIAL PRIMARY KEY,
  lab_order_id INTEGER NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  exception_code TEXT NOT NULL CHECK (exception_code IN ('dispatched_unconfirmed_by_lab','overdue_at_lab','arrived_without_appointment','drawer_mismatch','piece_missing','patient_absent_needs_reschedule','doctor_absent_needs_reschedule','statement_variance','unassigned_owner')),
  severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  escalated_to_owner BOOLEAN NOT NULL DEFAULT FALSE,
  assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  resolved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS lab_exceptions_open_uniq ON lab_exceptions (lab_order_id, exception_code) WHERE status IN ('open','acknowledged');
CREATE INDEX IF NOT EXISTS lab_exceptions_status_idx ON lab_exceptions (status, escalated_to_owner, detected_at DESC);

CREATE TABLE IF NOT EXISTS lab_agreements (
  id SERIAL PRIMARY KEY,
  party_id INTEGER NOT NULL UNIQUE REFERENCES parties(id) ON DELETE CASCADE,
  work_turnaround_days INTEGER NOT NULL DEFAULT 7 CHECK (work_turnaround_days BETWEEN 1 AND 90),
  try_in_turnaround_days INTEGER NOT NULL DEFAULT 3 CHECK (try_in_turnaround_days BETWEEN 1 AND 60),
  adjustment_turnaround_days INTEGER NOT NULL DEFAULT 2 CHECK (adjustment_turnaround_days BETWEEN 1 AND 60),
  glaze_turnaround_days INTEGER NOT NULL DEFAULT 2 CHECK (glaze_turnaround_days BETWEEN 1 AND 60),
  remake_policy TEXT NOT NULL DEFAULT 'free_if_lab_fault' CHECK (remake_policy IN ('free_if_lab_fault','shared_50_50','full_charge_clinic_fault','warranty_window')),
  remake_warranty_days INTEGER NOT NULL DEFAULT 30 CHECK (remake_warranty_days BETWEEN 0 AND 365),
  statement_cadence TEXT NOT NULL DEFAULT 'monthly' CHECK (statement_cadence IN ('weekly','monthly')),
  statement_day SMALLINT NOT NULL DEFAULT 1 CHECK (statement_day BETWEEN 1 AND 31),
  currency TEXT NOT NULL DEFAULT 'YER' CHECK (currency IN ('YER','SAR','USD')),
  notes TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export const ORTHO_FOLLOWUP_COVERAGE_SQL = String.raw`-- 0079: explicit routine orthodontic followup coverage and immutable signed proof.
-- Additive local activation; no historical charge, signature or ownership rewrite.
CREATE TABLE IF NOT EXISTS ortho_followup_coverage_revisions (
  id BIGSERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL CHECK (patient_id > 0), -- recorded owner; merge invalidates proof, never rewrites history
  ortho_case_id INTEGER NOT NULL REFERENCES ortho_cases(id),
  clinical_case_id INTEGER NOT NULL REFERENCES clinical_cases(id),
  plan_id INTEGER NOT NULL REFERENCES treatment_plans(id),
  plan_item_id INTEGER NOT NULL REFERENCES plan_items(id),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  version INTEGER NOT NULL CHECK (version > 0),
  supersedes_revision_id BIGINT REFERENCES ortho_followup_coverage_revisions(id),
  scope TEXT NOT NULL CHECK (scope = 'routine_adjustments'),
  decision TEXT NOT NULL CHECK (decision IN ('included', 'excluded')),
  source_fingerprint TEXT NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  source_snapshot JSONB NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 600),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  created_by TEXT NOT NULL CHECK (length(btrim(created_by)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  command_id UUID NOT NULL UNIQUE,
  request_fingerprint TEXT NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (ortho_case_id, version),
  CHECK ((version = 1) = (supersedes_revision_id IS NULL))
);
CREATE INDEX IF NOT EXISTS ortho_followup_coverage_head ON ortho_followup_coverage_revisions(ortho_case_id, version DESC);
CREATE OR REPLACE FUNCTION guard_ortho_followup_coverage_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' AND current_setting('transaction_isolation') = 'read committed'
      AND NOT EXISTS (SELECT 1 FROM ortho_followup_coverage_revisions) THEN RETURN NULL; END IF;
  RAISE EXCEPTION 'Orthodontic followup coverage revisions are append-only' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_coverage_no_rewrite ON ortho_followup_coverage_revisions;
CREATE TRIGGER ortho_followup_coverage_no_rewrite BEFORE UPDATE OR DELETE ON ortho_followup_coverage_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_ortho_followup_coverage_append_only();
DROP TRIGGER IF EXISTS ortho_followup_coverage_no_truncate ON ortho_followup_coverage_revisions;
CREATE TRIGGER ortho_followup_coverage_no_truncate BEFORE TRUNCATE ON ortho_followup_coverage_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION guard_ortho_followup_coverage_append_only();
ALTER TABLE ortho_adjustments ADD COLUMN IF NOT EXISTS followup_coverage_revision_id BIGINT REFERENCES ortho_followup_coverage_revisions(id);
-- The signed parent carries exact immutable child identities. This is replay
-- evidence, not a restore bypass: an existing signed visit cannot acquire it.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS ortho_followup_coverage_proof JSONB;
CREATE OR REPLACE FUNCTION guard_ortho_followup_visit_manifest() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry JSONB; revision RECORD; seen BIGINT[] := '{}';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.ortho_followup_coverage_proof IS NOT NULL THEN
      RAISE EXCEPTION 'Signed coverage manifest cannot be deleted' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.signed_at IS NOT NULL AND
      (OLD.ortho_followup_coverage_proof IS NOT NULL OR NEW.ortho_followup_coverage_proof IS NOT NULL) AND
      (NEW.signed_at IS DISTINCT FROM OLD.signed_at OR NEW.signed_by IS DISTINCT FROM OLD.signed_by
       OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.ortho_followup_coverage_proof IS DISTINCT FROM OLD.ortho_followup_coverage_proof) THEN
    RAISE EXCEPTION 'Signed coverage manifest or signature cannot be rewritten' USING ERRCODE='23514';
  END IF;
  IF NEW.ortho_followup_coverage_proof IS NULL THEN RETURN NEW; END IF;
  IF NEW.signed_at IS NULL OR jsonb_typeof(NEW.ortho_followup_coverage_proof) <> 'array'
      OR jsonb_array_length(NEW.ortho_followup_coverage_proof) = 0 THEN
    RAISE EXCEPTION 'Coverage manifest requires a signed visit and a nonempty array' USING ERRCODE='23514';
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(NEW.ortho_followup_coverage_proof) LOOP
    IF jsonb_typeof(entry) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(entry)) <> 4
      OR jsonb_typeof(entry->'adjustmentId') IS DISTINCT FROM 'number'
      OR jsonb_typeof(entry->'caseId') IS DISTINCT FROM 'number'
      OR jsonb_typeof(entry->'patientId') IS DISTINCT FROM 'number'
      OR jsonb_typeof(entry->'revisionId') IS DISTINCT FROM 'string'
      OR COALESCE(entry->>'adjustmentId','') !~ '^[1-9][0-9]{0,9}$'
      OR COALESCE(entry->>'caseId','') !~ '^[1-9][0-9]{0,9}$'
      OR COALESCE(entry->>'patientId','') !~ '^[1-9][0-9]{0,9}$'
      OR COALESCE(entry->>'revisionId','') !~ '^[1-9][0-9]{0,18}$' THEN
      RAISE EXCEPTION 'Malformed coverage manifest identity' USING ERRCODE='23514';
    END IF;
    IF (entry->>'adjustmentId')::BIGINT = ANY(seen) THEN
      RAISE EXCEPTION 'Duplicate coverage manifest adjustment' USING ERRCODE='23514';
    END IF;
    seen := array_append(seen,(entry->>'adjustmentId')::BIGINT);
    SELECT * INTO revision FROM ortho_followup_coverage_revisions WHERE id=(entry->>'revisionId')::BIGINT;
    IF revision.id IS NULL OR revision.ortho_case_id <> (entry->>'caseId')::BIGINT
      OR revision.patient_id <> (entry->>'patientId')::BIGINT OR revision.decision <> 'included' THEN
      RAISE EXCEPTION 'Coverage manifest revision identity mismatch' USING ERRCODE='23514';
    END IF;
    -- An ordinary signature needs existing exact work. A signed INSERT is the
    -- historical parent; its children are checked at transaction end below.
    IF TG_OP='UPDATE' AND OLD.signed_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM ortho_adjustments a WHERE a.id=(entry->>'adjustmentId')::BIGINT
        AND a.visit_id=NEW.id AND a.case_id=revision.ortho_case_id
        AND a.followup_coverage_revision_id=revision.id AND a.billing_class='INCLUDED'
        AND revision.patient_id=NEW.patient_id) THEN
      RAISE EXCEPTION 'Signature coverage manifest lacks exact current work' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_visit_manifest ON visits;
CREATE TRIGGER ortho_followup_visit_manifest BEFORE INSERT OR UPDATE OR DELETE ON visits
  FOR EACH ROW EXECUTE FUNCTION guard_ortho_followup_visit_manifest();

CREATE OR REPLACE FUNCTION guard_ortho_followup_adjustment_proof() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proof RECORD; parent RECORD; tuple JSONB;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.followup_coverage_revision_id IS NOT NULL THEN
      RAISE EXCEPTION 'Signed coverage proof cannot be deleted' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND OLD.followup_coverage_revision_id IS NOT NULL AND
      (NEW.followup_coverage_revision_id IS DISTINCT FROM OLD.followup_coverage_revision_id
       OR NEW.id IS DISTINCT FROM OLD.id OR NEW.case_id IS DISTINCT FROM OLD.case_id
       OR NEW.visit_id IS DISTINCT FROM OLD.visit_id) THEN
    RAISE EXCEPTION 'Signed coverage proof cannot be rewritten' USING ERRCODE='23514';
  END IF;
  IF NEW.followup_coverage_revision_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO proof FROM ortho_followup_coverage_revisions WHERE id=NEW.followup_coverage_revision_id;
  -- Serialize with signature; refuse an inverted direct writer rather than
  -- waiting behind a signer that already owns this adjustment.
  SELECT * INTO parent FROM visits WHERE id=NEW.visit_id FOR SHARE NOWAIT;
  IF TG_OP='UPDATE' AND OLD.followup_coverage_revision_id IS NOT NULL
      AND parent.signed_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Signed coverage adjustment cannot be rewritten' USING ERRCODE='23514';
  END IF;
  IF proof.id IS NULL OR parent.id IS NULL OR proof.ortho_case_id IS DISTINCT FROM NEW.case_id
      OR proof.decision <> 'included' THEN
    RAISE EXCEPTION 'Coverage proof does not belong to this adjustment' USING ERRCODE='23514';
  END IF;
  tuple := jsonb_build_object('adjustmentId',NEW.id,'caseId',NEW.case_id,
    'revisionId',proof.id::TEXT,'patientId',proof.patient_id);
  IF parent.signed_at IS NOT NULL THEN
    IF NEW.billing_class IS DISTINCT FROM 'INCLUDED' OR parent.ortho_followup_coverage_proof IS NULL
        OR NOT parent.ortho_followup_coverage_proof @> jsonb_build_array(tuple) THEN
      RAISE EXCEPTION 'A prior signed adjustment cannot acquire a new coverage proof' USING ERRCODE='23514';
    END IF;
  ELSIF proof.patient_id IS DISTINCT FROM parent.patient_id THEN
    RAISE EXCEPTION 'Coverage proof current owner mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_adjustment_proof ON ortho_adjustments;
CREATE TRIGGER ortho_followup_adjustment_proof BEFORE INSERT OR UPDATE OR DELETE ON ortho_adjustments
  FOR EACH ROW EXECUTE FUNCTION guard_ortho_followup_adjustment_proof();

-- Validate complete signed parent/child agreement after restore has inserted
-- both sides. No session flag, actor name or trigger bypass grants an exception.
CREATE OR REPLACE FUNCTION check_ortho_followup_manifest_children() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target INTEGER; parent RECORD; actual JSONB;
BEGIN
  IF TG_TABLE_NAME='visits' THEN target := NEW.id; ELSE target := NEW.visit_id; END IF;
  SELECT * INTO parent FROM visits WHERE id=target;
  IF parent.id IS NULL OR parent.signed_at IS NULL THEN RETURN NULL; END IF;
  SELECT jsonb_agg(jsonb_build_object('adjustmentId',a.id,'caseId',a.case_id,
      'revisionId',r.id::TEXT,'patientId',r.patient_id) ORDER BY a.id) INTO actual
    FROM ortho_adjustments a JOIN ortho_followup_coverage_revisions r ON r.id=a.followup_coverage_revision_id
    WHERE a.visit_id=target AND a.billing_class='INCLUDED';
  IF (actual IS NULL) <> (parent.ortho_followup_coverage_proof IS NULL)
      OR (actual IS NOT NULL AND (NOT actual @> parent.ortho_followup_coverage_proof
        OR NOT parent.ortho_followup_coverage_proof @> actual))
      OR EXISTS (SELECT 1 FROM ortho_adjustments a WHERE a.visit_id=target
        AND a.followup_coverage_revision_id IS NOT NULL AND a.billing_class IS DISTINCT FROM 'INCLUDED') THEN
    RAISE EXCEPTION 'Signed coverage manifest children mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_manifest_children ON visits;
CREATE CONSTRAINT TRIGGER ortho_followup_manifest_children AFTER INSERT OR UPDATE ON visits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_ortho_followup_manifest_children();
DROP TRIGGER IF EXISTS ortho_followup_proof_parent ON ortho_adjustments;
CREATE CONSTRAINT TRIGGER ortho_followup_proof_parent AFTER INSERT OR UPDATE ON ortho_adjustments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_ortho_followup_manifest_children();

CREATE OR REPLACE FUNCTION guard_ortho_followup_coverage_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous RECORD;
BEGIN
  -- Lock the stream, but do not require today's source owner to equal recorded
  -- ownership. Historical snapshots survive supported patient merges unchanged.
  PERFORM id FROM ortho_cases WHERE id=NEW.ortho_case_id FOR UPDATE;
  IF NOT FOUND OR NEW.source_snapshot->>'format' IS DISTINCT FROM '1'
    OR NEW.source_snapshot#>>'{case,0}' IS DISTINCT FROM NEW.ortho_case_id::TEXT
    OR NEW.source_snapshot#>>'{case,1}' IS DISTINCT FROM NEW.patient_id::TEXT
    OR NEW.source_snapshot#>>'{clinical,0}' IS DISTINCT FROM NEW.clinical_case_id::TEXT
    OR NEW.source_snapshot#>>'{clinical,1}' IS DISTINCT FROM NEW.patient_id::TEXT
    OR NEW.source_snapshot#>>'{clinical,2}' IS DISTINCT FROM NEW.ortho_case_id::TEXT
    OR NEW.source_snapshot#>>'{plan,0}' IS DISTINCT FROM NEW.plan_id::TEXT
    OR NEW.source_snapshot#>>'{plan,1}' IS DISTINCT FROM NEW.patient_id::TEXT
    OR NEW.source_snapshot#>>'{item,0}' IS DISTINCT FROM NEW.plan_item_id::TEXT
    OR NEW.source_snapshot#>>'{item,1}' IS DISTINCT FROM NEW.plan_id::TEXT
    OR NEW.source_snapshot#>>'{item,2}' IS DISTINCT FROM NEW.clinical_case_id::TEXT
    OR NEW.source_snapshot#>>'{invoice,0}' IS DISTINCT FROM NEW.invoice_id::TEXT
    OR NEW.source_snapshot#>>'{invoice,1}' IS DISTINCT FROM NEW.patient_id::TEXT THEN
    RAISE EXCEPTION 'Coverage historical source snapshot identity mismatch' USING ERRCODE='23514';
  END IF;
  SELECT id,version INTO previous FROM ortho_followup_coverage_revisions WHERE ortho_case_id=NEW.ortho_case_id ORDER BY version DESC LIMIT 1;
  IF NEW.version <> COALESCE(previous.version,0)+1 OR NEW.supersedes_revision_id IS DISTINCT FROM previous.id THEN
    RAISE EXCEPTION 'Coverage revision chain changed; reload' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_coverage_chain ON ortho_followup_coverage_revisions;
CREATE TRIGGER ortho_followup_coverage_chain BEFORE INSERT ON ortho_followup_coverage_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_ortho_followup_coverage_chain();

CREATE OR REPLACE FUNCTION guard_ortho_followup_proof_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
      OR EXISTS (SELECT 1 FROM ortho_adjustments WHERE followup_coverage_revision_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM visits WHERE ortho_followup_coverage_proof IS NOT NULL) THEN
    RAISE EXCEPTION 'Signed coverage proof cannot be truncated' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_adjustment_no_truncate ON ortho_adjustments;
CREATE TRIGGER ortho_followup_adjustment_no_truncate BEFORE TRUNCATE ON ortho_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION guard_ortho_followup_proof_truncate();
DROP TRIGGER IF EXISTS ortho_followup_visit_no_truncate ON visits;
CREATE TRIGGER ortho_followup_visit_no_truncate BEFORE TRUNCATE ON visits
  FOR EACH STATEMENT EXECUTE FUNCTION guard_ortho_followup_proof_truncate();

-- Exact command terminal refusals survive source changes and patient merges.
CREATE TABLE IF NOT EXISTS ortho_followup_coverage_rejections (
  command_id UUID PRIMARY KEY,
  request_fingerprint TEXT NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  patient_id INTEGER NOT NULL CHECK (patient_id>0),
  ortho_case_id INTEGER NOT NULL REFERENCES ortho_cases(id),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  actor TEXT NOT NULL CHECK (length(btrim(actor))>0),
  command JSONB NOT NULL CHECK (jsonb_typeof(command)='object'),
  code TEXT NOT NULL CHECK (code IN ('source_changed','stale_coverage','case_closed')),
  message TEXT NOT NULL CHECK (length(btrim(message))>0),
  rejected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION guard_ortho_followup_command_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    IF current_setting('transaction_isolation')='read committed'
        AND NOT EXISTS(SELECT 1 FROM ortho_followup_coverage_rejections) THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'Coverage refusal history cannot be truncated' USING ERRCODE='23514';
  END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Coverage refusal history is append-only' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='ortho_followup_coverage_rejections' THEN
    IF NOT (NEW.command ?& ARRAY['schemaVersion','commandId','expectedRevisionId','source','expectedSourceFingerprint','scope','decision','reason'])
      OR jsonb_typeof(NEW.command->'schemaVersion') IS DISTINCT FROM 'number'
      OR NEW.command->>'commandId' IS DISTINCT FROM NEW.command_id::TEXT
      OR NEW.command->>'schemaVersion' IS DISTINCT FROM '1'
      OR NEW.command#>>'{source,patientId}' IS DISTINCT FROM NEW.patient_id::TEXT
      OR NEW.command#>>'{source,orthoCaseId}' IS DISTINCT FROM NEW.ortho_case_id::TEXT
      OR NEW.command->>'scope' IS DISTINCT FROM 'routine_adjustments'
      OR COALESCE(NEW.command->>'expectedSourceFingerprint','') !~ '^[0-9a-f]{64}$'
      OR COALESCE(NEW.command->>'decision','') NOT IN ('included','excluded')
      OR jsonb_typeof(NEW.command->'reason') IS DISTINCT FROM 'string'
      OR length(btrim(NEW.command->>'reason')) NOT BETWEEN 3 AND 600
      OR jsonb_typeof(NEW.command->'source') IS DISTINCT FROM 'object'
      OR (SELECT count(*) FROM jsonb_object_keys(NEW.command))<>8
      OR (SELECT count(*) FROM jsonb_object_keys(NEW.command->'source'))<>6
      OR NOT (NEW.command->'source' ?& ARRAY['patientId','orthoCaseId','clinicalCaseId','planId','planItemId','invoiceId'])
      OR EXISTS (SELECT 1 FROM jsonb_each(NEW.command->'source') e
        WHERE jsonb_typeof(e.value)<>'number' OR e.value::TEXT !~ '^[1-9][0-9]*$')
      OR NOT (NEW.command->'expectedRevisionId'='null'::jsonb
        OR (jsonb_typeof(NEW.command->'expectedRevisionId')='string'
          AND NEW.command->>'expectedRevisionId' ~ '^[1-9][0-9]{0,18}$')) THEN
      RAISE EXCEPTION 'Coverage refusal command identity mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ortho-followup-command:' || NEW.command_id::TEXT,0));
  IF (TG_TABLE_NAME='ortho_followup_coverage_revisions' AND EXISTS(
        SELECT 1 FROM ortho_followup_coverage_rejections WHERE command_id=NEW.command_id))
      OR (TG_TABLE_NAME='ortho_followup_coverage_rejections' AND EXISTS(
        SELECT 1 FROM ortho_followup_coverage_revisions WHERE command_id=NEW.command_id)) THEN
    RAISE EXCEPTION 'Coverage command already has a terminal outcome' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ortho_followup_coverage_00_command ON ortho_followup_coverage_revisions;
CREATE TRIGGER ortho_followup_coverage_00_command BEFORE INSERT ON ortho_followup_coverage_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_ortho_followup_command_terminal();
DROP TRIGGER IF EXISTS ortho_followup_rejection_immutable ON ortho_followup_coverage_rejections;
CREATE TRIGGER ortho_followup_rejection_immutable BEFORE INSERT OR UPDATE OR DELETE ON ortho_followup_coverage_rejections
  FOR EACH ROW EXECUTE FUNCTION guard_ortho_followup_command_terminal();
DROP TRIGGER IF EXISTS ortho_followup_rejection_no_truncate ON ortho_followup_coverage_rejections;
CREATE TRIGGER ortho_followup_rejection_no_truncate BEFORE TRUNCATE ON ortho_followup_coverage_rejections
  FOR EACH STATEMENT EXECUTE FUNCTION guard_ortho_followup_command_terminal();
`;

export const ORTHO_ADJUSTMENT_PHOTOS_SQL = String.raw`-- 0160: Ortho adjustment multi-photo albums linked to patient_documents and lock/reopen governance.
-- Source: Aqlanf10/aqlan-center-classic migrations/0096_ortho_adjustment_photos.sql

ALTER TABLE ortho_adjustments
  ADD COLUMN IF NOT EXISTS is_draft BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS client_request_key TEXT,
  ADD COLUMN IF NOT EXISTS performing_doctor TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ortho_adjustments_client_req_key
  ON ortho_adjustments (case_id, client_request_key)
  WHERE client_request_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS ortho_adjustment_photos (
  id SERIAL PRIMARY KEY,
  adjustment_id INTEGER NOT NULL REFERENCES ortho_adjustments(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES ortho_cases(id) ON DELETE CASCADE,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
  document_id INTEGER NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
  parent_photo_id INTEGER REFERENCES ortho_adjustment_photos(id) ON DELETE SET NULL,
  photo_stage TEXT NOT NULL DEFAULT 'progress',
  capture_phase TEXT NOT NULL DEFAULT 'after_procedure'
    CHECK (capture_phase IN ('before_procedure', 'during_procedure', 'after_procedure', 'general')),
  photo_view TEXT NOT NULL DEFAULT 'other',
  caption TEXT NOT NULL DEFAULT '',
  is_derived BOOLEAN NOT NULL DEFAULT FALSE,
  client_upload_key TEXT,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  performing_doctor TEXT,
  uploaded_by TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ortho_adj_photos_idempotent
  ON ortho_adjustment_photos (adjustment_id, client_upload_key)
  WHERE client_upload_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ortho_adj_photos_adj
  ON ortho_adjustment_photos (adjustment_id, taken_at DESC);

CREATE TABLE IF NOT EXISTS ortho_adjustment_locks (
  adjustment_id INTEGER PRIMARY KEY REFERENCES ortho_adjustments(id) ON DELETE CASCADE,
  locked BOOLEAN NOT NULL DEFAULT TRUE,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reopened_by TEXT,
  reopened_at TIMESTAMPTZ,
  reopen_reason TEXT
);
`;

export const HR_STAFF_LIFECYCLE_AND_SUSPENSION_SQL = String.raw`-- 0161: Independent security login suspensions and HR service terminations.

CREATE TABLE IF NOT EXISTS user_access_suspensions (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  suspended_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  suspended_by TEXT NOT NULL CHECK (length(btrim(suspended_by)) > 0),
  suspended_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  lifted_at TIMESTAMPTZ,
  lifted_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  lifted_by TEXT,
  lift_reason TEXT CHECK (lift_reason IS NULL OR length(btrim(lift_reason)) BETWEEN 3 AND 500),
  CHECK ((lifted_at IS NULL) = (lifted_by_user_id IS NULL)),
  CHECK (lifted_at IS NULL OR lifted_at >= suspended_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS user_access_suspensions_open_user_idx
  ON user_access_suspensions(user_id)
  WHERE lifted_at IS NULL;

CREATE TABLE IF NOT EXISTS hr_service_terminations (
  id BIGSERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES hr_staff(id) ON DELETE RESTRICT,
  effective_date DATE NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recorded_by TEXT NOT NULL CHECK (length(btrim(recorded_by)) > 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  reactivated_at TIMESTAMPTZ,
  reactivated_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  reactivated_by TEXT,
  reactivation_reason TEXT CHECK (reactivation_reason IS NULL OR length(btrim(reactivation_reason)) BETWEEN 3 AND 500),
  CHECK ((reactivated_at IS NULL) = (reactivated_by_user_id IS NULL)),
  CHECK (reactivated_at IS NULL OR reactivated_at >= recorded_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS hr_service_terminations_open_staff_idx
  ON hr_service_terminations(staff_id)
  WHERE reactivated_at IS NULL;

-- Proposed audit actions to register in Coordinator-owned lib/audit.ts:
--   "user.access.suspend"
--   "user.access.unsuspend"
--   "hr.staff.terminate"
--   "hr.staff.reactivate"
`;

export const PARITY_BATCH2_RUNTIME_MIGRATIONS = [
  { version: "0152", name: "invoice_archive", filename: "0152_invoice_archive.sql", sql: INVOICE_ARCHIVE_SQL, checksum: "3b21ba95cbf250c5ad4e98b43f26f8db2b743332eb0a63cf73a85716f64de369" },
  { version: "0153", name: "invoice_service_additions", filename: "0153_invoice_service_additions.sql", sql: INVOICE_SERVICE_ADDITIONS_SQL, checksum: "27b35fe9d6780e181e55429e8510d97e5d4109de14a60cf035fb9aa0e265b352" },
  { version: "0154", name: "insurance_billing", filename: "0154_insurance_billing.sql", sql: INSURANCE_BILLING_SQL, checksum: "c79563bbe026cd54284f368445d5dacb7bee8908af8bb8a180bf9df33c779bf9" },
  { version: "0155", name: "insurance_company_settings", filename: "0155_insurance_company_settings.sql", sql: INSURANCE_COMPANY_SETTINGS_SQL, checksum: "dccfc3a80ad19e4545f4795157067073c1075a91006cb5436d011a2cd2a1126d" },
  { version: "0156", name: "lab_work_intents", filename: "0156_lab_work_intents.sql", sql: LAB_WORK_INTENTS_SQL, checksum: "84c3f438a9099927129f10fd110e450059f28ba555ea6195da0039d022cf909d" },
  { version: "0157", name: "lab_dispatch_and_units", filename: "0157_lab_dispatch_and_units.sql", sql: LAB_DISPATCH_AND_UNITS_SQL, checksum: "b15da758cbaa5fd0a98f47a3b54c94f31ba8d653b50d3680e86c3518fd408980" },
  { version: "0158", name: "lab_operations_custody_and_agreements", filename: "0158_lab_operations_custody_and_agreements.sql", sql: LAB_OPERATIONS_CUSTODY_AND_AGREEMENTS_SQL, checksum: "39d6b2a8d61ac7701504322f86310800bb60d9b8566009de243191bc02076227" },
  { version: "0159", name: "ortho_followup_coverage", filename: "0159_ortho_followup_coverage.sql", sql: ORTHO_FOLLOWUP_COVERAGE_SQL, checksum: "a394b876938d272b2410c608f4169a9b156affeaa735c6928d0a8652f161622a" },
  { version: "0160", name: "ortho_adjustment_photos", filename: "0160_ortho_adjustment_photos.sql", sql: ORTHO_ADJUSTMENT_PHOTOS_SQL, checksum: "c2998ee23867f9dc174f602a92cb1ec9123e43eb320abd9fb07f6b1a78d56be9" },
  { version: "0161", name: "hr_staff_lifecycle_and_suspension", filename: "0161_hr_staff_lifecycle_and_suspension.sql", sql: HR_STAFF_LIFECYCLE_AND_SUSPENSION_SQL, checksum: "50c2e72a6056336db538015cc8d110bb81fad57ca0b48f0dd28bdc8e60a9e4d3" },
] as const;
