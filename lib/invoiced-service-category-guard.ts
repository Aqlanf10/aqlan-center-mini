// Bundled for runtime schema initialization. Keep the numbered migration byte-identical.
export const INVOICED_SERVICE_CATEGORY_GUARD_SQL = `-- A released commission reader looks up the current category on the service.
-- A billed service must keep that category when an older application restarts.
CREATE INDEX invoice_items_billed_service_idx ON public.invoice_items (service_id)
  WHERE service_id IS NOT NULL;

CREATE FUNCTION public.guard_invoiced_service_category() RETURNS trigger
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  -- Invoice inserts take KEY SHARE on the service through their foreign key.
  -- Acquire the conflicting lock before checking for a concurrently issued line.
  PERFORM id FROM public.services WHERE id = OLD.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.invoice_items WHERE service_id = OLD.id) THEN
    RAISE EXCEPTION 'Cannot reclassify a service used on an invoice'
      USING ERRCODE = '23514', CONSTRAINT = 'invoiced_service_category_locked';
  END IF;

  -- A transaction-wide snapshot can miss a bill committed before our lock.
  -- The supported catalog edit runs under READ COMMITTED.
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'Service reclassification needs a fresh billing reference check'
      USING ERRCODE = '40001', HINT = 'Retry the category edit in a READ COMMITTED transaction.';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER invoiced_service_category_guard
BEFORE UPDATE OF category ON public.services
FOR EACH ROW WHEN (OLD.category IS DISTINCT FROM NEW.category)
EXECUTE FUNCTION public.guard_invoiced_service_category();
`;
