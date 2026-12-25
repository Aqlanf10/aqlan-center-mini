import { doctorOwnsPatient, findUserByUsername, patientHasVisitToday, type DbClient } from "./db";
import type { SessionPayload } from "./auth";
import type { DoctorPermissions } from "./doctor-permissions";
import { financeAccessFor } from "./finance-permissions";
import { hasLiveReceptionPermission } from "./reception-permissions-server";
import { hasLiveStaffRolePermission } from "./staff-role-permissions-server";
import { canViewMoney } from "./roles";
import { extractRawUserPermissions } from "./effective-staff-access";

/** حارس مشترك للبيانات الطبية والطباعة؛ فشل القراءة أو غياب الربط لا يفتح ملفًا. */
export async function canAccessPatient(
  session: SessionPayload,
  patientId: number,
  permission?: keyof DoctorPermissions,
  client?: DbClient,
  ownershipLockMode?: "nowait",
  cephAction?: "read" | "write" | "print",
  accessIntent?: "write",
): Promise<boolean> {
  if (client && session.expiresAt < Date.now()) return false;
  if (session.role === "admin") {
    const adminPerm =
      permission === "canEditPatient"
        ? "canEditPatient"
        : permission === "canViewPlans"
          ? "canViewPlans"
          : permission === "canEditPlans"
            ? "canEditPlans"
            : permission === "canViewPatientPayments"
              ? "canViewPatientPayments"
              : permission === "canViewXrays" || permission === "canUploadXrays"
                ? permission
                : "canViewPatients";
    const allowed = await hasLiveStaffRolePermission(session, adminPerm, client) &&
      (!(permission === "canViewXrays" || permission === "canUploadXrays") ||
        await hasLiveStaffRolePermission(session, "canViewPatients", client));
    return allowed && (!client || session.expiresAt >= Date.now());
  }
  // Reception may upload external documents when permitted, but never read clinical media.
  // Keep administrative and per-patient collection access unchanged.
  if (session.role === "reception") {
    if (permission === "canViewXrays") return false;
    if (permission === "canUploadXrays") {
      const allowed = await hasLiveReceptionPermission(session, "canUploadXrays", client);
      return allowed && (!client || session.expiresAt >= Date.now());
    }
    if (!(await hasLiveReceptionPermission(session, "canViewPatients", client))) return false;
    if (permission === "canEditPatient" && !(await hasLiveReceptionPermission(session, "canEditPatient", client))) {
      return false;
    }
    if (permission === "canViewPlans" && !(await hasLiveReceptionPermission(session, "canViewPlans", client))) {
      return false;
    }
    if (permission === "canViewPatientPayments" && !(await hasLiveReceptionPermission(session, "canViewPatientPayments", client))) {
      return false;
    }
    return !client || session.expiresAt >= Date.now();
  }
  /* (P0-F) المساعد السريري: مرضى زيارات اليوم وحدهم — وبلا صلاحيات طبيبٍ إضافية (مدفوعات، أشعة…). */
  if (session.role === "assistant") {
    if (permission) return false;
    if (!(await hasLiveStaffRolePermission(session, "canViewPatients", client))) return false;
    const allowed = await (client ? patientHasVisitToday(patientId, client) : patientHasVisitToday(patientId)).catch(() => false);
    return allowed && (!client || session.expiresAt >= Date.now());
  }
  if (session.role !== "doctor") return false;
  try {
    const user = client ? await findUserByUsername(session.username, client) : await findUserByUsername(session.username);
    if (!user || !user.isActive || (client && session.expiresAt < Date.now())) return false;
    // The all-patient switch enlarges scope; it cannot override the master read deny.
    if (extractRawUserPermissions(user)?.canViewPatients === false) return false;
    if (permission && user.permissions?.[permission] !== true) return false;
    if (cephAction && (
      user.permissions?.blockOrthoWorkspaceRead === true ||
      (cephAction === "write" && (user.permissions?.blockOrthoWorkspaceEdit === true || user.permissions?.blockOrthoMeasurements === true)) ||
      (cephAction === "print" && user.permissions?.blockOrthoPrint === true)
    )) return false;
    // An all-patient grant never substitutes for a current clinician linkage.
    if (!user.partyId) return false;
    // Explicit write grants never inherit the broader all-patient READ scope.
    const explicitWrite = permission === "canEditPatient" || permission === "canEditPlans" ||
      permission === "canUploadXrays" || cephAction === "write" || accessIntent === "write";
    if (!explicitWrite && user.permissions?.canViewAllPatients === true) return true;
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
  if (session.role === "doctor") return canAccessPatient(session, patientId, "canViewPatientPayments");
  if (session.role === "reception") return hasLiveReceptionPermission(session, "canViewPatientPayments");
  if (session.role === "admin") return hasLiveStaffRolePermission(session, "canViewPatientPayments");
  if (session.role === "cashier" || session.role === "accountant") {
    return financeAccessFor(session.role, session.financeAccess).viewPatientLedger;
  }
  return canViewMoney(session.role);
}
