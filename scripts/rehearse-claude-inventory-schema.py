#!/usr/bin/env python3
"""Offline M4 rehearsal. Requires both source commits, npm ci and a local Docker PG18 image."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time

STAGE = "c070427beaf946a564a6a38e9f16a81af2c9d7dd"
WORK = "e01d667f5291cc5f541435edc70e166df8cab7af"
FROZEN = "f31ddf1462dc8d5db3c321b08044f58464f9af0be4b3b1088222a45fb5ebe0da"
IMAGE = "postgres:18-alpine"
MANIFEST = "docs/inventory/proposals/migration-manifest-20261027.json"
FIXTURE = "__tests__/fixtures/staff-identity/frozen-0076.sql"
ROOT = Path(__file__).resolve().parent.parent
ORDERED_HISTORY = ["inventory_locations", "purchase_orders", "supplier_invoices", "inventory_command_bindings",
                   "inventory_command_retirements", "inventory_operations"]
GATED_RELATIONS = ["staff_authority_control", "staff_identity_state", "staff_identity_current",
                   "staff_authority_identity", "staff_execution_epochs", "inventory_supplier_intents",
                   "inventory_supplier_intent_rejections"]
OLD_READ = """import {ensureSchema, resetPoolForTesting, searchPatients, findUserByUsername} from './lib/db.ts';
await ensureSchema();
if(process.argv[1] === 'read') {
  const patients = await searchPatients('M4-TEST');
  const staff = await findUserByUsername('m4-actor');
  if(patients.length !== 1 || patients[0].patientNumber !== 'M4-TEST' || patients[0].fullName !== 'Synthetic M4 patient'
     || staff?.role !== 'reception' || !staff.isActive) throw Error("Stage patient or staff read mismatch");
}
await resetPoolForTesting();
"""
REGISTRY = """SELECT jsonb_agg(to_jsonb(s) ORDER BY version) FROM schema_migrations s"""
CHECK_CLAIMS = """SELECT count(*) FROM (
 (SELECT * FROM inventory_supplier_number_sources EXCEPT SELECT * FROM supplier_invoice_number_claims)
 UNION ALL (SELECT * FROM supplier_invoice_number_claims EXCEPT SELECT * FROM inventory_supplier_number_sources)
) AS differences"""


def run(args, *, data=None, cwd=ROOT, env=None):
    completed = subprocess.run(args, input=data, cwd=cwd, env=env, capture_output=True, check=False)
    if completed.returncode:
        raise RuntimeError(f"{args[0]} exited {completed.returncode}: {completed.stderr.decode()[-2000:]}")
    return completed.stdout


def git_source(revision, path):
    return run(["git", "show", f"{revision}:{path}"])


def digest(content):
    return hashlib.sha256(content).hexdigest()


def equal(observed, expected, message):
    if expected != observed:
        raise RuntimeError(f"{message}: expected {expected!r}; observed {observed!r}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-profile", action="store_true",
                        help="use the published historical Stage migration profile alongside its normal registry")
    args = parser.parse_args()
    manifest = json.loads(git_source(WORK, MANIFEST))
    base = manifest["proposals_in_dependency_order"][:4]
    companion = manifest["in_progress_supplier_finance_companion"]
    steps = [*base[:3], companion, base[3]]
    frozen = git_source(WORK, FIXTURE)
    equal(digest(frozen), FROZEN, "frozen 0076 digest")
    equal((ROOT / "package-lock.json").read_bytes(), git_source(STAGE, "package-lock.json"), "Stage dependency lock")
    for step in base[:2]:
        equal(git_source(STAGE, step["source"]), git_source(WORK, step["source"]), "shared proposal bytes")
    name = "aqlan-m4-" + secrets.token_hex(6)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    with tempfile.TemporaryDirectory(prefix="aqlan-m4-", dir="/tmp") as tmp:
        folder = Path(tmp)
        source = folder / "stage"
        source.mkdir()
        archive = folder / "stage.tar"
        run(["git", "archive", "-o", str(archive), STAGE, "lib", "migrations", "scripts", "tsconfig.json",
             "package-lock.json", "package.json"])
        run(["tar", "-xf", str(archive), "-C", str(source)])
        (source / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        expected_versions = {p.name[:4] for p in (source / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql")}
        if args.archive_profile:
            profile = json.loads((source / "migrations/stage-recovery/manifest.json").read_bytes())
            expected_versions.update(name[:4] for name in profile)
        equal(expected_versions & {"0076","0083","0084","0085","0086"}, set(), "reserved versions in Stage registry")
        diagnostics = source / "work-diagnostics"
        diagnostics.mkdir()
        for module in ["legacy-staff-schema.mjs", "staff-identity-substrate-probe.mjs",
                       "staff-identity-substrate-schema.mjs", "staff-identity-substrate-catalogue.mjs"]:
            (diagnostics / module).write_bytes(git_source(WORK, "lib/" + module))
        (diagnostics / "frozen.sql").write_bytes(frozen)
        equal((source / "lib/staff-operation-runtime.ts").exists(), False, "WORK command runtime in Stage")
        parallel = git_source(WORK, "lib/staff-authority-schema-proposal.ts")
        for marker in [b"staff_authority_identity", b"staff_execution_epochs", b"users ADD COLUMN IF NOT EXISTS staff_subject_id"]:
            if marker not in parallel:
                raise RuntimeError("parallel-proposal provenance mismatch")
        ddl = []
        for step in steps:
            path, export = step["source"], step["schema_export"]
            module = source / Path(path).name
            module.write_bytes(git_source(WORK, path))
            sql = run(["node", "--import", "tsx", "-e", "process.stdout.write(require(process.argv[1])[process.argv[2]])",
                       str(module), export], cwd=source).decode()
            ddl.append(sql)
            print(export, digest(sql.encode()))
        # Every DB call targets an ephemeral, locally created cluster. No ambient DB or owner credentials are used.
        image_id = run(["docker", "image", "inspect", IMAGE, "--format", "{{.Id}}"]).decode().strip()
        run(["docker","run","-d","--rm","--name",name,"--network","host","--tmpfs","/var/lib/postgresql",
             "-e","POSTGRES_HOST_AUTH_METHOD=trust","--entrypoint","sleep",image_id,"infinity"])
        try:
            run(["docker","exec","-d",name,"docker-entrypoint.sh","postgres","-c","listen_addresses=127.0.0.1",
                 "-c","unix_socket_directories=/var/run/postgresql","-p",port])
            def pg(program, *args, data=None):
                return run(["docker","exec","-i",name,program,"-U","postgres","-h","127.0.0.1","-p",port,*args],data=data)
            def wait_db():
                deadline = time.monotonic() + 40
                while time.monotonic() < deadline:
                    try:
                        pg("pg_isready", "-d", "postgres")
                        return
                    except RuntimeError:
                        time.sleep(.2)
                raise RuntimeError("temporary PG unavailable")
            def query(db, sql):
                return pg("psql","-X","-qAt","-v","ON_ERROR_STOP=1","-d",db,data=sql.encode()).decode().strip()
            def stage_node(db, args):
                env = {"PATH":os.environ["PATH"],"TZ":"UTC","NODE_ENV":"test","DATABASE_ENVIRONMENT":"test",
                       "SKIP_SEED":"true","USE_LOCAL_DB":"false","DATABASE_URL":f"postgresql://postgres@127.0.0.1:{port}/{db}?sslmode=disable"}
                return run(["node","--import","tsx",*args],cwd=source,env=env)
            def old_start(db, mode):
                stage_node(db,["--input-type=module","-e",OLD_READ,mode])
            def build_props(db):
                for sql in ddl:
                    query(db, "BEGIN;\n" + sql + "\nCOMMIT;")
            def reconcile_archive_triggers(db):
                sql = (ROOT / "schema/inventory-archive-trigger-path.sql").read_text()
                query(db, "BEGIN;\n" + sql + "\nCOMMIT;")
            def snapshot(db, tables):
                return {table: digest(query(db,f"SELECT to_jsonb(t) FROM {table} t ORDER BY to_jsonb(t)::text COLLATE \"C\"").encode())
                        for table in tables}
            def absent(db):
                names = ",".join("'" + n + "'" for n in GATED_RELATIONS)
                equal(query(db,f"SELECT count(*) FROM unnest(ARRAY[{names}]) t WHERE to_regclass(t) IS NOT NULL"),
                      "0","uninstalled authority/transport")
            def elapsed(label,start):
                print(f"{label}: {time.monotonic()-start:.2f}s",flush=True)
            wait_db()
            version = query("postgres","SHOW server_version_num")
            equal(version[:2], "18", "Postgres major")
            print("PostgreSQL", version, image_id)
            stage, restored, rollback = "aqlan_stage_recovery_m4_source", "m4_replay", "m4_return"
            for db in [stage, restored, rollback]:
                pg("createdb", db)
            began = time.monotonic()
            if args.archive_profile:
                stage_node(stage, ["--input-type=module", "-e", """
                  import {getPool, resetPoolForTesting} from './lib/db.ts';
                  import {migrate} from './lib/migrations.ts';
                  import {loadStageRecoveryMigrations, assertStageRecoveryTarget} from './lib/restore/stage-recovery-profile.ts';
                  const url = new URL(process.env.DATABASE_URL); url.search = '';
                  assertStageRecoveryTarget(url.toString(), false);
                  const {readFileSync} = await import('node:fs');
                  const fixture = JSON.parse(readFileSync('migrations/stage-recovery/manifest.json','utf8'));
                  const registry = Object.entries(fixture).map(([name,hash]) =>
                    `INSERT INTO schema_migrations ("version", "name", "checksum", "applied_at", "adopted") VALUES ('${name.slice(0,4)}', '${name.slice(5,-4)}', '${hash}', '2026-12-02T00:00:00.000Z', FALSE);`);
                  const files = await loadStageRecoveryMigrations(registry);
                  const result = await migrate(getPool(), {apply:true, files});
                  if (result.appliedVersions.length !== files.length) throw Error("Incomplete Stage profile");
                  await resetPoolForTesting();
                """])
            else:
                stage_node(stage, ["scripts/db-migrate.ts","--apply"])
            old_start(stage, "setup")
            query(stage, """INSERT INTO users(username,display_name,role,password_hash) VALUES ('m4-actor','Synthetic M4','reception','synthetic');
              INSERT INTO patients(patient_number,full_name) VALUES ('M4-TEST','Synthetic M4 patient');
              INSERT INTO parties(name,kind) VALUES ('Synthetic M4 supplier','supplier');
              INSERT INTO payables(party_id,description,amount_minor,currency,base_amount_minor,created_by)
                SELECT id,'Synthetic legacy payable',150,'YER',150,'m4-actor' FROM parties WHERE name='Synthetic M4 supplier';
              INSERT INTO payable_adjustments(payable_id,delta_minor,reason,created_by)
                SELECT id,12,'Synthetic legacy adjustment','m4-actor' FROM payables WHERE description='Synthetic legacy payable';
              INSERT INTO inventory_items(name,created_by) VALUES('Synthetic M4 stock','m4-actor');
              INSERT INTO inventory_movements(item_id,kind,qty,created_by)
                SELECT id,'in',3,'m4-actor' FROM inventory_items WHERE name='Synthetic M4 stock';""")
            registry = query(stage,REGISTRY)
            registered = {row["version"] for row in json.loads(registry)}
            equal(registered,expected_versions,"actual published registry")
            baseline = snapshot(stage,["users","parties","patients","payables","payable_adjustments","inventory_items","inventory_movements"])
            absent(stage)
            pg("pg_dump","-Fc","-f","/tmp/stage.dump",stage)
            elapsed("Published initialization and fallback backup",began)
            # Review the exact frozen evidence inside an aborting transaction. No issuer, seal or binding is run.
            stage_node(stage, ["--input-type=module", "-e", """
              import assert from 'node:assert/strict';
              import {readFileSync} from 'node:fs';
              import pg from 'pg';
              import {readStaffEntryMode} from './work-diagnostics/legacy-staff-schema.mjs';
              import {inspectStaffIdentitySubstrate} from './work-diagnostics/staff-identity-substrate-probe.mjs';
              const db = new pg.Client({connectionString:process.env.DATABASE_URL});
              await db.connect();
              try {
                assert.equal(await readStaffEntryMode(db), 'legacy');
                await db.query('BEGIN');
                await db.query(readFileSync('work-diagnostics/frozen.sql','utf8'));
                assert.deepEqual((await db.query('SELECT state,owner_user_id,pending_owner_user_id FROM staff_authority_control')).rows,
                  [{state:'unbound',owner_user_id:null,pending_owner_user_id:null}]);
                assert.equal((await db.query("SELECT bool_and(authorization_mode='legacy') AS ok FROM users")).rows[0].ok,true);
                assert.equal(await readStaffEntryMode(db),'canonical');
                await assert.rejects(inspectStaffIdentitySubstrate(db), /STAFF_IDENTITY_SCHEMA_DRIFT/);
                // The competing installer declares precisely this footprint. A marker suffices to prove refusal.
                await db.query('CREATE TABLE staff_execution_epochs(id uuid)');
                await assert.rejects(inspectStaffIdentitySubstrate(db), /STAFF_IDENTITY_PARALLEL_SCHEMA_REFUSED/);
              } finally { await db.query('ROLLBACK'); await db.end(); }
            """])
            absent(stage)
            # A clean-stage apply of custody without procurement must leave no first table.
            try:
                query(stage,"BEGIN;\n"+ddl[1]+"\nCOMMIT;")
            except RuntimeError as error:
                if 'relation "inventory_locations" does not exist' not in str(error):
                    raise
            else:
                raise RuntimeError("missing procurement prerequisite accepted")
            equal(query(stage,"SELECT to_regclass('inventory_transfers') IS NULL"),"t","atomic failure")
            began = time.monotonic()
            for sql in ddl[:3]:
                query(stage,"BEGIN;\n"+sql+"\nCOMMIT;")
            # Historical supplier number before the optional backfill.
            query(stage,"""INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES ('m4-store','test','Synthetic','store');
              INSERT INTO purchase_orders(id,branch_key,supplier_party_id,document,created_by)
              SELECT '00000000-0000-4000-8000-000000000001','test',p.id,'{}',u.id FROM parties p,users u
               WHERE p.name='Synthetic M4 supplier' AND u.username='m4-actor';
              INSERT INTO supplier_invoices(id,order_id,supplier_party_id,duplicate_key,document,match_plan,created_by)
              SELECT '00000000-0000-4000-8000-000000000002',o.id,o.supplier_party_id,'m4-supplier-number',
              '{"version":1,"invoiceNumber":"SYNTHETIC-M4"}','{"duplicateKey":"m4-supplier-number"}',o.created_by FROM purchase_orders o;""")
            for sql in ddl[3:]:
                query(stage,"BEGIN;\n"+sql+"\nCOMMIT;")
            query(stage,"""INSERT INTO inventory_command_bindings(scope,actor_id,operation_key,payload_hash,realm_id,subject_id,username,management)
                 SELECT 'fixture',id,k,repeat('a',64),'synthetic-source-realm','synthetic-source-subject',username,false
                 FROM users CROSS JOIN unnest(ARRAY['pending','retired','completed']) k WHERE username='m4-actor';
               INSERT INTO inventory_command_retirements(scope,actor_id,operation_key,payload_hash,reason)
                 SELECT scope,actor_id,operation_key,payload_hash,'synthetic fixture' FROM inventory_command_bindings WHERE operation_key='retired';
               INSERT INTO inventory_operations(scope,actor_id,operation_key,payload_hash,result)
                 SELECT scope,actor_id,operation_key,payload_hash,'{"accepted":true}' FROM inventory_command_bindings WHERE operation_key='completed';""")
            equal(query(stage,CHECK_CLAIMS),"0","two-way exact number backfill")
            equal(query(stage,"SELECT count(*) FROM supplier_invoice_number_claims"),"1","non-empty backfill")
            expected = [t for step in steps for t in step.get("tables",[])+step.get("views",[])]
            all_relations = ",".join("'"+t+"'" for t in expected)
            equal(query(stage,f"SELECT count(*) FROM unnest(ARRAY[{all_relations}]) n WHERE to_regclass(n) IS NOT NULL"),
                  str(len(expected)),"all manifest relations")
            print(f"Published registry rows {len(registered)}, proposal relations {len(expected)}")
            business = snapshot(stage,ORDERED_HISTORY+["supplier_invoice_number_claims"])
            build_props(stage)
            equal(snapshot(stage,ORDERED_HISTORY+["supplier_invoice_number_claims"]),business,"idempotent DDL")
            equal(query(stage,"""BEGIN;
              UPDATE payables SET description='Synthetic unlinked legacy edit' WHERE description='Synthetic legacy payable';
              INSERT INTO payable_adjustments(payable_id,delta_minor,reason,created_by)
                 SELECT id,4,'Synthetic compatibility adjustment','m4-actor' FROM payables WHERE description='Synthetic unlinked legacy edit';
              SET CONSTRAINTS ALL IMMEDIATE;
              SELECT count(*) FROM payable_adjustments WHERE reason='Synthetic compatibility adjustment'; ROLLBACK;"""),
                  "1","legacy unlinked payable guard compatibility")
            equal(snapshot(stage,baseline),baseline,"legacy rows after second apply")
            equal(query(stage,REGISTRY),registry,"registered history after proposals")
            absent(stage)
            elapsed("Opt-in DDL, backfill and second apply",began)
            began = time.monotonic()
            before_restart = query(stage,"SELECT pg_postmaster_start_time()")
            run(["docker","exec","-u","postgres",name,"sh","-c",
                 'pg_ctl -D "$PGDATA" -m fast -l /var/lib/postgresql/rehearsal-server.log restart'])
            wait_db()
            if query(stage,"SELECT pg_postmaster_start_time()") == before_restart:
                raise RuntimeError("Postgres failed to restart")
            old_start(stage,"read")
            equal(snapshot(stage,ORDERED_HISTORY+["supplier_invoice_number_claims"]),business,"old runtime on upgraded schema")
            equal(snapshot(stage,baseline),baseline,"Stage records on restart")
            elapsed("Restart PostgreSQL and published application runtime",began)
            began = time.monotonic()
            for db in [restored,rollback]:
                pg("pg_restore","--exit-on-error","-d",db,"/tmp/stage.dump")
            build_props(restored)
            # Preserve the exact native dump (including its empty search_path) for each history table.
            # Derived official-number claims are deliberately rebuilt by their original triggers.
            # First prove the historical failure, then install the separate forward reconciliation.
            raw_tables = {table: pg("pg_dump", "--no-owner", "--no-privileges", "--data-only",
                                    "--column-inserts", "-t", "public." + table, stage) for table in ORDERED_HISTORY}
            reconciled = False
            for table in ORDERED_HISTORY:
                raw = raw_tables[table]
                restore_args = ["psql", "-X", "-q", "--single-transaction", "-v", "ON_ERROR_STOP=1", "-d", restored]
                if table == "supplier_invoices":
                    try:
                        pg(*restore_args, data=raw)
                    except RuntimeError as error:
                        if 'relation "supplier_invoice_number_claims" does not exist' not in str(error):
                            raise
                    else:
                        raise RuntimeError("Unreconciled historical trigger unexpectedly accepted the dump")
                    equal(query(restored, "SELECT count(*) FROM supplier_invoices"), "0", "atomic historical refusal")
                    reconcile_archive_triggers(restored)
                    reconcile_archive_triggers(restored)
                    reconciled = True
                pg(*restore_args, data=raw)
            equal(reconciled, True, "native replay passed after the reconciliation")
            equal(snapshot(restored,ORDERED_HISTORY+["supplier_invoice_number_claims"]),business,"restored rows and derived registry")
            equal(query(restored,CHECK_CLAIMS),"0","two-way exact restored number claims")
            for db in [restored,rollback]:
                old_start(db,"read")
                equal(snapshot(db,baseline),baseline,"restored old business")
                equal(query(db,REGISTRY),registry,"restored exact migration registry")
                absent(db)
            for table in expected:
                equal(query(rollback,f"SELECT to_regclass('{table}') IS NULL"),"t","rollback schema")
            elapsed("Two restores, ordered replay and old runtime verification",began)
            print("PASS: direct proposal dependencies, rollback-only frozen identity, raw pg_dump replay after additive trigger reconciliation, restart and return to Stage.")
        finally:
            run(["docker","rm","-f",name])


if __name__ == "__main__":
    main()
