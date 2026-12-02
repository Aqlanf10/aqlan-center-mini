/** Separate coordinated proposal. Existing users.branch is descriptive staff metadata. */
export const INVENTORY_BRANCH_STOCK_SQL = String.raw`
CREATE TABLE IF NOT EXISTS inventory_branch_sites (
  branch_key TEXT PRIMARY KEY, label TEXT NOT NULL, store_id TEXT NOT NULL UNIQUE REFERENCES inventory_locations(id),
  transit_id TEXT NOT NULL UNIQUE REFERENCES inventory_locations(id), created_by INTEGER NOT NULL REFERENCES users(id), reason TEXT NOT NULL,
  CHECK(store_id<>transit_id)
);
CREATE TABLE IF NOT EXISTS inventory_branch_access_events (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,branch_key TEXT NOT NULL REFERENCES inventory_branch_sites(branch_key),
  user_id INTEGER NOT NULL REFERENCES users(id),can_send BOOLEAN NOT NULL,can_receive BOOLEAN NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users(id),reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inventory_branch_user_scope ON inventory_branch_access_events(user_id,branch_key,seq DESC);
CREATE TABLE IF NOT EXISTS inventory_branch_shipments (
  transfer_id UUID PRIMARY KEY REFERENCES inventory_transfers(id),source_branch TEXT NOT NULL REFERENCES inventory_branch_sites(branch_key),
  destination_branch TEXT NOT NULL REFERENCES inventory_branch_sites(branch_key),CHECK(source_branch<>destination_branch)
);
CREATE TABLE IF NOT EXISTS inventory_branch_receipt_reports (
  id UUID PRIMARY KEY,transfer_id UUID NOT NULL REFERENCES inventory_branch_shipments(transfer_id),
  remaining_qty NUMERIC(12,3) NOT NULL CHECK(remaining_qty>=0),reason TEXT NOT NULL,actor_id INTEGER NOT NULL REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS inventory_branch_commands (
  id UUID PRIMARY KEY,actor_id INTEGER NOT NULL REFERENCES users(id),payload_hash TEXT NOT NULL,result JSONB NOT NULL
);
DO $branch_guard$ DECLARE rel TEXT; BEGIN
  FOREACH rel IN ARRAY ARRAY['inventory_branch_sites','inventory_branch_access_events','inventory_branch_shipments','inventory_branch_receipt_reports','inventory_branch_commands'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS branch_evidence_immutable ON %I',rel);
    EXECUTE format('CREATE TRIGGER branch_evidence_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only()',rel);
  END LOOP;
END $branch_guard$;
`;
