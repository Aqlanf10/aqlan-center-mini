/** Installed explicitly in coordinated targets. Application startup never executes this proposal. */
export const INVENTORY_STOCK_SQL = String.raw`
CREATE TABLE IF NOT EXISTS inventory_stock_issues (
  movement_id INTEGER PRIMARY KEY REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  qty NUMERIC(12,3) NOT NULL CHECK(qty>0), actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  visit_id INTEGER REFERENCES visits(id) ON DELETE RESTRICT, patient_id INTEGER REFERENCES patients(id) ON DELETE RESTRICT,
  service_id INTEGER REFERENCES services(id) ON DELETE RESTRICT, doctor_party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
  quantity_state TEXT NOT NULL DEFAULT 'confirmed' CHECK(quantity_state IN ('estimated','confirmed')),
  issue_kind TEXT NOT NULL CHECK(issue_kind IN ('manual','service','custody')), request_reason TEXT,
  CHECK(service_id IS NULL OR (visit_id IS NOT NULL AND patient_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS inventory_stock_procedure_sources (
  movement_id INTEGER NOT NULL REFERENCES inventory_stock_issues(movement_id) ON DELETE RESTRICT,
  visit_procedure_id INTEGER NOT NULL,plan_item_id INTEGER,plan_id INTEGER,clinical_case_id INTEGER,
  doctor_party_id INTEGER,tooth_code INTEGER,qty NUMERIC(12,3) NOT NULL CHECK(qty>0),
  PRIMARY KEY(movement_id,visit_procedure_id)
);
CREATE TABLE IF NOT EXISTS inventory_stock_confirmations (
  movement_id INTEGER PRIMARY KEY REFERENCES inventory_stock_issues(movement_id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_stock_service_once ON inventory_stock_issues(visit_id,service_id,item_id)
  WHERE service_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS inventory_lot_recalls (
  lot_id UUID PRIMARY KEY REFERENCES stock_lots(id) ON DELETE RESTRICT, source_lot_id UUID REFERENCES stock_lots(id) ON DELETE RESTRICT, reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 1200),
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_store_counts (
  id UUID PRIMARY KEY, lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  baseline NUMERIC(12,3) NOT NULL CHECK(baseline>=0), evidence_version TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_store_count_results (
  count_id UUID PRIMARY KEY REFERENCES inventory_store_counts(id) ON DELETE RESTRICT,
  counted NUMERIC(12,3) NOT NULL CHECK(counted>=0), reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 1200),
  movement_id INTEGER UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_store_waste_approvals (
  id UUID PRIMARY KEY, lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  qty NUMERIC(12,3) NOT NULL CHECK(qty>0), reason TEXT NOT NULL,
  approved_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_store_waste_results (
  approval_id UUID PRIMARY KEY REFERENCES inventory_store_waste_approvals(id) ON DELETE RESTRICT,
  movement_id INTEGER NOT NULL UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_package_openings (
  id UUID PRIMARY KEY,lot_id UUID NOT NULL REFERENCES stock_lots(id) ON DELETE RESTRICT,location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  package_ref TEXT NOT NULL,opening_qty NUMERIC(12,3) NOT NULL CHECK(opening_qty>0),reason TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),UNIQUE(lot_id,package_ref)
);
CREATE TABLE IF NOT EXISTS inventory_kit_decompositions (
  opening_id UUID PRIMARY KEY REFERENCES inventory_package_openings(id) ON DELETE RESTRICT,
  source_movement_id INTEGER NOT NULL UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  source_value_minor BIGINT NOT NULL CHECK(source_value_minor>=0), output_ids INTEGER[] NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,document JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_kit_components (
  id UUID PRIMARY KEY,opening_id UUID NOT NULL REFERENCES inventory_package_openings(id) ON DELETE RESTRICT,
  source_movement_id INTEGER NOT NULL REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  output_movement_id INTEGER NOT NULL UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  quantity NUMERIC(12,3) NOT NULL CHECK(quantity>0),value_minor BIGINT NOT NULL CHECK(value_minor>=0),
  UNIQUE(id,output_movement_id,item_id)
);
ALTER TABLE stock_lots ADD COLUMN IF NOT EXISTS kit_component_id UUID UNIQUE;
DO $provenance$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='stock_lots'::regclass AND conname='stock_lots_document_source') THEN
   ALTER TABLE stock_lots ADD CONSTRAINT stock_lots_kit_component_fk FOREIGN KEY(kit_component_id,movement_id,item_id)
     REFERENCES inventory_kit_components(id,output_movement_id,item_id) ON DELETE RESTRICT;
   ALTER TABLE stock_lots ADD CONSTRAINT stock_lots_document_source CHECK(
     (kit_component_id IS NULL AND (receipt_line_id IS NOT NULL OR cost_snapshot->>'source'='legacy_reconciliation')) OR
     (kit_component_id IS NOT NULL AND receipt_line_id IS NULL AND cost_snapshot->>'source'='kit_decomposition'));
   ALTER TABLE stock_lots DROP CONSTRAINT stock_lots_check;
 END IF;
END $provenance$;
DO $guard$ DECLARE rel TEXT; BEGIN
  FOREACH rel IN ARRAY ARRAY['inventory_stock_issues','inventory_stock_confirmations','inventory_stock_procedure_sources','inventory_lot_recalls','inventory_store_counts','inventory_store_count_results','inventory_store_waste_approvals','inventory_store_waste_results','inventory_package_openings','inventory_kit_decompositions','inventory_kit_components'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS stock_evidence_immutable ON %I',rel);
    EXECUTE format('CREATE TRIGGER stock_evidence_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only()',rel);
  END LOOP;
END $guard$;
`;
