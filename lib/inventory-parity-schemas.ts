/**
 * Byte-identical runtime mirror of migrations/0162..0166_*.sql (Inventory & Suppliers I0–I3).
 * Generated from the numbered SQL files so migrate() and ensureSchema() converge to the
 * exact same SHA-256 checksums and PostgreSQL 18 catalog.
 */

export const INVENTORY_PROCUREMENT_MIGRATION_SQL = String.raw`-- 0162_inventory_procurement.sql

CREATE TABLE IF NOT EXISTS inventory_locations (
  id TEXT PRIMARY KEY, branch_key TEXT NOT NULL,
  label TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('store','custody','transit')),
  doctor_party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK ((kind = 'custody') OR doctor_party_id IS NULL)
);
CREATE TABLE IF NOT EXISTS inventory_item_unit_versions (
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version > 0),
  entered_unit TEXT NOT NULL, base_unit TEXT NOT NULL,
  factor NUMERIC(18,9) NOT NULL CHECK (factor > 0),
  entered_precision INTEGER NOT NULL CHECK (entered_precision BETWEEN 0 AND 3),
  base_precision INTEGER NOT NULL CHECK (base_precision BETWEEN 0 AND 3),
  PRIMARY KEY(item_id,version),
  CHECK (entered_unit <> base_unit OR factor = 1)
);
CREATE TABLE IF NOT EXISTS inventory_approval_policies (
  id UUID PRIMARY KEY, branch_key TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
  currency TEXT NOT NULL CHECK(currency='YER'),
  limit_minor BIGINT NOT NULL CHECK(limit_minor BETWEEN 0 AND 9007199254740991),
  allow_self_approval BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(branch_key,version)
);
CREATE TABLE IF NOT EXISTS purchase_requests (
  id UUID PRIMARY KEY, branch_key TEXT NOT NULL,
  current_version INTEGER NOT NULL CHECK(current_version > 0),
  status TEXT NOT NULL CHECK(status IN ('draft','submitted','approved','partially_approved','rejected')),
  requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS purchase_request_revisions (
  request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK(version > 0),
  document JSONB NOT NULL CHECK(jsonb_typeof(document) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(request_id,version)
);
CREATE TABLE IF NOT EXISTS purchase_request_lines (
  request_id UUID NOT NULL, request_version INTEGER NOT NULL, id TEXT NOT NULL,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  entered_qty NUMERIC(12,3) NOT NULL CHECK(entered_qty > 0),
  base_qty NUMERIC(12,3) NOT NULL CHECK(base_qty > 0),
  conversion JSONB NOT NULL CHECK(jsonb_typeof(conversion)='object'),
  PRIMARY KEY(request_id,request_version,id),
  FOREIGN KEY(request_id,request_version) REFERENCES purchase_request_revisions(request_id,version) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS purchase_approval_events (
  id UUID PRIMARY KEY, request_id UUID NOT NULL, request_version INTEGER NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision JSONB NOT NULL CHECK(jsonb_typeof(decision)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(request_id,request_version),
  FOREIGN KEY(request_id,request_version) REFERENCES purchase_request_revisions(request_id,version) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY, branch_key TEXT NOT NULL,
  supplier_party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS purchase_order_lines (
  order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  id TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  ordered_base_qty NUMERIC(12,3) NOT NULL CHECK(ordered_base_qty > 0),
  PRIMARY KEY(order_id,id)
);
CREATE TABLE IF NOT EXISTS purchase_order_source_allocations (
  id TEXT PRIMARY KEY, order_id UUID NOT NULL, order_line_id TEXT NOT NULL,
  request_id UUID NOT NULL, request_version INTEGER NOT NULL, request_line_id TEXT NOT NULL,
  base_qty NUMERIC(12,3) NOT NULL CHECK(base_qty > 0),
  amount_minor BIGINT NOT NULL CHECK(amount_minor >= 0), currency TEXT NOT NULL CHECK(currency IN ('YER','SAR','USD')),
  base_amount_minor BIGINT NOT NULL CHECK(base_amount_minor >= 0),
  FOREIGN KEY(order_id,order_line_id) REFERENCES purchase_order_lines(order_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(request_id,request_version,request_line_id) REFERENCES purchase_request_lines(request_id,request_version,id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS goods_receipts (
  id UUID PRIMARY KEY, order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS goods_receipt_lines (
  id TEXT PRIMARY KEY, receipt_id UUID NOT NULL REFERENCES goods_receipts(id) ON DELETE RESTRICT,
  order_id UUID NOT NULL, order_line_id TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK(disposition IN ('accepted','quarantined','rejected')),
  base_qty NUMERIC(12,3) NOT NULL CHECK(base_qty > 0),
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  FOREIGN KEY(order_id,order_line_id) REFERENCES purchase_order_lines(order_id,id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS stock_lots (
  id UUID PRIMARY KEY, receipt_line_id TEXT UNIQUE REFERENCES goods_receipt_lines(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  movement_id INTEGER NOT NULL UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  lot_code TEXT, expiry_date DATE,
  status TEXT NOT NULL CHECK(status IN ('accepted','quarantined','recalled')),
  cost_status TEXT NOT NULL CHECK(cost_status IN ('known','estimated','missing')),
  cost_snapshot JSONB NOT NULL CHECK(jsonb_typeof(cost_snapshot)='object'),
  CHECK (receipt_line_id IS NOT NULL OR cost_snapshot->>'source' = 'legacy_reconciliation')
);
CREATE TABLE IF NOT EXISTS quarantine_dispositions (
  id UUID PRIMARY KEY,
  receipt_line_id TEXT NOT NULL REFERENCES goods_receipt_lines(id) ON DELETE RESTRICT,
  order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  order_line_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('release','reject_return','dispose')),
  base_qty NUMERIC(12,3) NOT NULL CHECK(base_qty > 0),
  movement_id INTEGER UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY(order_id,order_line_id) REFERENCES purchase_order_lines(order_id,id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS inventory_movement_allocations (
  id UUID PRIMARY KEY, movement_id INTEGER NOT NULL REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  qty NUMERIC(12,3) NOT NULL CHECK(qty > 0),
  UNIQUE(movement_id,lot_id,location_id)
);
CREATE TABLE IF NOT EXISTS supplier_invoices (
  id UUID PRIMARY KEY, order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  supplier_party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  duplicate_key TEXT UNIQUE,
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  match_plan JSONB NOT NULL CHECK(jsonb_typeof(match_plan)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS supplier_invoice_payable_links (
  invoice_id UUID PRIMARY KEY REFERENCES supplier_invoices(id) ON DELETE RESTRICT,
  payable_id INTEGER NOT NULL UNIQUE REFERENCES payables(id) ON DELETE RESTRICT,
  approved_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS supplier_invoice_receipt_allocations (
  id TEXT PRIMARY KEY, invoice_id UUID NOT NULL REFERENCES supplier_invoices(id) ON DELETE RESTRICT,
  invoice_line_id TEXT NOT NULL,
  receipt_line_id TEXT NOT NULL REFERENCES goods_receipt_lines(id) ON DELETE RESTRICT,
  base_qty NUMERIC(12,3) NOT NULL CHECK(base_qty > 0)
);
CREATE TABLE IF NOT EXISTS inventory_operations (
  scope TEXT NOT NULL, actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  operation_key TEXT NOT NULL, payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64),
  result JSONB NOT NULL CHECK(jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(scope,actor_id,operation_key)
);
CREATE INDEX IF NOT EXISTS purchase_requests_actor_idx ON purchase_requests(requested_by,created_at DESC,id);
CREATE INDEX IF NOT EXISTS goods_receipt_lines_order_idx ON goods_receipt_lines(order_id,order_line_id);
CREATE INDEX IF NOT EXISTS quarantine_dispositions_receipt_idx ON quarantine_dispositions(receipt_line_id,action);
CREATE INDEX IF NOT EXISTS stock_lots_location_idx ON stock_lots(item_id,location_id,status,expiry_date);
CREATE OR REPLACE FUNCTION inventory_procurement_append_only() RETURNS TRIGGER AS $inv_append$
BEGIN RAISE EXCEPTION 'Posted procurement evidence is append-only'; END;
$inv_append$ LANGUAGE plpgsql;
DO $inv_guards$
DECLARE rel TEXT;
BEGIN
 FOREACH rel IN ARRAY ARRAY['inventory_approval_policies','inventory_item_unit_versions','purchase_request_revisions','purchase_request_lines',
 'purchase_approval_events','purchase_orders','purchase_order_lines','purchase_order_source_allocations',
 'goods_receipts','goods_receipt_lines','stock_lots','quarantine_dispositions','inventory_movement_allocations',
 'supplier_invoices','supplier_invoice_payable_links','supplier_invoice_receipt_allocations','inventory_operations'] LOOP
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname=rel || '_immutable' AND tgrelid=to_regclass(rel)) THEN
   EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only()',rel || '_immutable',rel);
  END IF;
 END LOOP;
END;
$inv_guards$;
`;

export const INVENTORY_CUSTODY_MIGRATION_SQL = String.raw`-- 0163_inventory_custody.sql

CREATE TABLE IF NOT EXISTS inventory_transfers (
  id UUID PRIMARY KEY, from_location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  to_location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  transit_location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK(from_location_id <> to_location_id AND from_location_id <> transit_location_id AND to_location_id <> transit_location_id)
);
CREATE TABLE IF NOT EXISTS inventory_transfer_lines (
  id UUID PRIMARY KEY, transfer_id UUID NOT NULL REFERENCES inventory_transfers(id) ON DELETE RESTRICT,
  lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  qty NUMERIC(12,3) NOT NULL CHECK(qty>0),
  cost_snapshot JSONB NOT NULL CHECK(jsonb_typeof(cost_snapshot)='object'),
  UNIQUE(transfer_id,lot_id)
);
CREATE TABLE IF NOT EXISTS inventory_transfer_acknowledgements (
  id UUID PRIMARY KEY, transfer_id UUID NOT NULL REFERENCES inventory_transfers(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS inventory_transfer_ack_lines (
  acknowledgement_id UUID NOT NULL REFERENCES inventory_transfer_acknowledgements(id) ON DELETE RESTRICT,
  transfer_line_id UUID NOT NULL REFERENCES inventory_transfer_lines(id) ON DELETE RESTRICT,
  accepted_qty NUMERIC(12,3) NOT NULL CHECK(accepted_qty>=0),
  returned_qty NUMERIC(12,3) NOT NULL CHECK(returned_qty>=0),
  CHECK(accepted_qty+returned_qty>0),
  PRIMARY KEY(acknowledgement_id,transfer_line_id)
);
CREATE INDEX IF NOT EXISTS inventory_transfers_destination_idx ON inventory_transfers(to_location_id,created_at DESC,id);
CREATE TABLE IF NOT EXISTS custody_waste_approvals (
  id UUID PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  doctor_party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  max_qty NUMERIC(12,3) NOT NULL CHECK(max_qty>0),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  approved_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS custody_usage_events (
  id UUID PRIMARY KEY,
  usage_key TEXT NOT NULL UNIQUE CHECK(length(trim(usage_key)) BETWEEN 1 AND 240),
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  store_location_id TEXT REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  movement_id INTEGER REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('consumed','approved_waste','returned_to_store')),
  qty NUMERIC(12,3) NOT NULL CHECK(qty>0),
  quantity_state TEXT NOT NULL CHECK(quantity_state IN ('confirmed','estimated')),
  patient_id TEXT,
  visit_id TEXT,
  case_id TEXT,
  procedure_id TEXT,
  waste_approval_id TEXT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  cost_snapshot JSONB NOT NULL CHECK(jsonb_typeof(cost_snapshot)='object'),
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK((kind='returned_to_store' AND store_location_id IS NOT NULL AND store_location_id <> location_id AND movement_id IS NULL)
     OR (kind IN ('consumed','approved_waste') AND store_location_id IS NULL AND movement_id IS NOT NULL)),
  CHECK(kind <> 'approved_waste' OR (waste_approval_id IS NOT NULL AND length(trim(waste_approval_id)) > 0))
);
CREATE TABLE IF NOT EXISTS custody_stocktakes (
  id UUID PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  expected_qty NUMERIC(12,3) NOT NULL CHECK(expected_qty>=0),
  counted_qty NUMERIC(12,3) NOT NULL CHECK(counted_qty>=0),
  difference_qty NUMERIC(12,3) NOT NULL,
  review_required BOOLEAN NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS custody_package_closures (
  id UUID PRIMARY KEY,
  package_id TEXT NOT NULL UNIQUE CHECK(length(trim(package_id)) BETWEEN 1 AND 240),
  evidence_event_id TEXT NOT NULL UNIQUE CHECK(length(trim(evidence_event_id)) BETWEEN 1 AND 240),
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  hazard TEXT NOT NULL CHECK(hazard IN ('none','sharp','contaminated')),
  policy TEXT NOT NULL CHECK(policy IN ('safe_empty_return','safe_disposal_record','bulk_count','reusable_custody')),
  evidence_action TEXT NOT NULL CHECK(evidence_action IN ('receive_safe_empty_package','document_safe_disposal','measure_and_count','separate_reusable_return')),
  original_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(original_qty>=0),
  consumed_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(consumed_qty>=0),
  returned_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(returned_qty>=0),
  waste_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(waste_qty>=0),
  remaining_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(remaining_qty>=0),
  unexplained_atoms BIGINT NOT NULL,
  review_required BOOLEAN NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS custody_annual_settlements (
  id UUID PRIMARY KEY,
  doctor_party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  period_id TEXT NOT NULL CHECK(length(trim(period_id)) BETWEEN 1 AND 120),
  currency TEXT NOT NULL CHECK(currency IN ('YER','SAR','USD')),
  applied_deductions_minor BIGINT NOT NULL CHECK(applied_deductions_minor>=0),
  attributable_consumption_minor BIGINT,
  supplemental_minor BIGINT,
  direction TEXT NOT NULL CHECK(direction IN ('due_to_doctor','proposed_from_doctor','balanced','undetermined')),
  status TEXT NOT NULL CHECK(status IN ('ready_for_authorized_review','provisional')),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS custody_settlement_objections (
  id UUID PRIMARY KEY,
  settlement_id UUID NOT NULL REFERENCES custody_annual_settlements(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DO $custody_guards$
DECLARE rel TEXT;
BEGIN
 FOREACH rel IN ARRAY ARRAY[
   'inventory_transfers','inventory_transfer_lines','inventory_transfer_acknowledgements','inventory_transfer_ack_lines',
   'custody_waste_approvals','custody_usage_events','custody_stocktakes','custody_package_closures','custody_annual_settlements','custody_settlement_objections'
 ] LOOP
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname=rel || '_immutable' AND tgrelid=to_regclass(rel)) THEN
   EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only()',rel || '_immutable',rel);
  END IF;
 END LOOP;
END;
$custody_guards$;
`;

export const INVENTORY_SUPPLIER_FINANCE_MIGRATION_SQL = String.raw`-- 0164_inventory_supplier_finance.sql
CREATE TABLE IF NOT EXISTS supplier_invoice_finance_roots (
 invoice_id UUID PRIMARY KEY REFERENCES supplier_invoices(id) ON DELETE RESTRICT,
 realm_id TEXT NOT NULL CHECK(length(realm_id) BETWEEN 1 AND 240),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS supplier_invoice_revisions (
 invoice_id UUID NOT NULL REFERENCES supplier_invoice_finance_roots(invoice_id) ON DELETE RESTRICT,
 version INTEGER NOT NULL CHECK(version>0),
 document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
 match_plan JSONB NOT NULL CHECK(jsonb_typeof(match_plan)='object'),
 reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
 created_by INTEGER NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(invoice_id,version)
);
CREATE TABLE IF NOT EXISTS supplier_invoice_postings (
 invoice_id UUID PRIMARY KEY REFERENCES supplier_invoice_payable_links(invoice_id) ON DELETE RESTRICT,
 version INTEGER NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64),
 realm_id TEXT NOT NULL, subject_id TEXT NOT NULL,
 FOREIGN KEY(invoice_id,version) REFERENCES supplier_invoice_revisions(invoice_id,version)
);
CREATE TABLE IF NOT EXISTS supplier_invoice_cancellations (
 invoice_id UUID PRIMARY KEY REFERENCES supplier_invoice_postings(invoice_id),
 payable_id INTEGER NOT NULL UNIQUE REFERENCES payables(id),
 adjustment_id INTEGER NOT NULL UNIQUE REFERENCES payable_adjustments(id),
 currency TEXT NOT NULL CHECK(currency IN ('YER','SAR','USD')),
 amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
 exchange_rate NUMERIC(18,6) NOT NULL CHECK(exchange_rate>0),
 base_amount_minor BIGINT NOT NULL CHECK(base_amount_minor>=0),
 reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
 created_by INTEGER NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE OR REPLACE VIEW inventory_effective_supplier_invoices AS
 SELECT i.id,i.order_id,COALESCE(r.document,i.document) AS document,
 COALESCE(r.match_plan,i.match_plan) AS match_plan,i.created_at
 FROM supplier_invoices i LEFT JOIN LATERAL
 (SELECT document,match_plan FROM supplier_invoice_revisions WHERE invoice_id=i.id ORDER BY version DESC LIMIT 1) r ON TRUE;
CREATE OR REPLACE VIEW inventory_effective_invoice_allocations AS
 SELECT i.id AS invoice_id,i.order_id,a.id,a.invoice_line_id,a.receipt_line_id,a.base_qty
 FROM supplier_invoices i JOIN supplier_invoice_receipt_allocations a ON a.invoice_id=i.id
 WHERE NOT EXISTS(SELECT 1 FROM supplier_invoice_revisions r WHERE r.invoice_id=i.id)
 UNION ALL
 SELECT i.id,i.order_id,a->>'id',l->>'id',a->>'receiptLineId',(a->>'baseQuantity')::numeric
 FROM inventory_effective_supplier_invoices i
 CROSS JOIN LATERAL jsonb_array_elements(i.document->'lines') l
 CROSS JOIN LATERAL jsonb_array_elements(l->'receiptAllocations') a
 WHERE i.match_plan->>'status'='matched'
 AND EXISTS(SELECT 1 FROM supplier_invoice_revisions r WHERE r.invoice_id=i.id);
DO $guards$ DECLARE rel TEXT; BEGIN
 FOREACH rel IN ARRAY ARRAY['supplier_invoice_finance_roots','supplier_invoice_revisions','supplier_invoice_postings','supplier_invoice_cancellations'] LOOP
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname=rel||'_immutable' AND tgrelid=to_regclass(rel)) THEN
 EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only()',rel||'_immutable',rel);
 END IF; END LOOP;
END $guards$;
CREATE OR REPLACE FUNCTION inventory_linked_payable_immutable() RETURNS TRIGGER AS $guard$
BEGIN
 IF EXISTS(SELECT 1 FROM supplier_invoice_payable_links WHERE payable_id=OLD.id) THEN
 RAISE EXCEPTION 'Inventory-linked payable is immutable; use source-linked cancellation'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $guard$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS inventory_linked_payable_immutable ON payables;
CREATE TRIGGER inventory_linked_payable_immutable BEFORE UPDATE OR DELETE ON payables
 FOR EACH ROW EXECUTE FUNCTION inventory_linked_payable_immutable();
CREATE OR REPLACE FUNCTION inventory_invoice_posting_source_guard() RETURNS TRIGGER AS $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM supplier_invoice_postings s
 JOIN supplier_invoice_finance_roots root ON root.invoice_id=s.invoice_id AND root.realm_id=s.realm_id
 JOIN supplier_invoice_revisions r ON r.invoice_id=s.invoice_id AND r.version=s.version
 JOIN supplier_invoices i ON i.id=s.invoice_id
 JOIN supplier_invoice_payable_links l ON l.invoice_id=s.invoice_id
 JOIN payables p ON p.id=l.payable_id
 WHERE s.invoice_id=NEW.invoice_id AND r.match_plan->>'status'='matched'
 AND p.party_id=i.supplier_party_id AND p.source_type='operational' AND p.lab_order_id IS NULL
 AND p.currency=r.document->>'currency' AND p.base_currency='YER'
 AND p.amount_minor=(r.match_plan->'total'->>'amountMinor')::bigint AND p.amount_minor>0
 AND p.amount_minor=(r.document->'valuation'->>'amountMinor')::bigint
 AND p.exchange_rate=(r.document->'valuation'->>'rateToBase')::numeric
 AND p.base_amount_minor=(r.document->'valuation'->>'baseAmountMinor')::bigint
 AND NOT EXISTS(SELECT 1 FROM supplier_invoice_revisions later WHERE later.invoice_id=r.invoice_id AND later.version>r.version)) THEN
 RAISE EXCEPTION 'Inventory payable requires exact immutable approved invoice source'; END IF;
 RETURN NEW;
END $guard$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS inventory_invoice_posting_source_guard ON supplier_invoice_postings;
CREATE CONSTRAINT TRIGGER inventory_invoice_posting_source_guard AFTER INSERT ON supplier_invoice_postings
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_invoice_posting_source_guard();
DROP TRIGGER IF EXISTS inventory_invoice_link_source_guard ON supplier_invoice_payable_links;
CREATE CONSTRAINT TRIGGER inventory_invoice_link_source_guard AFTER INSERT ON supplier_invoice_payable_links
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_invoice_posting_source_guard();
CREATE OR REPLACE FUNCTION inventory_invoice_revision_guard() RETURNS TRIGGER AS $guard$
DECLARE original JSONB; latest INTEGER; BEGIN
 SELECT document INTO original FROM supplier_invoices WHERE id=NEW.invoice_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM supplier_invoice_payable_links WHERE invoice_id=NEW.invoice_id) THEN
 RAISE EXCEPTION 'Posted invoice cannot acquire another revision'; END IF;
 SELECT COALESCE(MAX(version),0) INTO latest FROM supplier_invoice_revisions WHERE invoice_id=NEW.invoice_id;
 IF NEW.version<>latest+1 OR (NEW.document->>'version')::integer<>NEW.version
 OR NEW.document->>'id' IS DISTINCT FROM original->>'id'
 OR NEW.document->>'orderId' IS DISTINCT FROM original->>'orderId'
 OR NEW.document->>'supplierPartyId' IS DISTINCT FROM original->>'supplierPartyId'
 OR NEW.document->>'currency' IS DISTINCT FROM original->>'currency'
 OR NEW.document->>'branchId' IS DISTINCT FROM original->>'branchId' THEN
 RAISE EXCEPTION 'Invoice revision requires immutable identity and sequential version'; END IF;
 RETURN NEW;
END $guard$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS inventory_invoice_revision_guard ON supplier_invoice_revisions;
CREATE TRIGGER inventory_invoice_revision_guard BEFORE INSERT ON supplier_invoice_revisions
 FOR EACH ROW EXECUTE FUNCTION inventory_invoice_revision_guard();
CREATE OR REPLACE FUNCTION inventory_invoice_adjustment_source_guard() RETURNS TRIGGER AS $guard$
DECLARE adjustment INTEGER; BEGIN
 IF TG_TABLE_NAME='payable_adjustments' THEN
 IF NOT EXISTS(SELECT 1 FROM supplier_invoice_payable_links WHERE payable_id=NEW.payable_id) THEN RETURN NEW; END IF;
 adjustment:=NEW.id;
 ELSE adjustment:=NEW.adjustment_id; END IF;
 IF NOT EXISTS(SELECT 1 FROM supplier_invoice_cancellations c
 JOIN supplier_invoice_payable_links l ON l.invoice_id=c.invoice_id AND l.payable_id=c.payable_id
 JOIN supplier_invoice_postings s ON s.invoice_id=c.invoice_id
 JOIN payables p ON p.id=c.payable_id
 JOIN payable_adjustments a ON a.id=c.adjustment_id AND a.payable_id=p.id
 WHERE a.id=adjustment AND p.source_type='operational' AND p.lab_order_id IS NULL
 AND a.delta_minor=-p.amount_minor AND c.amount_minor=p.amount_minor
 AND c.currency=p.currency AND c.exchange_rate=p.exchange_rate AND c.base_amount_minor=p.base_amount_minor
 AND a.reason=c.reason
 AND NOT EXISTS(SELECT 1 FROM payable_adjustments extra WHERE extra.payable_id=p.id AND extra.id<>a.id)) THEN
 RAISE EXCEPTION 'Inventory adjustment requires exact immutable invoice cancellation source'; END IF;
 RETURN NEW;
END $guard$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS inventory_invoice_adjustment_source_guard ON payable_adjustments;
CREATE CONSTRAINT TRIGGER inventory_invoice_adjustment_source_guard AFTER INSERT ON payable_adjustments
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_invoice_adjustment_source_guard();
DROP TRIGGER IF EXISTS inventory_invoice_cancellation_source_guard ON supplier_invoice_cancellations;
CREATE CONSTRAINT TRIGGER inventory_invoice_cancellation_source_guard AFTER INSERT ON supplier_invoice_cancellations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_invoice_adjustment_source_guard();


CREATE TABLE IF NOT EXISTS supplier_invoice_number_claims (
 duplicate_key TEXT PRIMARY KEY CHECK(length(duplicate_key) BETWEEN 1 AND 2048),
 invoice_id UUID NOT NULL UNIQUE REFERENCES supplier_invoices(id) ON DELETE RESTRICT,
 first_version INTEGER NOT NULL CHECK(first_version>0),
 document JSONB NOT NULL CHECK(jsonb_typeof(document)='object'),
 created_by INTEGER NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DROP TRIGGER IF EXISTS supplier_invoice_number_claims_immutable ON supplier_invoice_number_claims;
CREATE TRIGGER supplier_invoice_number_claims_immutable BEFORE UPDATE OR DELETE ON supplier_invoice_number_claims FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();

-- One canonical read-only reconstruction projection; original wins adoption-v1 ties.
CREATE OR REPLACE VIEW inventory_supplier_number_sources AS
WITH evidence AS (
 SELECT duplicate_key,id AS invoice_id,(document->>'version')::integer AS version,document,created_by,created_at,0 AS priority FROM supplier_invoices WHERE duplicate_key IS NOT NULL
 UNION ALL
 SELECT match_plan->>'duplicateKey',invoice_id,version,document,created_by,created_at,1 AS priority FROM supplier_invoice_revisions WHERE match_plan->>'duplicateKey' IS NOT NULL
)
SELECT DISTINCT ON(invoice_id,duplicate_key) duplicate_key,invoice_id,version AS first_version,document,created_by,created_at
FROM evidence ORDER BY invoice_id,duplicate_key,version,priority;

-- Conflicting or drifting history aborts installation, rather than being discarded.
INSERT INTO supplier_invoice_number_claims(duplicate_key,invoice_id,first_version,document,created_by,created_at)
SELECT * FROM inventory_supplier_number_sources ON CONFLICT(duplicate_key) DO NOTHING;
DO $backfill$ BEGIN
 IF EXISTS((SELECT * FROM inventory_supplier_number_sources EXCEPT SELECT * FROM supplier_invoice_number_claims)
 UNION ALL (SELECT * FROM supplier_invoice_number_claims EXCEPT SELECT * FROM inventory_supplier_number_sources)) THEN
 RAISE EXCEPTION 'Conflicting historical supplier invoice number claims' USING ERRCODE='23505'; END IF;
END $backfill$;

CREATE OR REPLACE FUNCTION inventory_supplier_number_revision_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $fn$
DECLARE prior_document JSONB; prior_match JSONB; BEGIN
 PERFORM 1 FROM supplier_invoices WHERE id=NEW.invoice_id FOR UPDATE;
 SELECT document,match_plan INTO prior_document,prior_match FROM supplier_invoice_revisions WHERE invoice_id=NEW.invoice_id ORDER BY version DESC LIMIT 1;
 IF NOT FOUND THEN SELECT document,match_plan INTO prior_document,prior_match FROM supplier_invoices WHERE id=NEW.invoice_id; END IF;
 IF left(NEW.document->>'invoiceDate',4) IS DISTINCT FROM left(prior_document->>'invoiceDate',4)
 OR (prior_document->>'invoiceNumber' IS NOT NULL AND NEW.match_plan->>'duplicateKey' IS DISTINCT FROM prior_match->>'duplicateKey')
 OR (prior_document->>'invoiceNumber' IS NULL AND NEW.document->>'invoiceNumber' IS NOT NULL AND NEW.document->>'missingNumberReason' IS NOT NULL) THEN
 RAISE EXCEPTION 'Invoice number completion must retain established source identity' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS inventory_supplier_number_revision_guard ON supplier_invoice_revisions;
CREATE TRIGGER inventory_supplier_number_revision_guard BEFORE INSERT ON supplier_invoice_revisions FOR EACH ROW EXECUTE FUNCTION inventory_supplier_number_revision_guard();

CREATE OR REPLACE FUNCTION inventory_supplier_number_claim() RETURNS TRIGGER LANGUAGE plpgsql AS $fn$
DECLARE source_id UUID; number_key TEXT; claimed UUID; BEGIN
 IF TG_TABLE_NAME='supplier_invoices' THEN source_id:=NEW.id; ELSE source_id:=NEW.invoice_id; END IF;
 number_key:=NEW.match_plan->>'duplicateKey';
 IF (NEW.document->>'invoiceNumber' IS NULL) IS DISTINCT FROM (number_key IS NULL) THEN
 RAISE EXCEPTION 'Invoice number and matched source claim must agree' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='supplier_invoices' THEN
 IF NEW.duplicate_key IS DISTINCT FROM number_key THEN RAISE EXCEPTION 'Original number claim mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 IF number_key IS NULL THEN RETURN NEW; END IF;
 INSERT INTO supplier_invoice_number_claims(duplicate_key,invoice_id,first_version,document,created_by,created_at)
 VALUES(number_key,source_id,(NEW.document->>'version')::integer,NEW.document,NEW.created_by,NEW.created_at) ON CONFLICT(duplicate_key) DO NOTHING;
 SELECT invoice_id INTO claimed FROM supplier_invoice_number_claims WHERE duplicate_key=number_key;
 IF claimed IS DISTINCT FROM source_id THEN RAISE EXCEPTION 'Supplier invoice number already belongs to another source' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS inventory_supplier_number_claim ON supplier_invoices;
CREATE TRIGGER inventory_supplier_number_claim AFTER INSERT ON supplier_invoices FOR EACH ROW EXECUTE FUNCTION inventory_supplier_number_claim();
DROP TRIGGER IF EXISTS inventory_supplier_number_claim ON supplier_invoice_revisions;
CREATE TRIGGER inventory_supplier_number_claim AFTER INSERT ON supplier_invoice_revisions FOR EACH ROW EXECUTE FUNCTION inventory_supplier_number_claim();

CREATE OR REPLACE FUNCTION inventory_supplier_number_claim_source_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $fn$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM inventory_supplier_number_sources s WHERE s.duplicate_key=NEW.duplicate_key AND s.invoice_id=NEW.invoice_id AND s.first_version=NEW.first_version AND s.document=NEW.document AND s.created_by=NEW.created_by AND s.created_at=NEW.created_at) THEN
 RAISE EXCEPTION 'Number claim requires its exact immutable invoice source' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS inventory_supplier_number_claim_source_guard ON supplier_invoice_number_claims;
CREATE CONSTRAINT TRIGGER inventory_supplier_number_claim_source_guard AFTER INSERT ON supplier_invoice_number_claims DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_supplier_number_claim_source_guard();
`;

export const SUPPLIER_PARTIAL_RETURNS_MIGRATION_SQL = String.raw`-- 0165_supplier_partial_returns.sql
CREATE TABLE IF NOT EXISTS supplier_invoice_returns (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES supplier_invoice_postings(invoice_id),
  invoice_line_id text NOT NULL,
  receipt_line_id text NOT NULL REFERENCES goods_receipt_lines(id),
  lot_id uuid NOT NULL REFERENCES stock_lots(id),
  supplier_id integer NOT NULL REFERENCES parties(id),
  credit_note text NOT NULL CHECK(length(btrim(credit_note)) BETWEEN 1 AND 100),
  base_qty numeric(12,3) NOT NULL CHECK(base_qty>0),
  movement_id integer NOT NULL UNIQUE REFERENCES inventory_movements(id),
  adjustment_id integer NOT NULL UNIQUE REFERENCES payable_adjustments(id),
  credit_minor bigint NOT NULL CHECK(credit_minor>0),
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_return_note_unique ON supplier_invoice_returns(supplier_id,upper(btrim(credit_note)));
DROP TRIGGER IF EXISTS supplier_return_immutable ON supplier_invoice_returns;
CREATE TRIGGER supplier_return_immutable BEFORE UPDATE OR DELETE ON supplier_invoice_returns
FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();
CREATE OR REPLACE FUNCTION inventory_invoice_adjustment_source_guard() RETURNS TRIGGER AS $guard$
DECLARE adjustment INTEGER; BEGIN
 IF TG_TABLE_NAME='payable_adjustments' THEN
 IF NOT EXISTS(SELECT 1 FROM supplier_invoice_payable_links WHERE payable_id=NEW.payable_id) THEN RETURN NEW; END IF;
 adjustment:=NEW.id;
 ELSE adjustment:=NEW.adjustment_id; END IF;
 -- A credit is a separate immutable source with one matching outbound lot allocation.
 IF EXISTS (SELECT 1 FROM supplier_invoice_returns r
   JOIN supplier_invoice_payable_links l ON l.invoice_id=r.invoice_id
   JOIN supplier_invoices i ON i.id=r.invoice_id AND i.supplier_party_id=r.supplier_id
   JOIN supplier_invoice_postings posting ON posting.invoice_id=i.id
   JOIN supplier_invoice_revisions rev ON rev.invoice_id=posting.invoice_id AND rev.version=posting.version
   JOIN LATERAL jsonb_array_elements(rev.match_plan->'lines') line ON line->>'invoiceLineId'=r.invoice_line_id
   JOIN LATERAL jsonb_array_elements(rev.match_plan->'charges') charge ON charge->>'invoiceLineId'=r.invoice_line_id
   JOIN payable_adjustments a ON a.id=r.adjustment_id AND a.payable_id=l.payable_id AND a.delta_minor=-r.credit_minor
   JOIN goods_receipt_lines g ON g.id=r.receipt_line_id AND g.order_id=i.order_id AND g.disposition='accepted'
   JOIN stock_lots lot ON lot.id=r.lot_id AND lot.receipt_line_id=g.id
   JOIN inventory_movements m ON m.id=r.movement_id AND m.item_id=lot.item_id AND m.kind='out' AND m.is_return AND m.qty=r.base_qty
   JOIN inventory_movement_allocations ma ON ma.movement_id=m.id AND ma.lot_id=lot.id AND ma.location_id=lot.location_id AND ma.qty=r.base_qty
   WHERE r.adjustment_id=adjustment AND NOT EXISTS(SELECT 1 FROM supplier_invoice_cancellations WHERE invoice_id=r.invoice_id)
   AND (SELECT coalesce(sum(base_qty),0) FROM inventory_effective_invoice_allocations WHERE invoice_id=r.invoice_id AND invoice_line_id=r.invoice_line_id AND receipt_line_id=g.id)
       >= (SELECT sum(base_qty) FROM supplier_invoice_returns WHERE invoice_id=r.invoice_id AND invoice_line_id=r.invoice_line_id AND receipt_line_id=g.id)
   AND (SELECT sum(x.credit_minor) = floor(sum(x.base_qty) *
       ((line->>'lineTotalMinor')::numeric-(charge->>'discountMinor')::numeric)/nullif((line->>'baseQuantity')::numeric,0))
     FROM supplier_invoice_returns x WHERE x.invoice_id=r.invoice_id AND x.invoice_line_id=r.invoice_line_id)
 ) THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM supplier_invoice_cancellations c
 JOIN supplier_invoice_payable_links l ON l.invoice_id=c.invoice_id AND l.payable_id=c.payable_id
 JOIN supplier_invoice_postings s ON s.invoice_id=c.invoice_id
 JOIN payables p ON p.id=c.payable_id
 JOIN payable_adjustments a ON a.id=c.adjustment_id AND a.payable_id=p.id
 WHERE a.id=adjustment AND p.source_type='operational' AND p.lab_order_id IS NULL
 AND a.delta_minor=-p.amount_minor AND c.amount_minor=p.amount_minor
 AND c.currency=p.currency AND c.exchange_rate=p.exchange_rate AND c.base_amount_minor=p.base_amount_minor
 AND a.reason=c.reason
 AND NOT EXISTS(SELECT 1 FROM payable_adjustments extra WHERE extra.payable_id=p.id AND extra.id<>a.id)) THEN
 RAISE EXCEPTION 'Inventory adjustment requires exact immutable invoice cancellation source'; END IF;
 RETURN NEW;
END $guard$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS supplier_return_source_guard ON supplier_invoice_returns;
CREATE CONSTRAINT TRIGGER supplier_return_source_guard AFTER INSERT ON supplier_invoice_returns
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_invoice_adjustment_source_guard();
`;

export const SUPPLIER_ADVANCES_AND_OPENING_IMPORT_MIGRATION_SQL = String.raw`-- 0166_supplier_advances_and_opening_import.sql
CREATE TABLE IF NOT EXISTS supplier_po_advances (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES purchase_orders(id),
  supplier_party_id integer NOT NULL REFERENCES parties(id),
  expense_id integer NOT NULL UNIQUE REFERENCES expenses(id),
  currency text NOT NULL CHECK (currency IN ('YER', 'SAR', 'USD')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  exchange_rate numeric(18,6) NOT NULL CHECK (exchange_rate > 0),
  base_amount_minor bigint NOT NULL CHECK (base_amount_minor > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_po_advances_order_idx ON supplier_po_advances (order_id);
CREATE INDEX IF NOT EXISTS supplier_po_advances_supplier_idx ON supplier_po_advances (supplier_party_id);
DROP TRIGGER IF EXISTS supplier_po_advances_immutable ON supplier_po_advances;
CREATE TRIGGER supplier_po_advances_immutable BEFORE UPDATE OR DELETE ON supplier_po_advances
FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();

CREATE TABLE IF NOT EXISTS supplier_po_advance_settlements (
  id uuid PRIMARY KEY,
  advance_id uuid NOT NULL REFERENCES supplier_po_advances(id),
  invoice_id uuid NOT NULL REFERENCES supplier_invoice_postings(invoice_id),
  payable_id integer NOT NULL REFERENCES payables(id),
  allocation_id integer NOT NULL UNIQUE REFERENCES expense_payable_allocations(id),
  currency text NOT NULL CHECK (currency IN ('YER', 'SAR', 'USD')),
  settled_minor bigint NOT NULL CHECK (settled_minor > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_po_advance_settlements_advance_idx ON supplier_po_advance_settlements (advance_id);
CREATE INDEX IF NOT EXISTS supplier_po_advance_settlements_invoice_idx ON supplier_po_advance_settlements (invoice_id);
CREATE INDEX IF NOT EXISTS supplier_po_advance_settlements_payable_idx ON supplier_po_advance_settlements (payable_id);
DROP TRIGGER IF EXISTS supplier_po_advance_settlements_immutable ON supplier_po_advance_settlements;
CREATE TRIGGER supplier_po_advance_settlements_immutable BEFORE UPDATE OR DELETE ON supplier_po_advance_settlements
FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();

CREATE TABLE IF NOT EXISTS inventory_opening_import_batches (
  id uuid PRIMARY KEY,
  import_key text NOT NULL UNIQUE CHECK (length(btrim(import_key)) BETWEEN 1 AND 200),
  location_id text NOT NULL REFERENCES inventory_locations(id),
  source_label text NOT NULL CHECK (length(btrim(source_label)) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  imported_rows integer NOT NULL CHECK (imported_rows >= 0),
  rejected_rows integer NOT NULL CHECK (rejected_rows >= 0),
  unknown_price_rows integer NOT NULL CHECK (unknown_price_rows >= 0),
  reconciliation jsonb NOT NULL CHECK (jsonb_typeof(reconciliation) = 'object'),
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS inventory_opening_import_batches_immutable ON inventory_opening_import_batches;
CREATE TRIGGER inventory_opening_import_batches_immutable BEFORE UPDATE OR DELETE ON inventory_opening_import_batches
FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();

CREATE TABLE IF NOT EXISTS inventory_opening_import_rows (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES inventory_opening_import_batches(id),
  row_number integer NOT NULL CHECK (row_number > 0),
  item_id integer REFERENCES inventory_items(id),
  status text NOT NULL CHECK (status IN ('imported', 'rejected')),
  rejection_reason text,
  entered_qty text NOT NULL,
  base_qty numeric(12,3),
  expiry_date date,
  lot_code text,
  unit_cost_minor bigint CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
  cost_status text CHECK (cost_status IS NULL OR cost_status IN ('historical_known', 'historical_unknown')),
  movement_id integer UNIQUE REFERENCES inventory_movements(id),
  lot_id uuid UNIQUE REFERENCES stock_lots(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_id, row_number)
);
DROP TRIGGER IF EXISTS inventory_opening_import_rows_immutable ON inventory_opening_import_rows;
CREATE TRIGGER inventory_opening_import_rows_immutable BEFORE UPDATE OR DELETE ON inventory_opening_import_rows
FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();
`;

export const INVENTORY_PARITY_RUNTIME_MIGRATIONS = [
  { version: "0162", name: "inventory_procurement", filename: "0162_inventory_procurement.sql", sql: INVENTORY_PROCUREMENT_MIGRATION_SQL, checksum: "a9b419bdec9f3d70c3967c205cebb3bb8cd2d3d3f4c372708794a2898561d2b2" },
  { version: "0163", name: "inventory_custody", filename: "0163_inventory_custody.sql", sql: INVENTORY_CUSTODY_MIGRATION_SQL, checksum: "967ee4ae1e6d1cdaaa7227336c34f3a4e21c98c06326461a762b7f4fb698fce9" },
  { version: "0164", name: "inventory_supplier_finance", filename: "0164_inventory_supplier_finance.sql", sql: INVENTORY_SUPPLIER_FINANCE_MIGRATION_SQL, checksum: "ead98592f19e90f55a542419958722a26815fce24e8a4627d5ca4dd029553471" },
  { version: "0165", name: "supplier_partial_returns", filename: "0165_supplier_partial_returns.sql", sql: SUPPLIER_PARTIAL_RETURNS_MIGRATION_SQL, checksum: "22d096fc426c0ed98af9333fd7ed2e1df27a41cda06f62a272863d910df03298" },
  { version: "0166", name: "supplier_advances_and_opening_import", filename: "0166_supplier_advances_and_opening_import.sql", sql: SUPPLIER_ADVANCES_AND_OPENING_IMPORT_MIGRATION_SQL, checksum: "3c84d587cf01fdbe87980f728668d4e9a985f92db0c534cc2c4ac7de074bbec7" },
] as const;
