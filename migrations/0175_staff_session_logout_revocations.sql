-- Store only a keyed digest of the signed staff session identity until expiry.
CREATE TABLE staff_session_logout_revocations (
  session_key TEXT PRIMARY KEY CHECK (session_key ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX staff_session_logout_revocations_expiry ON staff_session_logout_revocations(expires_at);
