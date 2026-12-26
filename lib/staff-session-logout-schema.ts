import { checksumOf, type MigrationFile } from "./migration-files";

export const STAFF_SESSION_LOGOUT_REVOCATIONS_SQL = `-- Store only a keyed digest of the signed staff session identity until expiry.
CREATE TABLE staff_session_logout_revocations (
  session_key TEXT PRIMARY KEY CHECK (session_key ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX staff_session_logout_revocations_expiry ON staff_session_logout_revocations(expires_at);
`;

export const STAFF_SESSION_LOGOUT_REVOCATIONS_MIGRATION: MigrationFile = {
  version: "0175",
  name: "staff_session_logout_revocations",
  filename: "0175_staff_session_logout_revocations.sql",
  sql: STAFF_SESSION_LOGOUT_REVOCATIONS_SQL,
  checksum: checksumOf(STAFF_SESSION_LOGOUT_REVOCATIONS_SQL),
};
