import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { clinicalCapabilityOf } from "@/lib/clinical-identity";
import {
  ADMIN_PERMISSIONS,
  DEFAULT_DOCTOR_PERMISSIONS,
  parseDoctorPermissions,
  RECEPTION_PERMISSIONS,
} from "@/lib/doctor-permissions";
import {
  OWNER_EXCLUSIVE_OPERATIONS_LIST,
  formatOwnerEnrollmentTarget,
  isValidOwnerCredentialVersion,
  isValidOwnerScopeSlug,
  normalizeOwnerEnrollmentCode,
  parseOwnerEnrollmentTarget,
} from "@/lib/owner-identity-contract";
import { OWNER_ONLY_OPERATIONS } from "@/lib/staff-capability-catalogue";
import { sslForProofUrl } from "@/lib/owner-proof-runtime";
import { sslConfigFor as ownerCliSslConfigFor } from "../scripts/owner-proof-authority.mjs";

describe("owner-identity-contract", () => {
  it("validates clinic and environment scope slugs strictly", () => {
    expect(isValidOwnerScopeSlug("aqlan-center-mini")).toBe(true);
    expect(isValidOwnerScopeSlug("staging_2026.1")).toBe(true);
    expect(isValidOwnerScopeSlug("")).toBe(false);
    expect(isValidOwnerScopeSlug("-leading-dash")).toBe(false);
    expect(isValidOwnerScopeSlug("clinic:colon")).toBe(false);
    expect(isValidOwnerScopeSlug("عيادة")).toBe(false);
    expect(isValidOwnerScopeSlug("a".repeat(65))).toBe(false);
  });

  it("validates credential version tokens strictly", () => {
    expect(isValidOwnerCredentialVersion("abcDEF0123_-xyz")).toBe(true);
    expect(isValidOwnerCredentialVersion("")).toBe(false);
    expect(isValidOwnerCredentialVersion("has:colon")).toBe(false);
    expect(isValidOwnerCredentialVersion("has space")).toBe(false);
    expect(isValidOwnerCredentialVersion("x".repeat(129))).toBe(false);
  });

  it("normalizes 256-bit hex codes and rejects malformed or short inputs without echoing secrets", () => {
    const raw = randomBytes(32).toString("hex").toUpperCase();
    expect(normalizeOwnerEnrollmentCode(`  ${raw}\n`)).toBe(raw.toLowerCase());
    expect(normalizeOwnerEnrollmentCode("abcd")).toBeNull();
    expect(normalizeOwnerEnrollmentCode("g".repeat(64))).toBeNull();
    expect(normalizeOwnerEnrollmentCode(null)).toBeNull();
    expect(normalizeOwnerEnrollmentCode(12345)).toBeNull();
  });

  it("round-trips enrollment target descriptors and rejects tampered descriptors", () => {
    const credentialVersion = createHash("sha256")
      .update("synthetic-cred")
      .digest("base64url");
    const descriptor = formatOwnerEnrollmentTarget({
      clinic: "aqlan-center-mini",
      environment: "rehearsal",
      accountId: 42,
      credentialVersion,
    });
    expect(parseOwnerEnrollmentTarget(descriptor)).toEqual({
      clinic: "aqlan-center-mini",
      environment: "rehearsal",
      accountId: 42,
      credentialVersion,
    });

    expect(parseOwnerEnrollmentTarget("aqlan-owner-target:v1:c:e:0:abc")).toBeNull();
    expect(parseOwnerEnrollmentTarget("aqlan-owner-target:v1:c:e:-5:abc")).toBeNull();
    expect(parseOwnerEnrollmentTarget("aqlan-owner-target:v1:c:e:42:bad:extra")).toBeNull();
    expect(parseOwnerEnrollmentTarget("wrong-prefix:c:e:42:abc")).toBeNull();
  });

  it("maps every canonical owner-only operation to an Arabic label", () => {
    expect(OWNER_EXCLUSIVE_OPERATIONS_LIST.map((item) => item.key)).toEqual([
      ...OWNER_ONLY_OPERATIONS,
    ]);
    for (const item of OWNER_EXCLUSIVE_OPERATIONS_LIST) {
      expect(item.label).toMatch(/[\u0600-\u06FF]/);
    }
  });

  it("enforces db-tls certificate verification parity across owner-proof runtime and CLI", () => {
    const samplePem = "-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----";
    const savedPem = process.env.PGSSL_ROOT_CERT_PEM;
    const savedEnv = process.env.DATABASE_ENVIRONMENT;
    try {
      expect(sslForProofUrl("postgresql://red:pw@127.0.0.1:5432/owner_proof?sslmode=disable")).toBe(false);
      expect(sslForProofUrl("postgresql://red:pw@/owner_proof?host=/var/run/postgresql")).toBe(false);

      process.env.PGSSL_ROOT_CERT_PEM = samplePem;
      expect(
        sslForProofUrl("postgresql://red:pw@proof.internal:5432/owner_proof?sslmode=verify-full"),
      ).toEqual({ rejectUnauthorized: true, ca: [`${samplePem}\n`] });
      expect(
        ownerCliSslConfigFor("postgresql://iss:pw@proof.internal:5432/owner_proof?sslmode=verify-full"),
      ).toEqual({ rejectUnauthorized: true, ca: [`${samplePem}\n`] });

      delete process.env.PGSSL_ROOT_CERT_PEM;
      expect(() =>
        sslForProofUrl("postgresql://red:pw@proof.internal:5432/owner_proof?sslmode=verify-full"),
      ).toThrow(/PGSSL_ROOT_CERT/);
      expect(() =>
        ownerCliSslConfigFor("postgresql://iss:pw@proof.internal:5432/owner_proof?sslmode=verify-full", {}),
      ).toThrow(/PGSSL_ROOT_CERT/);

      process.env.DATABASE_ENVIRONMENT = "production";
      expect(() =>
        sslForProofUrl("postgresql://red:pw@proof.internal:5432/owner_proof?sslmode=disable"),
      ).toThrow(/TLS/);
      expect(() =>
        ownerCliSslConfigFor("postgresql://iss:pw@proof.internal:5432/owner_proof?sslmode=disable"),
      ).toThrow(/TLS/);
    } finally {
      if (savedPem === undefined) delete process.env.PGSSL_ROOT_CERT_PEM;
      else process.env.PGSSL_ROOT_CERT_PEM = savedPem;
      if (savedEnv === undefined) delete process.env.DATABASE_ENVIRONMENT;
      else process.env.DATABASE_ENVIRONMENT = savedEnv;
    }
  });
});

describe("Batch 2 — Owner clinician capability & per-employee mistaken invoice cancel grant", () => {
  it("activates clinical capability for a protected admin account linked to an active doctor party", () => {
    expect(clinicalCapabilityOf({ role: "admin", doctorPartyId: null })).toMatchObject({
      ok: false,
      partyId: null,
    });
    expect(clinicalCapabilityOf({ role: "admin", doctorPartyId: 17 })).toEqual({
      ok: true,
      partyId: 17,
      reason: "",
    });
    expect(clinicalCapabilityOf({ role: "reception", doctorPartyId: 17 })).toMatchObject({
      ok: false,
      partyId: null,
    });
  });

  it("defaults canCancelMistakenInvoices to false for every role including admin, and preserves explicit grants without wiping other permissions", () => {
    expect(ADMIN_PERMISSIONS.canCancelMistakenInvoices).toBe(false);
    expect(RECEPTION_PERMISSIONS.canCancelMistakenInvoices).toBe(false);
    expect(DEFAULT_DOCTOR_PERMISSIONS.canCancelMistakenInvoices).toBe(false);

    for (const role of ["admin", "reception", "doctor", "cashier", "accountant"]) {
      expect(parseDoctorPermissions(null, role).canCancelMistakenInvoices).toBe(false);
      expect(parseDoctorPermissions("{}", role).canCancelMistakenInvoices).toBe(false);
    }

    const grantedReception = parseDoctorPermissions(
      JSON.stringify({ canCollectPayments: true, canCancelMistakenInvoices: true }),
      "reception",
    );
    expect(grantedReception.canCollectPayments).toBe(true);
    expect(grantedReception.canPrintOwnReceipts).toBe(false);
    expect(grantedReception.canCancelMistakenInvoices).toBe(true);

    const grantedAdmin = parseDoctorPermissions(
      JSON.stringify({ canCancelMistakenInvoices: true }),
      "admin",
    );
    expect(grantedAdmin.canCancelMistakenInvoices).toBe(true);
    expect(grantedAdmin.canViewAllPatients).toBe(true);
    expect(grantedAdmin.canManageUsers).toBe(true);
  });
});
