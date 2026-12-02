/** Installed explicitly with custody and supplier evidence in the opt-in domain. */
export const ANNUAL_SETTLEMENT_SQL = String.raw`
CREATE TABLE IF NOT EXISTS custody_finance_agreements (
 id uuid PRIMARY KEY, realm text NOT NULL, doctor_id integer NOT NULL REFERENCES parties(id),
 currency text NOT NULL CHECK(currency IN ('YER','SAR','USD')),
 starts date NOT NULL, ends date NOT NULL CHECK(ends>starts), document jsonb NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS custody_finance_agreement_period ON custody_finance_agreements(realm,doctor_id,currency,starts);
CREATE TABLE IF NOT EXISTS custody_finance_deductions (
 id uuid PRIMARY KEY, agreement_id uuid NOT NULL REFERENCES custody_finance_agreements(id),
 entry_id integer UNIQUE NOT NULL REFERENCES journal_manual(id),
 original_id uuid REFERENCES custody_finance_deductions(id), document jsonb NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS custody_finance_one_source ON custody_finance_deductions(agreement_id,(document->>'documentRef')) WHERE original_id IS NULL;
CREATE TABLE IF NOT EXISTS custody_finance_zero_registers (
 realm text NOT NULL, doctor_id integer NOT NULL REFERENCES parties(id), year integer NOT NULL, currency text NOT NULL,
 id uuid UNIQUE NOT NULL, reference text NOT NULL, actor_id integer NOT NULL REFERENCES users(id),
 PRIMARY KEY(realm,doctor_id,year,currency)
);
CREATE TABLE IF NOT EXISTS custody_finance_reviews (
 id uuid PRIMARY KEY, realm text NOT NULL, doctor_id integer NOT NULL REFERENCES parties(id),
 year integer NOT NULL, currency text NOT NULL CHECK(currency IN ('YER','SAR','USD')),
 original_post uuid, digest text NOT NULL, document jsonb NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), subject text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS custody_finance_review_period ON custody_finance_reviews(realm,doctor_id,year,currency);
CREATE TABLE IF NOT EXISTS custody_finance_decisions (
 id uuid PRIMARY KEY, review_id uuid NOT NULL REFERENCES custody_finance_reviews(id),
 register_ref text, decision text NOT NULL CHECK(decision IN ('approve','appeal','resolve')), reason text NOT NULL,
 appeal_id uuid UNIQUE REFERENCES custody_finance_decisions(id), actor_id integer NOT NULL REFERENCES users(id),
 subject text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS custody_finance_one_approval ON custody_finance_decisions(review_id) WHERE decision='approve';
CREATE TABLE IF NOT EXISTS custody_finance_postings (
 id uuid PRIMARY KEY, review_id uuid UNIQUE NOT NULL REFERENCES custody_finance_reviews(id),
 original_post uuid UNIQUE REFERENCES custody_finance_postings(id),
 entry_id integer UNIQUE REFERENCES journal_manual(id), signed_minor bigint NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), subject text NOT NULL, reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), CHECK((entry_id IS NULL)=(signed_minor=0))
);
CREATE TABLE IF NOT EXISTS custody_finance_rollovers (
 realm text NOT NULL, doctor_id integer NOT NULL REFERENCES parties(id), year integer NOT NULL,
 location_id text NOT NULL REFERENCES inventory_locations(id), lot_id uuid NOT NULL REFERENCES stock_lots(id),
 stocktake_id uuid NOT NULL REFERENCES custody_stocktakes(id), qty numeric(12,3) NOT NULL CHECK(qty>=0),
 created_by integer NOT NULL REFERENCES users(id), PRIMARY KEY(realm,doctor_id,year,location_id,lot_id)
);
CREATE TABLE IF NOT EXISTS custody_finance_commands (
 realm text NOT NULL, subject text NOT NULL, generation text NOT NULL, nonce uuid NOT NULL,
 request_digest text NOT NULL, result jsonb NOT NULL, PRIMARY KEY(realm,subject,nonce)
);
CREATE TABLE IF NOT EXISTS inventory_cost_observations (
 id uuid PRIMARY KEY, realm text NOT NULL, subject text NOT NULL, generation text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('valuation','case_projection','overhead')),
 request_digest text NOT NULL, source_id text NOT NULL, document jsonb NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_treatment_returns (
 id uuid PRIMARY KEY, realm text NOT NULL, subject text NOT NULL, generation text NOT NULL,
 request_digest text NOT NULL, usage_id uuid NOT NULL REFERENCES custody_usage_events(id),
 movement_id integer UNIQUE NOT NULL REFERENCES inventory_movements(id), document jsonb NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_treatment_one_inspection ON inventory_treatment_returns(realm,(document->>'inspectionRef'));
CREATE TABLE IF NOT EXISTS inventory_cost_overhead_sources (
 expense_id integer PRIMARY KEY REFERENCES expenses(id), observation_id uuid NOT NULL REFERENCES inventory_cost_observations(id)
);
DO $annual$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['custody_finance_agreements','custody_finance_deductions','custody_finance_reviews',
 'custody_finance_decisions','custody_finance_postings','custody_finance_rollovers','custody_finance_commands','custody_finance_zero_registers','inventory_treatment_returns','inventory_cost_observations','inventory_cost_overhead_sources'] LOOP
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass(rel) AND tgname=rel||'_immutable') THEN
 EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_procurement_append_only()',rel||'_immutable',rel);
 END IF;
 END LOOP;
END $annual$;
`;
