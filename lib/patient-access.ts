import { staffActionVisible } from "./staff-access-types";
import { doctorOwnsPatient, findUserByUsername, patientHasVisitToday, type DbClient } from "./db";
import type { SessionPayload } from "./auth";
import type { DoctorPermissions } from "./doctor-permissions";
import { staffActionAllowed } from "./staff-action-access";
import { canViewMoney } from "./roles";

/** حارس مشترك للبيانات الطبية والطباعة؛ فشل القراءة أو غياب الربط لا يفتح ملفًا. */
export async function canAccessPatient(
  session: SessionPayload,
  patientId: number,
  permission?: keyof DoctorPermissions,
  client?: DbClient,
  ownershipLockMode?: "nowait" | "snapshot",
): Promise<boolean> {
  if (client && session.expiresAt < Date.now()) return false;
  // Composite legacy readers (ortho, consent and ceph) keep their own admission.
  // A denial also removes their image fields; the narrow grant opens only the document routes.
  if ((permission === "canViewXrays" && !staffActionVisible(session, "clinical.documents.view", true))
    || (permission === "canUploadXrays" && !staffActionVisible(session, "clinical.documents.upload", true))) return false;
  if (session.role === "admin" || session.role === "reception") return true;
  /* (P0-F) المساعد السريري: مرضى زيارات اليوم وحدهم — وبلا صلاحيات طبيبٍ إضافية (مدفوعات، أشعة…). */
  if (session.role === "assistant") {
    if (permission) return false;
    const dayWitness = client && ownershipLockMode
      ? patientHasVisitToday(patientId, client, ownershipLockMode)
      : client ? patientHasVisitToday(patientId, client) : patientHasVisitToday(patientId);
    const allowed = await dayWitness.catch(() => false);
    return allowed && (!client || session.expiresAt >= Date.now());
  }
  if (session.role !== "doctor") return false;
  try {
    const user = ownershipLockMode === "snapshot" && client ? await findUserByUsername(session.username, client, "snapshot")
      : client ? await findUserByUsername(session.username, client) : await findUserByUsername(session.username);
    if (!user || !user.isActive || (client && session.expiresAt < Date.now())) return false;
    if (permission && user.permissions?.[permission] !== true) return false;
    if (!user.partyId) return false;
    if (user.permissions?.canViewAllPatients) return true;
    const allowed = await (client ? (ownershipLockMode ? doctorOwnsPatient(user.partyId, patientId, client, ownershipLockMode) : doctorOwnsPatient(user.partyId, patientId, client)) : doctorOwnsPatient(user.partyId, patientId));
    return allowed && (!client || session.expiresAt >= Date.now());
  } catch (error) {
    // A composed writer may already hold another planned row. Its ownership
    // witnesses must fail closed without waiting in the opposite row order.
    if (ownershipLockMode === "nowait" && (error as { code?: string }).code === "55P03") throw error;
    return false;
  }
}

/**
 * (PAT-4) من يرى مال مريضٍ بعينه — القاعدة نفسها التي يحرس بها `/api/patients/[id]/ledger` كشف
 * الحساب: من يقرأ المال (المدير والاستقبال والكاشير والمحاسب)، والطبيب بصلاحية «مدفوعات مرضاي»
 * وحدها ومع عزله (مرضاه فقط). لا قاعدة جديدة — استخراجٌ للقائمة كما هي.
 */
export async function canViewPatientMoney(session: SessionPayload, patientId: number): Promise<boolean> {
  const legacy = session.role === "doctor" ? await canAccessPatient(session, patientId, "canViewPatientPayments")
    : canViewMoney(session.role) && session.financeAccess?.viewPatientLedger !== false;
  // Legacy callers may render a complete family/clinical record. Additional grants
  // use the single-patient balance projection, never these broader response shapes.
  return legacy && staffActionAllowed(session, "finance.patient-ledger.view", true);
}
