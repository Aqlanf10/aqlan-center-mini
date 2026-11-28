-- The authenticated commission writer takes its users lock before touching history.
BEGIN ISOLATION LEVEL READ COMMITTED;
LOCK TABLE public.users, public.doctor_commission_history,
           public.settings, public.commission_material_switch_history IN SHARE ROW EXCLUSIVE MODE;
DO $activation$
DECLARE
  affected text;
BEGIN
  -- A restored, previously reviewed epoch retains its original identity and time.
  IF EXISTS (SELECT 1 FROM public.commission_material_switch_history) THEN RETURN; END IF;

  WITH RECURSIVE sources(owner, policy) AS (
    SELECT CASE WHEN party_id IS NULL THEN 'user #' || id ELSE 'doctor #' || party_id END,
           CASE WHEN pg_input_is_valid(commission_config, 'jsonb') THEN commission_config::jsonb END
    FROM public.users WHERE commission_config IS NOT NULL
    UNION ALL
    SELECT 'doctor #' || party_id, config FROM public.doctor_commission_history WHERE config IS NOT NULL
  ), policies(owner, policy, in_history) AS (
    SELECT owner, policy, false FROM sources WHERE jsonb_typeof(policy) = 'object'
    UNION ALL
    SELECT p.owner, entry, true FROM policies p
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.policy->'rateHistory') = 'array'
      THEN p.policy->'rateHistory' ELSE '[]'::jsonb END) entry
    WHERE jsonb_typeof(entry) = 'object'
  ), excluded AS (
    SELECT DISTINCT owner FROM policies
    CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(policy->'customServiceRates') = 'array'
      THEN policy->'customServiceRates' END AS list) rules
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(rules.list) rule
      WHERE jsonb_typeof(rule->'serviceName') = 'string' AND rule->>'serviceName' !~ '^[[:space:]]*$'
        AND (NOT in_history OR jsonb_typeof(rule->'percent') = 'number')
        AND NOT COALESCE(jsonb_typeof(rule->'serviceId') = 'number'
          AND (rule->>'serviceId') ~ '^[1-9][0-9]*([.]0+)?$', false)
    ) OR ((rules.list IS NULL OR (in_history AND rules.list = '[]'::jsonb)) AND EXISTS (
      SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(policy->'serviceRates') = 'object'
        THEN policy->'serviceRates' ELSE '{}'::jsonb END) AS legacy(key, rate)
      WHERE key !~ '^[[:space:]]*$' AND key !~ '^[0-9]*[1-9][0-9]*$' AND jsonb_typeof(rate) = 'number'
    ))
  )
  SELECT string_agg(owner, ', ' ORDER BY owner) INTO affected FROM excluded;

  IF affected IS NOT NULL THEN
    RAISE EXCEPTION 'Service material policy activation refused. Current or historical commission rules identify services by name only. Affected accounts: %', affected;
  END IF;

  INSERT INTO public.commission_material_switch_history(applied)
  SELECT COALESCE((SELECT value='on' FROM public.settings WHERE key='finance.commission_material_rate'), false);
END;
$activation$;
COMMIT;
