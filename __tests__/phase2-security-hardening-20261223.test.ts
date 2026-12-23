import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stripPgSslQueryParams } from "../lib/db-tls";
import { sslFor } from "../lib/db";
import { deIdentifyMcpPayload, resolveMcpToolContext } from "../scripts/mcp-server";

const SAMPLE_PEM = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtestcertificatedata",
  "-----END CERTIFICATE-----",
].join("\n");

describe("M-10: PostgreSQL TLS sslmode stripping and CA preservation", () => {
  it("strips sslmode/ssl/sslrootcert/sslcert/sslkey from connection URL while keeping non-SSL params", () => {
    const raw =
      "postgresql://user:pass@db.example.com:5432/clinic?sslmode=require&sslrootcert=/tmp/ca.pem&application_name=mini&connect_timeout=10";
    const cleaned = stripPgSslQueryParams(raw);
    const parsed = new URL(cleaned);
    expect(parsed.searchParams.has("sslmode")).toBe(false);
    expect(parsed.searchParams.has("sslrootcert")).toBe(false);
    expect(parsed.searchParams.get("application_name")).toBe("mini");
    expect(parsed.searchParams.get("connect_timeout")).toBe("10");
  });

  it("preserves CA certificate array in sslFor when PGSSL_ROOT_CERT_PEM is configured", () => {
    const prev = process.env.PGSSL_ROOT_CERT_PEM;
    try {
      process.env.PGSSL_ROOT_CERT_PEM = SAMPLE_PEM;
      const ssl = sslFor("postgresql://user:pass@db.example.com:5432/clinic?sslmode=require");
      expect(ssl).not.toBe(false);
      if (ssl !== false) {
        expect(ssl.rejectUnauthorized).toBe(true);
        expect(Array.isArray(ssl.ca)).toBe(true);
        expect(ssl.ca?.[0]).toContain("BEGIN CERTIFICATE");
      }
    } finally {
      if (prev === undefined) delete process.env.PGSSL_ROOT_CERT_PEM;
      else process.env.PGSSL_ROOT_CERT_PEM = prev;
    }
  });
});

describe("M-12: MCP server fail-closed context and recursive PHI redaction", () => {
  it("fails closed when AQLAN_MCP_ROLE is unset instead of defaulting to admin", () => {
    expect(() => resolveMcpToolContext({ NODE_ENV: "test" })).toThrow(/AQLAN_MCP_ROLE/);
  });

  it("rejects invalid roles and missing user identity", () => {
    expect(() =>
      resolveMcpToolContext({
        NODE_ENV: "test",
        AQLAN_MCP_ROLE: "superadmin",
        AQLAN_MCP_USER_ID: "5",
        AQLAN_MCP_USERNAME: "ops",
      }),
    ).toThrow(/AQLAN_MCP_ROLE/);

    expect(() =>
      resolveMcpToolContext({
        NODE_ENV: "test",
        AQLAN_MCP_ROLE: "doctor",
        AQLAN_MCP_USERNAME: "dr.ali",
      }),
    ).toThrow(/AQLAN_MCP_USER_ID/);
  });

  it("derives conservative least-privilege capabilities for non-admin roles", () => {
    const ctx = resolveMcpToolContext({
      NODE_ENV: "test",
      AQLAN_MCP_ROLE: "doctor",
      AQLAN_MCP_USER_ID: "12",
      AQLAN_MCP_USERNAME: "dr.sara",
      AQLAN_MCP_DOCTOR_ID: "44",
    });
    expect(ctx.role).toBe("doctor");
    expect(ctx.doctorPartyId).toBe(44);
    expect(ctx.canViewAllPatients).toBe(false);
    expect(ctx.canViewClinicFinance).toBe(false);
    expect(ctx.canManageInventory).toBe(false);
  });

  it("recursively de-identifies strings inside structured _aqlanMetadata payloads", () => {
    const metadata = {
      cards: [{ title: "المريض: أحمد علي", phone: "777123456", note: "patient@example.com" }],
      table: {
        rows: [["P-1042", "هاتف: 777123456"]],
      },
      warnings: ["تواصل مع 777123456 أو mail@clinic.ye"],
      count: 3,
    };
    const sanitized = deIdentifyMcpPayload(metadata);
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("777123456");
    expect(serialized).not.toContain("patient@example.com");
    expect(serialized).not.toContain("mail@clinic.ye");
    expect(sanitized.count).toBe(3);
  });
});

describe("Private AI Inference container hardening", () => {
  it("runs as a dedicated non-root user in Dockerfile", () => {
    const dockerfile = fs.readFileSync(
      path.join(process.cwd(), "services/aqlan-ai-inference/Dockerfile"),
      "utf8",
    );
    expect(dockerfile).toMatch(/useradd\s+-r[\s\S]*aqlanai/);
    expect(dockerfile).toMatch(/\nUSER\s+aqlanai\b/);
  });

  it("verifies MODEL_SHA256 and fails closed without LOCAL_LLM_API_KEY in entrypoint.sh", () => {
    const entrypoint = fs.readFileSync(
      path.join(process.cwd(), "services/aqlan-ai-inference/entrypoint.sh"),
      "utf8",
    );
    expect(entrypoint).toContain("sha256sum -c -");
    expect(entrypoint).toContain("MODEL_SHA256");
    expect(entrypoint).toContain("LOCAL_LLM_API_KEY");
    expect(entrypoint).toContain("ALLOW_UNAUTHENTICATED_LOCAL_LLM");
  });
});
