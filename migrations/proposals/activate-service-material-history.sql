-- Run once on the upgraded database. A restore replays its original cutoff instead.
BEGIN;
LOCK TABLE public.settings, public.commission_material_switch_history IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.commission_material_switch_history(applied)
SELECT COALESCE((SELECT value='on' FROM public.settings WHERE key='finance.commission_material_rate'), false)
WHERE NOT EXISTS (SELECT 1 FROM public.commission_material_switch_history);
COMMIT;
