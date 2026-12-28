#!/bin/sh
# Isolated synthetic PostgreSQL 18 authority backup/restore rehearsal.
# This script never accepts a database URL or a production archive.
set -eu

if [ "$(id -u)" -eq 0 ]; then
  printf '%s\n' 'Run this synthetic drill as an unprivileged OS user.' >&2
  exit 1
fi

if [ "${PG_BIN_DIR:-}" ]; then
  PATH="$PG_BIN_DIR:$PATH"
  export PATH
fi
for cmd in initdb pg_ctl psql pg_dump pg_restore sha256sum; do
  command -v "$cmd" >/dev/null || { printf 'Missing %s\n' "$cmd" >&2; exit 1; }
done
case "$(pg_dump --version)" in
  *" 18."*) : ;;
  *) printf '%s\n' 'PostgreSQL 18 tools required.' >&2; exit 1 ;;
esac

# Prevent inherited connection settings from diverting any of the explicit
# loopback connections below. Only newly initialized test clusters are used.
unset DATABASE_URL TEST_DATABASE_URL OWNER_PROOF_ISSUER_URL OWNER_PROOF_REDEEMER_URL
unset PGSERVICE PGSERVICEFILE PGSYSCONFDIR PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER
unset PGPASSWORD PGPASSFILE PGSSLMODE PGOPTIONS PGTARGETSESSIONATTRS PGREQUIREAUTH
unset PGSSLROOTCERT PGSSLCERT PGSSLKEY PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION

schema=$(CDPATH= cd -- "$(dirname -- "$0")/../schema" && pwd)/owner-proof-authority.sql
root=$(mktemp -d "${TMPDIR:-/tmp}/aqlan-proof-recovery.XXXXXX")
cleanup() {
  for cluster in src dst; do
    if [ -f "$root/$cluster/postmaster.pid" ]; then
      pg_ctl -D "$root/$cluster" -m fast -w stop >/dev/null 2>&1 || true
    fi
  done
  # Only the two newly allocated synthetic clusters and their test dump.
  rm -rf -- "$root"
}
trap cleanup EXIT HUP INT TERM

initdb -D "$root/src" -A trust -U qa_super --no-locale >/dev/null
initdb -D "$root/dst" -A trust -U qa_super --no-locale >/dev/null
# Bind only to loopback; these databases contain no clinic records or secrets.
pg_ctl -D "$root/src" -l "$root/src.log" -o "-h 127.0.0.1 -k '' -p 55491" -w start >/dev/null
pg_ctl -D "$root/dst" -l "$root/dst.log" -o "-h 127.0.0.1 -k '' -p 55492" -w start >/dev/null
src='host=127.0.0.1 port=55491 user=qa_super dbname=postgres sslmode=disable'
dst='host=127.0.0.1 port=55492 user=qa_super dbname=postgres sslmode=disable'

sql() { psql --no-psqlrc -qAt -v ON_ERROR_STOP=1 "$@"; }
assert_equal() {
  name=$1
  expected=$2
  actual=$3
  if [ "$actual" != "$expected" ]; then
    printf 'FAIL %s: expected %s, got %s\n' "$name" "$expected" "$actual" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$name"
}

assert_equal source_pg18 18 "$(sql "$src" -c 'SELECT current_setting('\''server_version_num'\'')::integer / 10000')"
assert_equal target_pg18 18 "$(sql "$dst" -c 'SELECT current_setting('\''server_version_num'\'')::integer / 10000')"
sql "$src" -f "$schema"
sql "$src" <<'SQL'
CREATE ROLE qa_issuer LOGIN IN ROLE proof_issuer;
CREATE ROLE qa_redeemer LOGIN IN ROLE proof_redeemer;
SQL
assert_equal issue t "$(sql "$src" -c "SET SESSION AUTHORIZATION qa_issuer; SELECT owner_proof.issue('qa-clinic','qa-synthetic',42,'qa_v1',sha256(decode(repeat('ab',32),'hex')),60);")"
assert_equal redeem t "$(sql "$src" -c "SET SESSION AUTHORIZATION qa_redeemer; SELECT owner_proof.redeem('qa-clinic','qa-synthetic',42,'qa_v1',decode(repeat('ab',32),'hex'));")"

pg_dump --dbname="$src" --format=custom --file="$root/proof.dump" --schema=owner_proof
sha256sum "$root/proof.dump" | cut -d ' ' -f 1 | awk '{print "Synthetic dump SHA-256: " $1}'
# Roles are cluster objects, so a per-database pg_dump does NOT contain them.
# Restore the three NOLOGIN group definitions and limited test logins separately.
sql "$dst" <<'SQL'
CREATE ROLE proof_issuer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE proof_redeemer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE proof_custodian NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE qa_issuer LOGIN IN ROLE proof_issuer;
CREATE ROLE qa_redeemer LOGIN IN ROLE proof_redeemer;
CREATE ROLE qa_outsider LOGIN;
SQL
pg_restore --exit-on-error --dbname="$dst" "$root/proof.dump"

assert_equal authority_tables 3 "$(sql "$dst" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='owner_proof' AND table_type='BASE TABLE'")"
assert_equal audit_history 'issue:qa_issuer,redeem:qa_redeemer' "$(sql "$dst" -c "SELECT string_agg(event || ':' || actor_principal, ',' ORDER BY id) FROM owner_proof.audit")"
assert_equal retained_digest 1 "$(sql "$dst" -c 'SELECT count(*) FROM owner_proof.used_digests')"
assert_equal redeemer_table_read f "$(sql "$dst" -c "SELECT has_table_privilege('qa_redeemer','owner_proof.scopes','SELECT')")"
assert_equal issuer_table_read f "$(sql "$dst" -c "SELECT has_table_privilege('qa_issuer','owner_proof.scopes','SELECT')")"
assert_equal redeemer_cannot_issue f "$(sql "$dst" -c "SELECT has_function_privilege('qa_redeemer','owner_proof.issue(text,text,integer,text,bytea,integer)','EXECUTE')")"
assert_equal issuer_cannot_redeem f "$(sql "$dst" -c "SELECT has_function_privilege('qa_issuer','owner_proof.redeem(text,text,integer,text,bytea)','EXECUTE')")"
assert_equal outsider_no_schema f "$(sql "$dst" -c "SELECT has_schema_privilege('qa_outsider','owner_proof','USAGE')")"
assert_equal outsider_cannot_redeem f "$(sql "$dst" -c "SELECT has_function_privilege('qa_outsider','owner_proof.redeem(text,text,integer,text,bytea)','EXECUTE')")"
assert_equal redeemer_no_audit_write f "$(sql "$dst" -c "SELECT has_table_privilege('qa_redeemer','owner_proof.audit','INSERT')")"
assert_equal issuer_no_audit_write f "$(sql "$dst" -c "SELECT has_table_privilege('qa_issuer','owner_proof.audit','INSERT')")"
assert_equal schema_owner proof_custodian "$(sql "$dst" -c "SELECT nspowner::regrole FROM pg_namespace WHERE nspname='owner_proof'")"
assert_equal restored_binding 1 "$(sql "$dst" -c "SET SESSION AUTHORIZATION qa_redeemer; SELECT owner_proof.current_binding('qa-clinic','qa-synthetic',42,'qa_v1')")"
assert_equal replay_rejected f "$(sql "$dst" -c "SET SESSION AUTHORIZATION qa_redeemer; SELECT owner_proof.redeem('qa-clinic','qa-synthetic',42,'qa_v1',decode(repeat('ab',32),'hex'))")"
assert_equal revocation t "$(sql "$dst" -c "SET SESSION AUTHORIZATION qa_issuer; SELECT owner_proof.revoke_binding('qa-clinic','qa-synthetic')")"
assert_equal retired_digest_not_reissued f "$(sql "$dst" -c "SET SESSION AUTHORIZATION qa_issuer; SELECT owner_proof.issue('qa-clinic','qa-synthetic',42,'qa_v1',sha256(decode(repeat('ab',32),'hex')),60)")"
assert_equal revocation_verified t "$(sql "$dst" -c "SET SESSION AUTHORIZATION qa_redeemer; SELECT owner_proof.current_binding('qa-clinic','qa-synthetic',42,'qa_v1') IS NULL")"
assert_equal post_restore_audit 'issue:qa_issuer,redeem:qa_redeemer,revoke:qa_issuer' "$(sql "$dst" -c "SELECT string_agg(event || ':' || actor_principal, ',' ORDER BY id) FROM owner_proof.audit")"
printf '%s\n' 'PASS synthetic independent owner-proof recovery (22 assertions)'
