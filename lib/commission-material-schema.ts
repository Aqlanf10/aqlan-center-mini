export const SERVICE_MATERIAL_HISTORY_SQL = String.raw`-- Proposal: apply only when rollback and the exact target schema have been reviewed.
CREATE TABLE public.service_material_rate_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  service_id integer NOT NULL REFERENCES public.services(id),
  rate_bp integer CHECK (rate_bp BETWEEN 0 AND 10000),
  effective_from timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by text NOT NULL,
  change_reason text NOT NULL CHECK (length(change_reason) BETWEEN 3 AND 300)
);
CREATE INDEX service_material_rate_history_lookup_idx
  ON public.service_material_rate_history (service_id, effective_from DESC, id DESC);

-- The first row records exactly which published switch was in force at upgrade.
-- Later switch changes take effect prospectively, even when written by the old app.
CREATE TABLE public.commission_material_switch_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  applied boolean NOT NULL,
  effective_from timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Restores replay the original activation row. New installations activate once
-- using the companion statement after the schema transaction commits.
CREATE FUNCTION public.record_commission_material_switch() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  previous_state boolean;
  next_state boolean := false;
BEGIN
  IF NOT ((TG_OP <> 'INSERT' AND OLD.key='finance.commission_material_rate') OR
          (TG_OP <> 'DELETE' AND NEW.key='finance.commission_material_rate')) THEN
    RETURN NULL;
  END IF;
  SELECT applied INTO previous_state FROM public.commission_material_switch_history
    ORDER BY effective_from DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF TG_OP <> 'DELETE' AND NEW.key='finance.commission_material_rate' THEN
    next_state := NEW.value='on';
  END IF;
  IF next_state IS DISTINCT FROM previous_state THEN
    INSERT INTO public.commission_material_switch_history(applied) VALUES (next_state);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER commission_material_switch_revision
AFTER INSERT OR DELETE OR UPDATE ON public.settings
FOR EACH ROW EXECUTE FUNCTION public.record_commission_material_switch();

CREATE FUNCTION public.reject_commission_material_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Commission material policy history is append-only';
END $$;
CREATE TRIGGER commission_material_switch_immutable BEFORE UPDATE OR DELETE ON public.commission_material_switch_history
FOR EACH ROW EXECUTE FUNCTION public.reject_commission_material_history_mutation();
CREATE TRIGGER service_material_rate_immutable BEFORE UPDATE OR DELETE ON public.service_material_rate_history
FOR EACH ROW EXECUTE FUNCTION public.reject_commission_material_history_mutation();
CREATE TRIGGER commission_material_switch_no_truncate BEFORE TRUNCATE ON public.commission_material_switch_history
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_commission_material_history_mutation();
CREATE TRIGGER service_material_rate_no_truncate BEFORE TRUNCATE ON public.service_material_rate_history
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_commission_material_history_mutation();
`;

export const SERVICE_CATEGORY_HISTORY_SQL = String.raw`-- A catalog correction is prospective for commission already earned.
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
`;
