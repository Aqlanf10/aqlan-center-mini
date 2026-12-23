import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PRESCRIPTION_DOCTOR_SNAPSHOT_SQL,
  RADIOLOGY_REQUESTS_SQL,
} from "@/lib/clinical-issuance-schema";
import { radiologyDraft } from "@/lib/radiology-requests";
import {
  parsePatientStatementOptions,
  StatementInputError,
} from "@/lib/patient-statement-options";
import { clinicWallTimeToIso } from "@/components/appointments/ProviderBlocksPanel";
import {
  signedArchiveHeader,
  splitDeviceArchive,
} from "@/lib/restore/device-archive-container";

describe("Classic Batch 1 parity contracts", () => {
  it("keeps runtime SQL constants byte-identical with migrations 0149 and 0150", () => {
    const m149 = readFileSync(
      join(process.cwd(), "migrations/0149_prescription_doctor_snapshot.sql"),
      "utf8",
    );
    const m150 = readFileSync(
      join(process.cwd(), "migrations/0150_radiology_requests.sql"),
      "utf8",
    );
    expect(m149).toBe(PRESCRIPTION_DOCTOR_SNAPSHOT_SQL);
    expect(m150).toBe(RADIOLOGY_REQUESTS_SQL);
  });

  it("validates radiology request drafts with strict UUID v4 and length bounds", () => {
    const validKey = "11111111-2222-4333-8444-555555555555";
    expect(
      radiologyDraft({ center: "  مركز الأشعة  ", study: "  CBCT Upper  ", requestKey: validKey }),
    ).toEqual({
      center: "مركز الأشعة",
      study: "CBCT Upper",
      requestKey: validKey,
    });
    expect(radiologyDraft({ center: "", study: "OPG", requestKey: validKey })).toBeNull();
    expect(radiologyDraft({ center: "مركز", study: "OPG", requestKey: "not-a-uuid" })).toBeNull();
    expect(
      radiologyDraft({ center: "مركز", study: "a".repeat(501), requestKey: validKey }),
    ).toBeNull();
  });

  it("parses valid patient statement options and rejects invalid scopes", () => {
    const opts = parsePatientStatementOptions(new URLSearchParams("type=summary"), 42);
    expect(opts.type).toBe("summary");
    expect(() =>
      parsePatientStatementOptions(new URLSearchParams("type=nonexistent_type"), 42),
    ).toThrow(StatementInputError);
  });

  it("converts Asia/Aden (UTC+3) clinic wall times to exact UTC ISO instants", () => {
    expect(clinicWallTimeToIso("2026-12-19", "09:00")).toBe("2026-12-19T06:00:00.000Z");
    expect(clinicWallTimeToIso("2026-12-19", "12:30")).toBe("2026-12-19T09:30:00.000Z");
  });

  it("validates signed device-restore archive container headers and rejects corrupt magic", async () => {
    const proof = new TextEncoder().encode('{"ok":true}');
    const header = signedArchiveHeader(proof);
    const payload = new Uint8Array([1, 2, 3, 4]);
    const combined = new Uint8Array(header.length + proof.length + payload.length);
    combined.set(header, 0);
    combined.set(proof, header.length);
    combined.set(payload, header.length + proof.length);

    const file = Object.assign(new Blob([combined]), { name: "backup.aqlanrestore" });
    const parsed = await splitDeviceArchive(file);
    expect(parsed.proof).toBe('{"ok":true}');
    expect(parsed.archive.size).toBe(4);

    const badFile = Object.assign(new Blob([new Uint8Array(40)]), { name: "bad.aqlanrestore" });
    await expect(splitDeviceArchive(badFile)).rejects.toThrow();
  });
});
