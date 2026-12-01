import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildDblinkBridgeSql,
  isValidPgRoleIdentifier,
  quotePgIdent,
  sslConfigFor,
} from "../scripts/numbering-authority.mjs";

const CLI_PATH = fileURLToPath(new URL("../scripts/numbering-authority.mjs", import.meta.url));

describe("numbering-authority PostgreSQL role & CLI contract", () => {
  it("accepts valid short PostgreSQL roles including 2-character `ci` and 1-character roles up to 63 bytes", () => {
    expect(isValidPgRoleIdentifier("ci")).toBe(true);
    expect(isValidPgRoleIdentifier("a")).toBe(true);
    expect(isValidPgRoleIdentifier("_x")).toBe(true);
    expect(isValidPgRoleIdentifier("postgres")).toBe(true);
    expect(isValidPgRoleIdentifier("a".repeat(63))).toBe(true);

    expect(quotePgIdent("ci")).toBe('"ci"');
    expect(quotePgIdent("recovery_app")).toBe('"recovery_app"');
  });

  it("rejects empty, oversized, reserved, pg_-prefixed, uppercase, or injection-shaped role identifiers", () => {
    for (const invalid of [
      "",
      "a".repeat(64),
      "public",
      "none",
      "current_user",
      "session_user",
      "current_role",
      "user",
      "pg_admin",
      "pg_monitor",
      "CI",
      "9starts_with_digit",
      "role-with-dash",
      "role;drop",
      'role"quote',
    ]) {
      expect(isValidPgRoleIdentifier(invalid)).toBe(false);
      expect(() => quotePgIdent(invalid)).toThrow();
    }
  });

  it("routes all dblink queries through locked-down numbering_transport.call_ledger", () => {
    const sql = buildDblinkBridgeSql({
      host: "127.0.0.1",
      port: "5432",
      database: "aqlan_b1_num_test",
      lineage: "synthetic_lineage_0001",
      generation: "synthetic_generation_0001",
    });
    expect(sql).toContain("CREATE OR REPLACE FUNCTION numbering_transport.call_ledger");
    expect(sql).toContain("REVOKE ALL ON FUNCTION numbering_transport.call_ledger(text) FROM PUBLIC, recovery_app;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION numbering_transport.call_ledger(text) TO recovery_numbering_bridge;");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION numbering_bridge.committed_consumed(requested_prefix text)");
    expect(sql).toContain("LEAST(last_consumed, numbering_bridge.committed_consumed('P'))");
  });

  it("accepts 2-character role flags (`ci` / `op`) past CLI validation and blocks non-loopback or production markers before I/O", () => {
    const nonLoopback = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "install-clinic-bridge",
        "--clinic-url",
        "postgresql://ci:ci@remote.example.invalid:5432/clinic?sslmode=disable",
        "--reserver-url",
        "postgresql://rs:pw@127.0.0.1:5432/auth?sslmode=disable",
        "--lineage",
        "synthetic_lineage_0001",
        "--generation",
        "synthetic_generation_0001",
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH, NODE_ENV: "test" }, timeout: 5000 },
    );
    expect(nonLoopback.status).toBe(1);
    expect(nonLoopback.stderr).toContain("Loopback");

    const prodBlocked = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "provision-local",
        "--bootstrap-url",
        "postgresql://ci:ci@127.0.0.1:1/auth?sslmode=disable",
        "--lineage",
        "synthetic_lineage_0001",
        "--generation",
        "synthetic_generation_0001",
        "--operator-role",
        "ci",
        "--reserver-role",
        "rs",
      ],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH, NODE_ENV: "test", DATABASE_ENVIRONMENT: "production" },
        timeout: 5000,
      },
    );
    expect(prodBlocked.status).toBe(1);
    expect(prodBlocked.stderr).toContain("رفض أمان");
  });

  it("supports allow-listed dblink sslmode options and rejects unsafe or invalid sslmode values", () => {
    const withSsl = buildDblinkBridgeSql({
      host: "pg-auth.example.internal",
      port: "5432",
      database: "authority",
      lineage: "synthetic_lineage_0001",
      generation: "synthetic_generation_0001",
      sslmode: "verify-full",
    });
    expect(withSsl).toContain("sslmode 'verify-full'");

    expect(() =>
      buildDblinkBridgeSql({
        host: "127.0.0.1",
        port: "5432",
        database: "authority",
        lineage: "synthetic_lineage_0001",
        generation: "synthetic_generation_0001",
        // @ts-expect-error testing runtime rejection of untrusted sslmode
        sslmode: "require' --inject",
      }),
    ).toThrow(/sslmode|TLS/);
  });

  it("matches production TLS verification policy in sslConfigFor and validates verify-prereqs flags", () => {
    const samplePem = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----";
    expect(sslConfigFor("postgresql://op:pw@127.0.0.1:5432/auth?sslmode=disable")).toBe(false);
    expect(
      sslConfigFor("postgresql://op:pw@remote.example.internal:5432/auth?sslmode=verify-full", {
        PGSSL_ROOT_CERT_PEM: samplePem,
      }),
    ).toEqual({ rejectUnauthorized: true, ca: [`${samplePem}\n`] });

    expect(() =>
      sslConfigFor("postgresql://op:pw@remote.example.internal:5432/auth?sslmode=verify-full", {}),
    ).toThrow(/PGSSL_ROOT_CERT/);
    expect(() =>
      sslConfigFor("postgresql://op:pw@remote.example.internal:5432/auth?sslmode=require", {
        PGSSL_ROOT_CERT_PEM: "not-a-valid-pem",
      }),
    ).toThrow(/PEM/);
    expect(() =>
      sslConfigFor("postgresql://op:pw@remote.example.internal:5432/auth?sslmode=disable", {
        DATABASE_ENVIRONMENT: "production",
      }),
    ).toThrow(/TLS/);

    const missingPrereqsArgs = spawnSync(process.execPath, [CLI_PATH, "verify-prereqs"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, NODE_ENV: "test" },
      timeout: 5000,
    });
    expect(missingPrereqsArgs.status).toBe(1);
    expect(missingPrereqsArgs.stderr).toContain("--clinic-url");
  });
});
