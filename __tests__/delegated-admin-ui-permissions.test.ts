import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canSeeFinanceLink, financeLinks } from "../components/financeLinks";

const ROOT = process.cwd();

describe("Delegated Admin UI permission alignment (6 gaps + Owner bypass)", () => {
  it("1. financeLinks & canSeeFinanceLink filter delegated admin links by effectivePermissions while Verified Owner sees all 15", () => {
    const ownerLinks = financeLinks("/finance", {
      role: "admin",
      isOwner: true,
      effectivePermissions: {
        canViewCommissions: false,
        canViewClinicFinance: false,
        canEditFinanceSettings: false,
      },
    });
    expect(ownerLinks).toHaveLength(15);

    const restrictedAdmin = {
      role: "admin",
      isOwner: false,
      effectivePermissions: {
        canViewClinicFinance: false,
        canViewCommissions: false,
        canEditFinanceSettings: false,
        canManageSupplierFinance: false,
        canViewExpenses: false,
        canViewPatientPayments: true,
        canViewPlans: false,
        canViewSettings: false,
        canOperateShift: true,
        canCollectPayments: true,
        canViewInvoices: true,
      },
    };
    const visibleHrefs = financeLinks("/finance", restrictedAdmin).map((l) => l.href);
    expect(visibleHrefs).toContain("/finance");
    expect(visibleHrefs).toContain("/finance/debts");
    expect(visibleHrefs).not.toContain("/finance/commissions");
    expect(visibleHrefs).not.toContain("/finance/accounting");
    expect(visibleHrefs).not.toContain("/finance/reconciliation");
    expect(visibleHrefs).not.toContain("/finance/insurance/settings");
    expect(visibleHrefs).not.toContain("/finance/expense-categories");
    expect(visibleHrefs).not.toContain("/finance/parties");
    expect(visibleHrefs).not.toContain("/finance/plans");
    expect(visibleHrefs).not.toContain("/finance/services");

    // Explicit grant restores individual link without leaking others
    expect(
      canSeeFinanceLink("/finance/commissions", {
        ...restrictedAdmin,
        effectivePermissions: { ...restrictedAdmin.effectivePermissions, canViewCommissions: true },
      }),
    ).toBe(true);
    expect(
      canSeeFinanceLink("/finance/accounting", {
        ...restrictedAdmin,
        effectivePermissions: { ...restrictedAdmin.effectivePermissions, canViewCommissions: true },
      }),
    ).toBe(false);
  });

  it("2. app/reports/page.tsx gates daily-clinic, operational report, SavedReportsBar, finance links, and auto-fetches on live effectivePermissions", () => {
    const src = readFileSync(join(ROOT, "app/reports/page.tsx"), "utf8");
    expect(src).toContain("session?.effectivePermissions?.canViewCommissions !== false");
    expect(src).toContain("session?.effectivePermissions?.canViewOperationalReports !== false");
    expect(src).toContain("sessionRole === \"admin\" && canAdminFinancialReports");
    expect(src).toContain("if (!sessionRole || !canLoadReportCenter) return;");
    expect(src).toContain("{canOperationalReports ? (");
    expect(src).toContain("canSupplierPartiesLink");
    expect(src).toContain("canClinicFinanceReconciliation");
  });

  it("3. app/lab/page.tsx gates lab settings links, expense-categories preload, and delivery appointment booking on exact grants", () => {
    const src = readFileSync(join(ROOT, "app/lab/page.tsx"), "utf8");
    expect(src).toContain('const canManageLabDirectory = admin && allowed("canManageLabDirectory")');
    expect(src).toContain('const canManageLabServices = admin && allowed("canManageLabServices")');
    expect(src).toContain('const canManageLabPricingLink = admin && allowed("canManageLabPricing") && allowed("canViewCostPrices")');
    expect(src).toContain('const canBookDeliveryAppointment = canEdit && allowed("canCreateAppointments")');
    expect(src).toContain("{canManageLabDirectory ? (");
    expect(src).toContain("{canManageLabServices ? (");
    expect(src).toContain("{canManageLabPricingLink ? (");
    expect(src).toContain("{canBookDeliveryAppointment ? (");
  });

  it("4. app/appointments/page.tsx and ProviderBlocksPanel preserve Verified Owner bypass and live permission checks", () => {
    const apptSrc = readFileSync(join(ROOT, "app/appointments/page.tsx"), "utf8");
    const blocksSrc = readFileSync(join(ROOT, "components/appointments/ProviderBlocksPanel.tsx"), "utf8");
    expect(apptSrc).toContain("const isVerifiedOwner = isAdmin(session?.role) && session?.isOwner === true;");
    expect(apptSrc).toContain("isVerifiedOwner || session?.effectivePermissions?.canCancelAppointments !== false");
    expect(blocksSrc).toContain("session?.isOwner === true || session?.effectivePermissions?.canManageProviderBlocks !== false");
  });

  it("5. export & backup pages enforce per-table CSV grants and Verified Owner guards", () => {
    const exportSrc = readFileSync(join(ROOT, "app/settings/export/page.tsx"), "utf8");
    const backupSrc = readFileSync(join(ROOT, "app/settings/backup/page.tsx"), "utf8");
    const deviceSrc = readFileSync(join(ROOT, "components/settings/DeviceBackupRestorePanel.tsx"), "utf8");
    expect(exportSrc).toContain("canExportAppointments");
    expect(exportSrc).toContain("canExportVisits");
    expect(exportSrc).toContain("canExportReports");
    expect(exportSrc).toContain("{canDownloadFullBackup ? (");
    expect(exportSrc).toContain("useFullBackupDownloadAccess(session?.username)");
    expect(backupSrc).toContain("useSession");
    expect(backupSrc).toContain("settings-subpage-denied");
    expect(backupSrc).toContain("{isVerifiedOwner ? <DeviceBackupRestorePanel /> : null}");
    expect(deviceSrc).toContain("const isVerifiedOwner = session?.role === \"admin\" && session?.isOwner === true;");
  });

  it("6. app/patients/[id]/page.tsx gates header actions and More menu destructive actions on granular effectivePermissions", () => {
    const src = readFileSync(join(ROOT, "app/patients/[id]/page.tsx"), "utf8");
    expect(src).toContain('const canDeletePatient = admin && hasPerm("canDeletePatient")');
    expect(src).toContain('const canEditPatient = hasPerm("canEditPatient")');
    expect(src).toContain('const canCreateAppointments = hasPerm("canCreateAppointments")');
    expect(src).toContain('const canViewProfitability = hasPerm("canViewInventory")');
    expect(src).toContain('const canUseMessages = hasPerm("canUseMessages")');
    expect(src).toContain("{canDeletePatient && showMerge && file ? (");
    expect(src).toContain("{canDeletePatient && showDeleteFile && file ? (");
  });

  it("CI workflow eliminates duplicate push runs on PR branches while preserving all mandatory security, PG18, print, and browser gates", () => {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("branches: [main]\n  workflow_dispatch:");
    expect(ci).toContain('branches: [main, "feat/**", "hardening/**", "fix/**"]');
    expect(ci).toContain("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}");
    // Mandatory gates must remain intact and fail-closed
    expect(ci).toContain("Typecheck, Lint, Unit, Audit, Build");
    expect(ci).toContain("PostgreSQL 18 integration, schema and operational journeys");
    expect(ci).toContain("Synthetic contract print and watermark");
    expect(ci).toContain("Built-app HTTP security and hosted browser");
    expect(ci).toContain("Required CI gates (fail closed)");
  });
});
