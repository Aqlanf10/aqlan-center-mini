-- Optional post-install reconciliation for the frozen procurement proposals.
-- pg_dump data-only sets an empty search_path. Install after the proposal
-- functions exist in public, before replay; never create tables from the dump.
ALTER FUNCTION public.inventory_supplier_number_revision_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_supplier_number_claim() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_supplier_number_claim_source_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_linked_payable_immutable() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_invoice_posting_source_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_invoice_revision_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_invoice_adjustment_source_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.inventory_command_terminal_guard() SET search_path = pg_catalog, public, pg_temp;
