import { describe, expect, it } from "vitest";
import {
  RECEPTION_CENTRAL_ONLY_KEYS,
  RECEPTION_DEFERRED_OR_BLOCKED_NOTES,
  RECEPTION_EDITOR_KEYS,
  RECEPTION_LEGACY_MODAL_KEYS,
  RECEPTION_MODULES,
  RECEPTION_PERMISSION_DEFAULTS,
  RECEPTION_PERMISSION_SPECS,
  RECEPTION_SPEC_MAP,
  findMissingReceptionPrerequisites,
} from "../lib/reception-permissions-catalog";
import { RECEPTION_PERMISSIONS, parseDoctorPermissions } from "../lib/doctor-permissions";

describe("reception permissions catalog & zero-drift contract", () => {
  it("defines 31 unique server-backed Reception keys partitioned cleanly into legacy (4) and central-only (27)", () => {
    expect(RECEPTION_EDITOR_KEYS).toHaveLength(31);
    expect(new Set(RECEPTION_EDITOR_KEYS).size).toBe(31);
    expect(RECEPTION_PERMISSION_SPECS).toHaveLength(31);
    expect(RECEPTION_LEGACY_MODAL_KEYS).toHaveLength(4);
    expect(RECEPTION_CENTRAL_ONLY_KEYS).toHaveLength(27);

    const legacySet = new Set(RECEPTION_LEGACY_MODAL_KEYS);
    const centralSet = new Set(RECEPTION_CENTRAL_ONLY_KEYS);
    for (const key of RECEPTION_EDITOR_KEYS) {
      expect(legacySet.has(key) !== centralSet.has(key)).toBe(true);
    }
  });

  it("maps every spec to a declared module, non-empty serverRoutes, and valid prerequisite keys", () => {
    const moduleIds = new Set(RECEPTION_MODULES.map((m) => m.id));
    for (const spec of RECEPTION_PERMISSION_SPECS) {
      expect(moduleIds.has(spec.moduleId)).toBe(true);
      expect(spec.serverRoutes.length).toBeGreaterThan(0);
      expect(RECEPTION_SPEC_MAP[spec.key]).toBe(spec);
      expect(RECEPTION_PERMISSION_DEFAULTS[spec.key]).toBe(spec.defaultGranted);
      expect(RECEPTION_PERMISSIONS[spec.key]).toBe(spec.defaultGranted);
      for (const req of spec.prerequisites ?? []) {
        expect(RECEPTION_SPEC_MAP[req]).toBeDefined();
      }
    }
  });

  it("preserves exact existing Reception account defaults (24 opt-out true, 7 opt-in false)", () => {
    const parsedFromNull = parseDoctorPermissions(null, "reception");
    const parsedFromEmpty = parseDoctorPermissions("{}", "reception");
    const defaultTrue = RECEPTION_EDITOR_KEYS.filter((k) => RECEPTION_PERMISSION_DEFAULTS[k] === true);
    const defaultFalse = RECEPTION_EDITOR_KEYS.filter((k) => RECEPTION_PERMISSION_DEFAULTS[k] === false);
    expect(defaultTrue).toHaveLength(24);
    expect(defaultFalse).toHaveLength(7);
    expect(new Set(defaultFalse)).toEqual(
      new Set([
        "canEditPatient",
        "canEditPatientName",
        "canOverrideCapacity",
        "canCancelMistakenInvoices",
        "canCollectPayments",
        "canPrintOwnReceipts",
        "canUseAiChat",
      ]),
    );
    for (const key of RECEPTION_EDITOR_KEYS) {
      expect(parsedFromNull[key]).toBe(RECEPTION_PERMISSION_DEFAULTS[key]);
      expect(parsedFromEmpty[key]).toBe(RECEPTION_PERMISSION_DEFAULTS[key]);
    }
  });

  it("reports missing prerequisites explicitly without auto-granting", () => {
    expect(findMissingReceptionPrerequisites(RECEPTION_PERMISSION_DEFAULTS)).toEqual([]);

    const missingPatientView = findMissingReceptionPrerequisites({
      ...RECEPTION_PERMISSION_DEFAULTS,
      canViewPatients: false,
      canEditPatient: true,
      canEditPatientName: true,
    });
    expect(missingPatientView).toEqual([
      {
        key: "canEditPatient",
        labelAr: RECEPTION_SPEC_MAP.canEditPatient.labelAr,
        missing: [{ key: "canViewPatients", labelAr: RECEPTION_SPEC_MAP.canViewPatients.labelAr }],
      },
      {
        key: "canEditPatientName",
        labelAr: RECEPTION_SPEC_MAP.canEditPatientName.labelAr,
        missing: [{ key: "canViewPatients", labelAr: RECEPTION_SPEC_MAP.canViewPatients.labelAr }],
      },
    ]);

    const missingInventoryView = findMissingReceptionPrerequisites({
      ...RECEPTION_PERMISSION_DEFAULTS,
      canViewInventory: false,
    });
    expect(missingInventoryView.map((item) => item.key)).toEqual([
      "canManageInventory",
      "canRecordInventoryMovements",
    ]);
  });

  it("documents blocked/deferred Classic items explicitly outside toggles", () => {
    expect(RECEPTION_DEFERRED_OR_BLOCKED_NOTES.map((n) => n.classicKey)).toEqual([
      "patients.edit (phone)",
      "clinical.xrays.view",
      "finance.receipts.print-all",
      "finance.expenses.* / finance.payments.refund",
    ]);
  });
});
