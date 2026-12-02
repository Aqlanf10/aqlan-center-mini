-- Isolated inventory rehearsal. Install only in the independent owner-proof database.
BEGIN;
SET LOCAL ROLE proof_custodian;
CREATE TABLE owner_proof.inventory_targets (
  anchor uuid PRIMARY KEY,
  cluster_id text NOT NULL,
  database_oid oid NOT NULL,
  clinic text NOT NULL, environment text NOT NULL,
  owner_version bigint NOT NULL,
  realm uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  generation uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  held boolean NOT NULL DEFAULT false,
  UNIQUE(cluster_id, database_oid),
  FOREIGN KEY(clinic,environment) REFERENCES owner_proof.scopes(clinic,environment)
);
CREATE TABLE owner_proof.inventory_subjects (
  anchor uuid NOT NULL REFERENCES owner_proof.inventory_targets,
  account_id integer NOT NULL CHECK (account_id > 0),
  credential_version text NOT NULL,
  subject uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  PRIMARY KEY(anchor,account_id)
);
CREATE TABLE owner_proof.inventory_generations (
  anchor uuid NOT NULL REFERENCES owner_proof.inventory_targets,
  generation uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE owner_proof.inventory_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor name NOT NULL DEFAULT session_user,
  anchor uuid NOT NULL, action text NOT NULL, account_id integer, generation uuid NOT NULL
);
-- FOR SHARE pins the published binding, target and subject until the client finishes
-- its clinic transaction. Revocation, generation change and recovery must wait.
CREATE FUNCTION owner_proof.inventory_current(text,text,uuid,text,oid,integer,text,integer,text)
RETURNS TABLE(realm uuid, subject uuid, generation uuid) LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.realm,u.subject,t.generation
  FROM owner_proof.scopes o JOIN owner_proof.inventory_targets t
    ON t.clinic=o.clinic AND t.environment=o.environment AND t.owner_version=o.binding_version
  JOIN owner_proof.inventory_subjects u USING(anchor)
  WHERE current_setting('transaction_isolation')='read committed'
    AND o.clinic=$1 AND o.environment=$2 AND t.anchor=$3 AND t.cluster_id=$4 AND t.database_oid=$5
    AND u.account_id=$6 AND u.credential_version=$7 AND o.account_id=$8 AND o.credential_version=$9 AND NOT t.held
  FOR SHARE OF o,t,u
$$;
CREATE FUNCTION owner_proof.inventory_historical(uuid,uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS(SELECT FROM owner_proof.inventory_generations WHERE anchor=$1 AND generation=$2)
$$;
REVOKE ALL ON FUNCTION owner_proof.inventory_current(text,text,uuid,text,oid,integer,text,integer,text),
  owner_proof.inventory_historical(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION owner_proof.inventory_current(text,text,uuid,text,oid,integer,text,integer,text),
  owner_proof.inventory_historical(uuid,uuid) TO proof_redeemer;
COMMIT;
