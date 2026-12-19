/** Provisional migration slot 0151 (pending Dot coordination before any push). */
export const INVOICE_ADVANCE_ALLOCATIONS_SQL = String.raw`-- Provisional migration slot 0151 (pending Dot coordination before any push).
-- Append-only non-cash links allocating advance payments (payments.invoice_id IS NULL
-- AND payments.opening_currency IS NULL) to invoices without mutating payments rows.
CREATE TABLE IF NOT EXISTS invoice_advance_allocations (
  id BIGSERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL CHECK (currency IN ('YER', 'SAR', 'USD')),
  allocated_minor BIGINT NOT NULL CHECK (allocated_minor > 0),
  created_by TEXT NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT invoice_advance_allocations_invoice_payment_uniq UNIQUE (invoice_id, payment_id)
);

CREATE INDEX IF NOT EXISTS idx_invoice_advance_allocations_patient
  ON invoice_advance_allocations (patient_id, id);

CREATE INDEX IF NOT EXISTS idx_invoice_advance_allocations_invoice
  ON invoice_advance_allocations (invoice_id, id);

CREATE INDEX IF NOT EXISTS idx_invoice_advance_allocations_payment
  ON invoice_advance_allocations (payment_id, id);

CREATE OR REPLACE FUNCTION aqlan_invoice_advance_allocation_guard()
RETURNS TRIGGER AS $$
DECLARE
  inv_patient_id INTEGER;
  inv_currency TEXT;
  inv_total_minor BIGINT;
  inv_discount_minor BIGINT;
  inv_status TEXT;
  inv_plan_id INTEGER;
  pay_patient_id INTEGER;
  pay_invoice_id INTEGER;
  pay_plan_id INTEGER;
  pay_opening_currency TEXT;
  pay_kind TEXT;
  pay_reversal_of_id INTEGER;
  pay_currency TEXT;
  pay_amount_minor BIGINT;
  pay_base_amount_minor BIGINT;
  plan_patient_id INTEGER;
  plan_currency TEXT;
  inv_linked_to_plan BOOLEAN;
  pay_gross BIGINT;
  pay_refunded BIGINT;
  pay_net BIGINT;
  already_allocated_payment BIGINT;
  direct_settled BIGINT;
  advance_settled BIGINT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'invoice_advance_allocations rows are append-only' USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM patients WHERE id = OLD.patient_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'invoice_advance_allocations rows are append-only' USING ERRCODE = '22023';
  END IF;

  IF NEW.allocated_minor <= 0 OR NEW.currency NOT IN ('YER', 'SAR', 'USD') THEN
    RAISE EXCEPTION 'invalid invoice_advance_allocations amount or currency' USING ERRCODE = '22023';
  END IF;

  SELECT patient_id, base_currency, total_minor, discount_minor, status, plan_id
    INTO inv_patient_id, inv_currency, inv_total_minor, inv_discount_minor, inv_status, inv_plan_id
    FROM invoices
   WHERE id = NEW.invoice_id;

  IF NOT FOUND
     OR inv_patient_id <> NEW.patient_id
     OR inv_status = 'cancelled'
     OR inv_currency <> NEW.currency THEN
    RAISE EXCEPTION 'invoice_advance_allocations invoice mismatch or cancelled' USING ERRCODE = '22023';
  END IF;

  SELECT patient_id, invoice_id, plan_id, opening_currency, kind, reversal_of_id, currency, amount_minor, base_amount_minor
    INTO pay_patient_id, pay_invoice_id, pay_plan_id, pay_opening_currency, pay_kind, pay_reversal_of_id, pay_currency, pay_amount_minor, pay_base_amount_minor
    FROM payments
   WHERE id = NEW.payment_id;

  IF NOT FOUND
     OR pay_patient_id <> NEW.patient_id
     OR pay_kind <> 'payment'
     OR pay_reversal_of_id IS NOT NULL
     OR pay_invoice_id IS NOT NULL
     OR pay_opening_currency IS NOT NULL THEN
    RAISE EXCEPTION 'invoice_advance_allocations payment is not an eligible advance' USING ERRCODE = '22023';
  END IF;

  IF pay_plan_id IS NULL THEN
    IF NEW.currency <> 'YER' THEN
      RAISE EXCEPTION 'unscoped advance payment can only allocate to YER invoice' USING ERRCODE = '22023';
    END IF;
    pay_gross := CASE WHEN pay_currency = 'YER' THEN pay_amount_minor ELSE pay_base_amount_minor END;
  ELSE
    SELECT patient_id, base_currency
      INTO plan_patient_id, plan_currency
      FROM treatment_plans
     WHERE id = pay_plan_id;

    IF NOT FOUND
       OR plan_patient_id <> NEW.patient_id
       OR plan_currency <> NEW.currency
       OR (pay_currency <> NEW.currency AND NEW.currency <> 'YER') THEN
      RAISE EXCEPTION 'plan-scoped advance payment currency or owner mismatch' USING ERRCODE = '22023';
    END IF;

    inv_linked_to_plan := (
      inv_plan_id = pay_plan_id
      OR EXISTS (
        SELECT 1
          FROM invoice_items ii
          JOIN plan_items pi ON pi.id = ii.plan_item_id
         WHERE ii.invoice_id = NEW.invoice_id
           AND pi.plan_id = pay_plan_id
      )
    );

    IF NOT inv_linked_to_plan THEN
      RAISE EXCEPTION 'plan-scoped advance payment requires invoice linked to same plan' USING ERRCODE = '22023';
    END IF;

    pay_gross := CASE WHEN pay_currency = NEW.currency THEN pay_amount_minor ELSE pay_base_amount_minor END;
  END IF;

  SELECT COALESCE(SUM(CASE WHEN r.currency = NEW.currency THEN r.amount_minor ELSE r.base_amount_minor END), 0)
    INTO pay_refunded
    FROM payments r
   WHERE r.reversal_of_id = NEW.payment_id
     AND r.patient_id = NEW.patient_id
     AND r.kind = 'refund';

  pay_net := GREATEST(0, pay_gross - pay_refunded);

  WITH RECURSIVE live_allocs(alloc_id, cur_inv_id, allocated_minor, depth) AS (
    SELECT a.id, a.invoice_id, a.allocated_minor, 0
      FROM invoice_advance_allocations a
     WHERE a.payment_id = NEW.payment_id
    UNION ALL
    SELECT la.alloc_id, ic.corrected_invoice_id, la.allocated_minor, la.depth + 1
      FROM live_allocs la
      JOIN invoice_corrections ic ON ic.original_invoice_id = la.cur_inv_id
     WHERE la.depth < 200
  )
  SELECT COALESCE(SUM(la.allocated_minor), 0)
    INTO already_allocated_payment
    FROM live_allocs la
    JOIN invoices terminal ON terminal.id = la.cur_inv_id
   WHERE terminal.status <> 'cancelled'
     AND NOT EXISTS (
       SELECT 1 FROM invoice_corrections next_edge
        WHERE next_edge.original_invoice_id = terminal.id
     );

  IF already_allocated_payment + NEW.allocated_minor > pay_net THEN
    RAISE EXCEPTION 'invoice_advance_allocations exceeds unallocated advance balance' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(SUM(
    (CASE WHEN p.kind = 'refund' THEN -1 ELSE 1 END) *
    (CASE WHEN p.currency = NEW.currency THEN p.amount_minor ELSE p.base_amount_minor END)
  ), 0)
    INTO direct_settled
    FROM payments p
   WHERE p.invoice_id = NEW.invoice_id
     AND p.patient_id = NEW.patient_id;

  SELECT COALESCE(SUM(a.allocated_minor), 0)
    INTO advance_settled
    FROM invoice_advance_allocations a
   WHERE a.invoice_id = NEW.invoice_id;

  IF direct_settled + advance_settled + NEW.allocated_minor > GREATEST(0, inv_total_minor - inv_discount_minor) THEN
    RAISE EXCEPTION 'invoice_advance_allocations exceeds invoice net amount' USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_invoice_advance_allocations_guard ON invoice_advance_allocations;
CREATE TRIGGER trg_invoice_advance_allocations_guard
  BEFORE INSERT OR UPDATE OR DELETE ON invoice_advance_allocations
  FOR EACH ROW
  EXECUTE FUNCTION aqlan_invoice_advance_allocation_guard();
`;
