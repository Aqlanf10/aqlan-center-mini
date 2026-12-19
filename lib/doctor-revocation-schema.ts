export const DOCTOR_REVOCATION_SQL = `-- No account FK: evidence survives independent account lifecycle operations.
CREATE TABLE doctor_revocation_evidence (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_id integer NOT NULL CHECK (target_id > 0),
  actor_id integer NOT NULL CHECK (actor_id > 0 AND actor_id <> target_id),
  actor_role text NOT NULL CHECK (actor_role <> ''),
  revoked text[] NOT NULL CHECK (
    cardinality(revoked) BETWEEN 1 AND 12 AND array_position(revoked, NULL) IS NULL
    AND revoked <@ ARRAY['canAddPatient','canViewAllAppointments','canOverrideCapacity',
      'canViewCostPrices','canViewServicePrices','canViewExpenses','canViewClinicProfits',
      'canViewOwnCommissions','canViewOtherDoctorsAccounts','canViewPatientPayments',
      'canViewXrays','canUploadXrays']::text[]
  ),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX doctor_revocation_order ON doctor_revocation_evidence(target_id, id);
CREATE TABLE doctor_revocation_receipts (
  evidence_id bigint PRIMARY KEY REFERENCES doctor_revocation_evidence(id),
  audit_id bigint NOT NULL UNIQUE,
  delivered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION doctor_revocation_append_only() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'Doctor revocation records are append only';
END;
$guard$;
CREATE TRIGGER doctor_revocation_evidence_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON doctor_revocation_evidence FOR EACH STATEMENT EXECUTE FUNCTION doctor_revocation_append_only();
CREATE TRIGGER doctor_revocation_receipts_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON doctor_revocation_receipts FOR EACH STATEMENT EXECUTE FUNCTION doctor_revocation_append_only();
`;
