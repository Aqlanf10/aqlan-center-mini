-- A catalog correction is prospective for commission already earned.
-- The first later change carries the exact category seen before that edit.
-- Existing installations need no speculative historical backfill.
CREATE TABLE public.service_category_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  service_id integer NOT NULL REFERENCES public.services(id),
  previous_category text,
  effective_from timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX service_category_history_lookup_idx
  ON public.service_category_history (service_id, effective_from, id);

CREATE FUNCTION public.record_service_category_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.service_category_history(service_id, previous_category)
  VALUES (OLD.id, OLD.category);
  RETURN NULL;
END $$;
CREATE TRIGGER service_category_changed AFTER UPDATE OF category ON public.services
FOR EACH ROW WHEN (OLD.category IS DISTINCT FROM NEW.category)
EXECUTE FUNCTION public.record_service_category_change();

CREATE FUNCTION public.reject_service_category_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Service category history is append-only';
END $$;
CREATE TRIGGER service_category_history_immutable BEFORE UPDATE OR DELETE ON public.service_category_history
FOR EACH ROW EXECUTE FUNCTION public.reject_service_category_history_mutation();
CREATE TRIGGER service_category_history_no_truncate BEFORE TRUNCATE ON public.service_category_history
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_service_category_history_mutation();
