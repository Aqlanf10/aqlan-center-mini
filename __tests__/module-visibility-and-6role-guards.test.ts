import { describe, expect, it } from "vitest";
import {
  DEFAULT_MODULE_VISIBILITY,
  MODULE_VISIBILITY_KEYS,
  MODULE_VISIBILITY_SPECS,
  isModulePermittedForStaff,
  isModuleVisibleInNav,
  isNavHrefVisible,
  normalizeModuleVisibility,
} from "../lib/module-visibility";
import {
  applyModuleVisibilityPatch,
  moduleVisibilityView,
  parseModuleVisibilityPatch,
} from "../lib/module-visibility-revision";
import { resolveEffectiveStaffAccess } from "../lib/effective-staff-access";
import { hasLiveStaffRolePermission } from "../lib/staff-role-permissions-server";
import { parseDoctorPermissions, RECEPTION_PERMISSIONS } from "../lib/doctor-permissions";
import { RECEPTION_PERMISSION_DEFAULTS, RECEPTION_SPEC_MAP } from "../lib/reception-permissions-catalog";
import { canUseAiChat } from "../lib/roles";

describe("14-module visibility catalog and strict separation from operation permissions", () => {
  it("defines all 14 owner-requested modules with default visibility true", () => {
    expect(MODULE_VISIBILITY_KEYS).toEqual([
      "today",
      "patients",
      "appointments",
      "ortho",
      "messages",
      "finance",
      "lab",
      "inventory",
      "waiting_list",
      "recall",
      "requests",
      "reports",
      "hr",
      "settings",
    ]);
    expect(MODULE_VISIBILITY_SPECS).toHaveLength(14);
    for (const key of MODULE_VISIBILITY_KEYS) {
      expect(DEFAULT_MODULE_VISIBILITY[key]).toBe(true);
    }
  });

  it("showing a module NEVER grants permission when role/operation permission is denied", () => {
    // Reception with canViewOperationalReports=false still cannot see reports even if moduleVisibility.reports=true
    const recDeniedReports = {
      role: "reception" as const,
      effectivePermissions: { canViewOperationalReports: false, canViewPatients: true },
      moduleVisibility: { ...DEFAULT_MODULE_VISIBILITY, reports: true },
    };
    expect(isModulePermittedForStaff("reports", recDeniedReports)).toBe(false);
    expect(isModuleVisibleInNav("reports", recDeniedReports)).toBe(false);

    // Reception with canViewOperationalReports=true CAN see reports unless hidden
    const recAllowedReports = {
      role: "reception" as const,
      effectivePermissions: { canViewOperationalReports: true },
      moduleVisibility: { ...DEFAULT_MODULE_VISIBILITY, reports: true },
    };
    expect(isModuleVisibleInNav("reports", recAllowedReports)).toBe(true);

    // Accountant with viewReports=false cannot see reports even if moduleVisibility.reports=true
    const accNoReports = {
      role: "accountant" as const,
      financeAccess: {
        operateShift: false,
        collectPayments: false,
        createExpenses: false,
        viewPatientLedger: true,
        viewReports: false,
        viewSuppliers: true,
        viewCommissions: true,
        viewReconciliation: true,
      },
      moduleVisibility: { ...DEFAULT_MODULE_VISIBILITY, reports: true },
    };
    expect(isModuleVisibleInNav("reports", accNoReports)).toBe(false);
    expect(isModuleVisibleInNav("finance", accNoReports)).toBe(true);
    expect(isNavHrefVisible("/finance", "finance", accNoReports)).toBe(true);

    // Assistant cannot see finance or settings even if moduleVisibility enables them
    const assistant = {
      role: "assistant" as const,
      moduleVisibility: { ...DEFAULT_MODULE_VISIBILITY, finance: true, settings: true },
    };
    expect(isModuleVisibleInNav("today", assistant)).toBe(true);
    expect(isModuleVisibleInNav("finance", assistant)).toBe(false);
    expect(isModuleVisibleInNav("settings", assistant)).toBe(false);
  });

  it("hiding a module hides it from nav without mutating underlying operation permissions", () => {
    const row = {
      id: 7,
      role: "reception",
      is_active: true,
      permissions: JSON.stringify({
        canCollectPayments: true,
        canViewOperationalReports: true,
        canViewInventory: true,
      }),
    };
    const beforeView = moduleVisibilityView(row);
    expect(beforeView).not.toBeNull();
    expect(beforeView!.visibility.inventory).toBe(true);

    const patched = applyModuleVisibilityPatch(row, beforeView!.revision, {
      inventory: false,
      hr: false,
    });
    expect(patched.kind).toBe("changed");
    if (patched.kind !== "changed") return;

    const savedObj = JSON.parse(patched.saved);
    // Underlying operation permissions are 100% preserved — no silent revocation!
    expect(savedObj.canCollectPayments).toBe(true);
    expect(savedObj.canViewOperationalReports).toBe(true);
    expect(savedObj.canViewInventory).toBe(true);
    expect(savedObj.moduleVisibility).toEqual({ inventory: false, hr: false });
    expect(patched.before).toEqual({ inventory: true, hr: true });
    expect(patched.after).toEqual({ inventory: false, hr: false });

    // Nav hides inventory & hr, while keeping patients/reports/finance visible
    const ctx = {
      role: "reception" as const,
      effectivePermissions: { canViewInventory: true, canViewOperationalReports: true, canViewPatients: true },
      moduleVisibility: patched.view.visibility,
    };
    expect(isModulePermittedForStaff("inventory", ctx)).toBe(true);
    expect(isModuleVisibleInNav("inventory", ctx)).toBe(false);
    expect(isModuleVisibleInNav("hr", ctx)).toBe(false);
    expect(isModuleVisibleInNav("patients", ctx)).toBe(true);
    expect(isModuleVisibleInNav("reports", ctx)).toBe(true);

    // Stale revision is rejected with conflict
    const stale = applyModuleVisibilityPatch(
      { ...row, permissions: patched.saved },
      beforeView!.revision,
      { inventory: true },
    );
    expect(stale.kind).toBe("conflict");
  });

  it("rejects unknown or non-boolean keys in parseModuleVisibilityPatch", () => {
    expect(parseModuleVisibilityPatch({})).toBeNull();
    expect(parseModuleVisibilityPatch({ unknown_mod: false })).toBeNull();
    expect(parseModuleVisibilityPatch({ finance: "false" })).toBeNull();
    expect(parseModuleVisibilityPatch({ finance: false })).toEqual({ finance: false });
    expect(normalizeModuleVisibility({ finance: false, unknown: false }).finance).toBe(false);
    expect(normalizeModuleVisibility({ finance: false }).patients).toBe(true);
  });
});

describe("reception canAddPatient vs canEditPatient vs canEditPatientName separation", () => {
  it("defaults reception canEditPatient and canEditPatientName to false while keeping doctor/admin defaults true", () => {
    expect(RECEPTION_SPEC_MAP.canEditPatient.defaultGranted).toBe(false);
    expect(RECEPTION_SPEC_MAP.canEditPatient.prerequisites).toEqual(["canViewPatients"]);
    expect(RECEPTION_PERMISSION_DEFAULTS.canEditPatient).toBe(false);
    expect(RECEPTION_PERMISSIONS.canEditPatient).toBe(false);

    // Reception defaults: canAddPatient=true NEVER implies canEditPatient or canEditPatientName
    const recDefault = parseDoctorPermissions(null, "reception");
    expect(recDefault.canAddPatient).toBe(true);
    expect(recDefault.canEditPatient).toBe(false);
    expect(recDefault.canEditPatientName).toBe(false);

    const recAddOnly = parseDoctorPermissions({ canAddPatient: true }, "reception");
    expect(recAddOnly.canEditPatient).toBe(false);
    expect(recAddOnly.canEditPatientName).toBe(false);

    // Explicit owner grants are preserved independently
    const recEditOnly = parseDoctorPermissions({ canEditPatient: true }, "reception");
    expect(recEditOnly.canEditPatient).toBe(true);
    expect(recEditOnly.canEditPatientName).toBe(false);

    const recNameOnly = parseDoctorPermissions({ canEditPatientName: true }, "reception");
    expect(recNameOnly.canEditPatient).toBe(false);
    expect(recNameOnly.canEditPatientName).toBe(true);

    // Doctor and admin defaults remain untouched (true)
    expect(parseDoctorPermissions(null, "doctor").canEditPatient).toBe(true);
    expect(parseDoctorPermissions({ canEditPatient: false }, "doctor").canEditPatient).toBe(false);
    expect(parseDoctorPermissions(null, "admin").canEditPatient).toBe(true);
  });

  it("resolveEffectiveStaffAccess resolves reception canEditPatient=false by default and isolates explicit grants", () => {
    const recAddOnly = resolveEffectiveStaffAccess({ canAddPatient: true }, "reception");
    expect(recAddOnly.effectivePermissions.canAddPatient).toBe(true);
    expect(recAddOnly.effectivePermissions.canEditPatient).toBe(false);
    expect(recAddOnly.effectivePermissions.canEditPatientName).toBe(false);

    const recEditContact = resolveEffectiveStaffAccess({ canEditPatient: true }, "reception");
    expect(recEditContact.effectivePermissions.canEditPatient).toBe(true);
    expect(recEditContact.effectivePermissions.canEditPatientName).toBe(false);

    const recEditName = resolveEffectiveStaffAccess({ canEditPatientName: true }, "reception");
    expect(recEditName.effectivePermissions.canEditPatient).toBe(false);
    expect(recEditName.effectivePermissions.canEditPatientName).toBe(true);
  });
});

describe("resolveEffectiveStaffAccess across all 6 roles", () => {
  it("preserves explicit revocations on non-owner admin without stripping, while Verified Owner is always all-true", () => {
    const rawJson = JSON.stringify({
      canViewFinancialReports: false,
      canViewPatientPayments: false,
      canManageHrStaff: false,
      canManageUsers: false,
      canUseAiChat: false,
      canManageHrPayroll: false,
      moduleVisibility: { inventory: false },
    });
    const fakeUser = { permissions: { canCancelMistakenInvoices: false } };
    Object.defineProperty(fakeUser, Symbol.for("aqlan.rawUserPermissions"), {
      value: rawJson,
      enumerable: false,
    });

    const nonOwner = resolveEffectiveStaffAccess(fakeUser, "admin", false);
    expect(nonOwner.effectivePermissions.canViewFinancialReports).toBe(false);
    expect(nonOwner.effectivePermissions.canViewPatientPayments).toBe(false);
    expect(nonOwner.effectivePermissions.canManageHrStaff).toBe(false);
    expect(nonOwner.effectivePermissions.canManageUsers).toBe(false);
    expect(nonOwner.effectivePermissions.canUseAiChat).toBe(false);
    expect(nonOwner.effectivePermissions.canManageHrPayroll).toBe(false);
    expect(nonOwner.effectivePermissions.canViewPatients).toBe(true);
    expect(nonOwner.moduleVisibility.inventory).toBe(false);
    expect(canUseAiChat("doctor", { canUseAiChat: false })).toBe(false);

    const verifiedOwner = resolveEffectiveStaffAccess(fakeUser, "admin", true);
    expect(verifiedOwner.effectivePermissions.canViewFinancialReports).toBe(true);
    expect(verifiedOwner.effectivePermissions.canViewPatientPayments).toBe(true);
    expect(verifiedOwner.effectivePermissions.canManageHrStaff).toBe(true);
    expect(verifiedOwner.effectivePermissions.canManageUsers).toBe(true);
    expect(verifiedOwner.effectivePermissions.canUseAiChat).toBe(true);
    expect(verifiedOwner.moduleVisibility.inventory).toBe(true);
    expect(canUseAiChat("admin", verifiedOwner.effectivePermissions)).toBe(true);
  });

  it("isolates two reception accounts with different permissions and moduleVisibility independently", () => {
    const recA = resolveEffectiveStaffAccess(
      {
        canEditPatient: true,
        canEditPatientName: false,
        canCollectPayments: true,
        canPrintOwnReceipts: true,
        canViewOperationalReports: true,
        moduleVisibility: { inventory: false },
      },
      "reception",
    );
    const recB = resolveEffectiveStaffAccess(
      {
        canEditPatient: false,
        canEditPatientName: true,
        canCollectPayments: false,
        canPrintOwnReceipts: false,
        canViewOperationalReports: false,
        moduleVisibility: { lab: false },
      },
      "reception",
    );

    expect(recA.effectivePermissions.canEditPatient).toBe(true);
    expect(recA.effectivePermissions.canEditPatientName).toBe(false);
    expect(recA.effectivePermissions.canCollectPayments).toBe(true);
    expect(recA.effectivePermissions.canViewOperationalReports).toBe(true);
    expect(recA.moduleVisibility.inventory).toBe(false);
    expect(recA.moduleVisibility.lab).toBe(true);

    expect(recB.effectivePermissions.canEditPatient).toBe(false);
    expect(recB.effectivePermissions.canEditPatientName).toBe(true);
    expect(recB.effectivePermissions.canCollectPayments).toBe(false);
    expect(recB.effectivePermissions.canViewOperationalReports).toBe(false);
    expect(recB.moduleVisibility.inventory).toBe(true);
    expect(recB.moduleVisibility.lab).toBe(false);
  });

  it("isolates paired accounts within doctor, assistant, cashier, and accountant roles without cross-user leakage", () => {
    const docA = resolveEffectiveStaffAccess(
      { canViewPatientPayments: false, canViewPlans: false, canEditPlans: false, canViewLabOrders: false },
      "doctor",
    );
    const docB = resolveEffectiveStaffAccess(
      { canViewPatientPayments: true, canViewPlans: true, canEditPlans: true, canViewLabOrders: true },
      "doctor",
    );
    expect(docA.effectivePermissions.canViewPatientPayments).toBe(false);
    expect(docA.effectivePermissions.canViewPlans).toBe(false);
    expect(docA.effectivePermissions.canEditPlans).toBe(false);
    expect(docA.effectivePermissions.canViewLabOrders).toBe(false);
    expect(docB.effectivePermissions.canViewPatientPayments).toBe(true);
    expect(docB.effectivePermissions.canViewPlans).toBe(true);
    expect(docB.effectivePermissions.canEditPlans).toBe(true);
    expect(docB.effectivePermissions.canViewLabOrders).toBe(true);

    const asstA = resolveEffectiveStaffAccess(
      { canDocumentClinicalVisit: false, canViewVisitFinancialContext: false },
      "assistant",
    );
    const asstB = resolveEffectiveStaffAccess(
      { canDocumentClinicalVisit: true, canViewVisitFinancialContext: true },
      "assistant",
    );
    expect(asstA.effectivePermissions.canDocumentClinicalVisit).toBe(false);
    expect(asstA.effectivePermissions.canViewVisitFinancialContext).toBe(false);
    expect(asstA.effectivePermissions.canViewVisits).toBe(true);
    expect(asstB.effectivePermissions.canDocumentClinicalVisit).toBe(true);
    expect(asstB.effectivePermissions.canViewVisitFinancialContext).toBe(true);

    const cashA = resolveEffectiveStaffAccess(
      { canPrintOwnReceipts: false, canViewInvoices: false, financeAccess: { viewPatientLedger: false } },
      "cashier",
    );
    const cashB = resolveEffectiveStaffAccess(
      { canPrintOwnReceipts: true, canViewInvoices: true, financeAccess: { viewPatientLedger: true } },
      "cashier",
    );
    expect(cashA.effectivePermissions.canPrintOwnReceipts).toBe(false);
    expect(cashA.effectivePermissions.canViewInvoices).toBe(false);
    expect(cashA.financeAccess?.viewPatientLedger).toBe(false);
    expect(cashB.effectivePermissions.canPrintOwnReceipts).toBe(true);
    expect(cashB.effectivePermissions.canViewInvoices).toBe(true);
    expect(cashB.financeAccess?.viewPatientLedger).toBe(true);

    const accA = resolveEffectiveStaffAccess(
      { canViewClinicFinance: false, canViewInvoices: false, financeAccess: { viewReports: false } },
      "accountant",
    );
    const accB = resolveEffectiveStaffAccess(
      { canViewClinicFinance: true, canViewInvoices: true, financeAccess: { viewReports: true } },
      "accountant",
    );
    expect(accA.effectivePermissions.canViewClinicFinance).toBe(false);
    expect(accA.effectivePermissions.canViewInvoices).toBe(false);
    expect(accA.financeAccess?.viewReports).toBe(false);
    expect(accB.effectivePermissions.canViewClinicFinance).toBe(true);
    expect(accB.effectivePermissions.canViewInvoices).toBe(true);
    expect(accB.financeAccess?.viewReports).toBe(true);
  });

  it("hasLiveStaffRolePermission fails closed for unknown or undeclared keys on any managed role", async () => {
    expect(
      await hasLiveStaffRolePermission(
        { userId: 2, username: "syn_asst", role: "assistant" },
        "canViewAppointments",
      ),
    ).toBe(false);
    expect(
      await hasLiveStaffRolePermission(
        { userId: 3, username: "syn_cash", role: "cashier" },
        "canCompletelyMadeUpKey",
      ),
    ).toBe(false);
    expect(
      await hasLiveStaffRolePermission(
        { userId: 4, username: "syn_admin", role: "admin" },
        "canNonExistentAdminKey",
      ),
    ).toBe(false);
  });
});
