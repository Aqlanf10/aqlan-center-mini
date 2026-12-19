import { describe, expect, it } from "vitest";
import { applyFinanceEditorPatch, financeEditorView, type FinanceEditorRow } from "../lib/finance-permissions-revision";

const row = (role: string, permissions: string | null = null): FinanceEditorRow => ({
  id: 7, role, permissions, is_active: true,
});

describe("defensive role-specific finance editor draft", () => {
  it("projects only actual role controls and preserves existing defaults", () => {
    expect(financeEditorView(row("cashier"))?.grants).toEqual({
      operateShift: true, collectPayments: true, createExpenses: true, viewPatientLedger: true,
    });
    expect(financeEditorView(row("accountant"))?.grants).toEqual({
      viewPatientLedger: true, viewReports: true, viewSuppliers: true, viewCommissions: true, viewReconciliation: true,
    });
  });

  it("changes only the selected grant and preserves unrelated legacy settings", () => {
    const before = row("accountant", '{"unrelated":false,"financeAccess":{"viewReports":true,"viewCommissions":false,"otherFutureField":{"enabled":true}}}');
    const result = applyFinanceEditorPatch(before, financeEditorView(before)!.revision, { viewReports: false });
    expect(result.kind).toBe("changed");
    if (result.kind !== "changed") return;
    expect(result.changes).toEqual({ viewReports: false });
    expect(JSON.parse(result.saved)).toEqual({
      unrelated: false, financeAccess: { viewReports: false, viewCommissions: false, otherFutureField: { enabled: true } },
    });
    expect(result.view.revision).not.toBe(financeEditorView(before)?.revision);
    expect(applyFinanceEditorPatch({ ...before, permissions: result.saved }, financeEditorView(before)!.revision, { viewReports: true }).kind).toBe("conflict");
  });

  it("rejects disallowed actions instead of dropping them from a mixed request", () => {
    const a = row("accountant");
    const c = row("cashier");
    expect(applyFinanceEditorPatch(a, financeEditorView(a)!.revision, { viewReports: false, collectPayments: true }).kind).toBe("invalid");
    expect(applyFinanceEditorPatch(c, financeEditorView(c)!.revision, { viewReports: true }).kind).toBe("invalid");
    expect(applyFinanceEditorPatch(c, financeEditorView(c)!.revision, { collectPayments: "false" }).kind).toBe("invalid");
  });

  it("refuses other roles, deactivated accounts and unsupported persisted documents", () => {
    for (const r of [row("admin"), { ...row("cashier"), is_active: false }, row("cashier", '{"schemaVersion":999}'), row("cashier", '{"financeAccess":false}')]) {
      expect(financeEditorView(r)).toBeNull();
      expect(applyFinanceEditorPatch(r, "stale", { createExpenses: false }).kind).toBe("unsupported");
    }
  });

  it("does not rewrite an effective no-op or accept an empty patch", () => {
    const c = row("cashier");
    const revision = financeEditorView(c)!.revision;
    expect(applyFinanceEditorPatch(c, revision, { operateShift: true }).kind).toBe("unchanged");
    expect(applyFinanceEditorPatch(c, revision, {}).kind).toBe("invalid");
  });
});
