import { test } from "node:test";
import assert from "node:assert/strict";
import { introducedSourceAuthority, numberingPortViolations } from "./verify-mini-port-boundary.mjs";

test("permits non-numbering new code and new migrations without rewriting Mini history", () => {
  const base = new Map([["migrations/0140_ortho_clinical_workspaces.sql", "1"], ["lib/patient-numbering.ts", "2"]]);
  const candidate = new Map([...base, ["components/OrthoUnit.tsx", "3"], ["migrations/0190_hr_governance.sql", "4"]]);
  assert.deepEqual(numberingPortViolations(base, candidate), []);
});

test("refuses rewrites, deletion, and imported Studio authority", () => {
  const base = new Map([
    ["migrations/stage-recovery/0080_patient_numbering.sql", "1"],
    ["lib/patient-numbering.ts", "2"],
    ["lib/restore/staging.ts", "3"],
  ]);
  const candidate = new Map([
    ["migrations/stage-recovery/0080_patient_numbering.sql", "X"],
    ["lib/restore/staging.ts", "Y"],
    ["migrations/0104_studio_numbering_handoff.sql", "Z"],
  ]);
  assert.deepEqual(numberingPortViolations(base, candidate), [
    "lib/patient-numbering.ts", "lib/restore/staging.ts", "migrations/0104_studio_numbering_handoff.sql",
    "migrations/stage-recovery/0080_patient_numbering.sql",
  ]);
});


test("refuses an experimental renumber endpoint without relying on the filename numbering pattern", () => {
  assert.deepEqual(numberingPortViolations(new Map(), new Map([
    ["app/api/patients/[id]/number/route.ts", "new"],
    ["app/api/patients/[id]/route.ts", "other"],
  ])), ["app/api/patients/[id]/number/route.ts"]);
});

test("recognizes Studio authority in shared registration and migration files", () => {
  const importLine = 'import { hold } from "@/lib/patient-numbering-hold-error";';
  const sql = 'SELECT aqlan_allocate_patient_number();';
  assert.deepEqual(introducedSourceAuthority("", importLine + "\n" + sql), [importLine, sql]);
  assert.deepEqual(introducedSourceAuthority(importLine, "  " + importLine), []);
  assert.deepEqual(introducedSourceAuthority("", 'import { allocator } from "@/lib/patient-numbering";'), []);
});
