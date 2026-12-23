import { isWorkspaceLimit, workspaceLimitLabels } from "./ortho-workspace-limits";
import { AUDIT_LABEL, type AuditEntry } from "./audit";

// Stored reception-event schema, deliberately independent of future editor keys.
const receptionKeys = new Set([
  "canEditPatientName", "canCollectPayments", "canPrintOwnReceipts", "canCancelMistakenInvoices",
]);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Presentation only: never infer a historical role from today's user record. */
export function auditDisplaySummary(entry: Pick<AuditEntry, "action" | "entity" | "entityId" | "summary" | "details">): string {
  if (entry.action !== "user.finance-permissions.update" || entry.entity !== "user"
    || !entry.entityId || !/^[1-9][0-9]*$/.test(entry.entityId)
    || entry.summary !== AUDIT_LABEL["user.finance-permissions.update"]) return entry.summary;
  const details = entry.details;
  if (!record(details) || Object.keys(details).some(key => !["changes", "reason", "targetRole"].includes(key))
    || (Object.hasOwn(details, "targetRole") && details.targetRole !== "reception")
    || typeof details.reason !== "string" || !details.reason.trim() || details.reason.trim().length > 240
    || !record(details.changes)) return entry.summary;
  const changes = details.changes;
  // This key is emitted only by the reception writer; finance and legacy writers
  // have different shapes. Unknown keys/roles/old contact grants stay untouched.
  if (!Object.hasOwn(changes, "canEditPatientName")
    || Object.keys(changes).some(key => !receptionKeys.has(key) || typeof changes[key] !== "boolean")) return entry.summary;
  return Object.keys(changes).length === 1
    ? "تعديل إذن اسم المريض لموظف استقبال"
    : "تعديل أذونات موظف الاستقبال";
}

const doctorLabels = {
  canViewAllAppointments: "عرض جدول مواعيد المركز للطبيب",
  canOverrideCapacity: "السماح للطبيب بتجاوز سعة الحجز",
  canAddPatient: "إضافة مريض جديد — الطبيب",
};

// Only the recognized, redacted event format. Preserve generic and historical
// details verbatim instead of inferring an outcome from today's permissions.
export function auditDisplayDetails(entry: Pick<AuditEntry, "action" | "entity" | "entityId" | "summary" | "details">) {
  const details = entry.details;
  if (entry.action !== "doctor.permissions.update" || entry.entity !== "user"
    || !entry.entityId || !/^[1-9][0-9]*$/.test(entry.entityId)
    || entry.summary !== AUDIT_LABEL["doctor.permissions.update"]
    || !record(details) || Object.keys(details).length !== 1
    || !Object.hasOwn(details, "changes") || !record(details.changes)) return details;
  const pairs = Object.entries(details.changes);
  if (pairs.length && pairs.every(([key, flag]) => isWorkspaceLimit(key) && typeof flag === "boolean")) {
    return Object.fromEntries(pairs.map(([key, flag]) => [
      workspaceLimitLabels[key as keyof typeof workspaceLimitLabels], flag ? "تطبيق القيد" : "رفع القيد",
    ]));
  }
  if (!pairs.length || !pairs.every(([key, value]) =>
    Object.hasOwn(doctorLabels, key) && typeof value === "boolean")) return details;
  return Object.fromEntries(pairs.map(([key, value]) => [
    doctorLabels[key as keyof typeof doctorLabels], value ? "منح" : "سحب",
  ]));
}
