import { expect, it } from "vitest";
import { AUDIT_LABEL, describeAudit, type AuditEntry } from "../lib/audit";
import { auditDisplayDetails, auditDisplaySummary } from "../lib/audit-display";

const original = AUDIT_LABEL["user.finance-permissions.update"];
const event = (details: AuditEntry["details"]): AuditEntry => ({
  id: 1, action: "user.finance-permissions.update", entity: "user", entityId: "2",
  summary: original, details, actor: "synthetic-owner", actorRole: "admin",
  createdAt: "2026-12-16T00:00:00Z", sourceIp: "127.0.0.1", userAgent: "synthetic",
});
it.each([true, false])("labels an existing name grant/revocation (%s) without mutating history", value => {
  const row = event({ changes: { canEditPatientName: value }, reason: "synthetic reason" });
  const before = JSON.stringify(row);
  expect(auditDisplaySummary(row)).toBe("تعديل إذن اسم المريض لموظف استقبال");
  expect(JSON.stringify(row)).toBe(before);
  expect(describeAudit(row.action)).toBe(original);
});
it("uses a general reception label for a mixed recognized event", () => {
  expect(auditDisplaySummary(event({ targetRole: "reception", changes: {
    canEditPatientName: true, canCollectPayments: false,
  }, reason: "synthetic" }))).toBe("تعديل أذونات موظف الاستقبال");
});
it.each([
  { changes: { canCollectPayments: true }, reason: "financial reception" },
  { targetRole: "cashier", changes: { collectPayments: true }, reason: "financial" },
  { targetRole: "accountant", changes: { viewReports: true }, reason: "financial" },
  { المستخدم: "synthetic", تحصيل_مدفوعات_المرضى: true },
  { changes: { canEditPatientContact: true }, reason: "old candidate" },
  { changes: { canEditPatientName: true, unknown: true }, reason: "unknown" },
  { changes: { canEditPatientName: "true" }, reason: "invalid" },
  { targetRole: "doctor", changes: { canEditPatientName: true }, reason: "conflicting role" },
  { changes: { canEditPatientName: true } },
  { changes: { canEditPatientName: true }, reason: "synthetic", extra: true },
  null,
])("preserves financial, legacy and ambiguous summaries: %j", details => {
  expect(auditDisplaySummary(event(details))).toBe(original);
});
it("preserves other actions, entities and custom historical summaries", () => {
  const row = event({ changes: { canEditPatientName: true }, reason: "synthetic" });
  expect(auditDisplaySummary({ ...row, action: "doctor.permissions.update" })).toBe(original);
  expect(auditDisplaySummary({ ...row, entity: "patient" })).toBe(original);
  expect(auditDisplaySummary({ ...row, summary: "historical custom summary" })).toBe("historical custom summary");
});

const doctorEvent = (details: AuditEntry["details"]): AuditEntry => ({
  ...event(details), action: "doctor.permissions.update", summary: AUDIT_LABEL["doctor.permissions.update"],
});
it("renders exact doctor grant and revocation deltas without modifying stored history", () => {
  const row = doctorEvent({ changes: { canViewAllAppointments: false, canOverrideCapacity: true, canAddPatient: true } });
  const before = JSON.stringify(row);
  expect(auditDisplayDetails(row)).toEqual({
    "عرض جدول مواعيد المركز للطبيب": "سحب", "السماح للطبيب بتجاوز سعة الحجز": "منح", "إضافة مريض جديد — الطبيب": "منح",
  });
  expect(JSON.stringify(row)).toBe(before);
});
it.each([
  null, { changes: {} }, { changes: { canAddPatient: "true" } }, { changes: { canViewCostPrices: true } },
  { changes: { canAddPatient: true, unknown: true } }, { changes: { canAddPatient: true }, reason: "historic" },
  { المستخدم: "synthetic" },
])("preserves generic or ambiguous doctor details %j", details => {
  expect(auditDisplayDetails(doctorEvent(details))).toBe(details);
});
it("keeps other actions, entities, custom summaries and missing targets untouched", () => {
  const row = doctorEvent({ changes: { canAddPatient: false } });
  for (const other of [event(row.details), { ...row, entity: "patient" }, { ...row, entityId: null }, { ...row, summary: "legacy" }]) {
    expect(auditDisplayDetails(other)).toBe(row.details);
  }
});
