/** Isolated settlement/return documents. Never included in the release migration registry. */
export const INVENTORY_SUPPLIER_DOCUMENTS_SQL = `
CREATE TABLE inventory_supplier_documents (
  id uuid PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('supplier.advance.apply','supplier.return.stock','supplier.return.credit','supplier.payment.reverse')),
  invoice_id uuid NOT NULL REFERENCES supplier_invoices(id),
  payable_id integer NOT NULL REFERENCES payables(id),
  realm_id uuid NOT NULL, subject_id uuid NOT NULL, generation uuid NOT NULL,
  actor_id integer NOT NULL REFERENCES users(id), intent jsonb NOT NULL,
  prior_id uuid REFERENCES inventory_supplier_documents(id),
  allocation_id integer UNIQUE REFERENCES expense_payable_allocations(id),
  movement_id integer UNIQUE REFERENCES inventory_movements(id),
  adjustment_id integer UNIQUE REFERENCES payable_adjustments(id),
  expense_id integer REFERENCES expenses(id),
  line_id text, receipt_line_id text, base_qty numeric(18,3), native_minor bigint,
  result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='supplier.advance.apply' AND allocation_id IS NOT NULL AND expense_id IS NOT NULL AND prior_id IS NULL AND movement_id IS NULL AND adjustment_id IS NULL)
    OR (kind='supplier.return.stock' AND movement_id IS NOT NULL AND prior_id IS NULL AND line_id IS NOT NULL AND receipt_line_id IS NOT NULL
      AND base_qty>0 AND native_minor>=0 AND adjustment_id IS NULL AND expense_id IS NULL AND allocation_id IS NULL)
    OR (kind='supplier.return.credit' AND adjustment_id IS NOT NULL AND prior_id IS NOT NULL AND movement_id IS NULL AND expense_id IS NULL AND allocation_id IS NULL)
    OR (kind='supplier.payment.reverse' AND expense_id IS NOT NULL AND prior_id IS NULL AND movement_id IS NULL AND adjustment_id IS NULL AND allocation_id IS NULL))
);
CREATE UNIQUE INDEX inventory_supplier_return_one_credit ON inventory_supplier_documents(prior_id) WHERE kind='supplier.return.credit';
CREATE INDEX inventory_supplier_document_invoice ON inventory_supplier_documents(invoice_id,line_id,receipt_line_id);
CREATE TRIGGER inventory_supplier_document_history BEFORE UPDATE OR DELETE ON inventory_supplier_documents
  FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only();
`;
