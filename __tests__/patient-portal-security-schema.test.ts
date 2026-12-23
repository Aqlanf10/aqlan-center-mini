/**
 * الهجرة 0172 (تأمين بوابة المريض) والهجرة 0173 (سياسات وإعلانات بوابة المريض):
 * تحقّق التطابق الحرفي بايت ببايت بين الملفات المرقّمة وثوابت التشغيل في
 * `lib/patient-portal-security-schema.ts`، وتسجيلهما في `ensureSchema()`،
 * وإضافيتهما الصرفة، وإدراج جداولهما في قوائم تصفير العيادة (`clinic-reset`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PATIENT_PORTAL_POLICIES_SQL, PATIENT_PORTAL_SECURITY_SQL } from "../lib/patient-portal-security-schema";
import { RESET_KEEP_TABLES, RESET_WIPE_TABLES } from "../lib/clinic-reset";

describe("patient portal security schema (0172)", () => {
  it("the numbered migration 0172_patient_portal_security.sql is byte-for-byte identical to the runtime SQL", () => {
    expect(readFileSync(new URL("../migrations/0172_patient_portal_security.sql", import.meta.url), "utf8")).toBe(
      PATIENT_PORTAL_SECURITY_SQL,
    );
  });

  it("is registered at runtime under 0172 with the checksum of the same text", () => {
    const source = readFileSync(new URL("../lib/db.ts", import.meta.url), "utf8");
    expect(source).toMatch(
      /\{\s*version:\s*"0172",\s*name:\s*"patient_portal_security",\s*filename:\s*"0172_patient_portal_security\.sql",\s*sql:\s*PATIENT_PORTAL_SECURITY_SQL,\s*checksum:\s*checksumOf\(PATIENT_PORTAL_SECURITY_SQL\),?\s*\}/,
    );
  });

  it("is strictly additive: creates only its 3 portal security tables and indexes without altering existing tables", () => {
    const sql = PATIENT_PORTAL_SECURITY_SQL;
    expect(sql).not.toMatch(
      /\bALTER\s+TABLE\b|\bDROP\s+(TABLE|COLUMN|INDEX|FUNCTION)\b|\bDELETE\s+FROM\b|\bUPDATE\s+\w+\s+SET\b|\bTRUNCATE\b/i,
    );
    expect([...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((match) => match[1])).toEqual([
      "patient_portal_accounts",
      "patient_portal_tokens",
      "patient_portal_staff_grants",
    ]);
  });

  it("wipes patient portal accounts & tokens before patients on clinic reset while keeping staff portal grants", () => {
    const wipe: readonly string[] = RESET_WIPE_TABLES;
    const keep: readonly string[] = RESET_KEEP_TABLES;
    expect(wipe).toContain("patient_portal_tokens");
    expect(wipe).toContain("patient_portal_accounts");
    expect(wipe.indexOf("patient_portal_tokens")).toBeLessThan(wipe.indexOf("patients"));
    expect(wipe.indexOf("patient_portal_accounts")).toBeLessThan(wipe.indexOf("patients"));
    expect(keep).toContain("patient_portal_staff_grants");
    expect(keep).toContain("patient_portal_settings");
    expect(keep).toContain("patient_portal_announcements");
    expect(wipe).not.toContain("patient_portal_staff_grants");
    expect(wipe).not.toContain("patient_portal_settings");
    expect(wipe).not.toContain("patient_portal_announcements");
  });

  it("the numbered migration 0173_patient_portal_policies_and_announcements.sql is byte-for-byte identical to PATIENT_PORTAL_POLICIES_SQL and registered at runtime", () => {
    expect(
      readFileSync(
        new URL("../migrations/0173_patient_portal_policies_and_announcements.sql", import.meta.url),
        "utf8",
      ),
    ).toBe(PATIENT_PORTAL_POLICIES_SQL);
    const source = readFileSync(new URL("../lib/db.ts", import.meta.url), "utf8");
    expect(source).toMatch(
      /\{\s*version:\s*"0173",\s*name:\s*"patient_portal_policies_and_announcements",\s*filename:\s*"0173_patient_portal_policies_and_announcements\.sql",\s*sql:\s*PATIENT_PORTAL_POLICIES_SQL,\s*checksum:\s*checksumOf\(PATIENT_PORTAL_POLICIES_SQL\),?\s*\}/,
    );
  });
});
