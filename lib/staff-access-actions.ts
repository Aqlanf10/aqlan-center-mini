import { expenseStaffActions } from "./staff-expense-policy";
import { financeLeafActions } from "./staff-access-finance-leaves";
import { parseDoctorPermissions } from "./doctor-permissions";
import { prescriptionPrintAction } from "./staff-prescription-print";
import { historyStaffActions } from "./staff-history-access-actions";
import { taskStaffActions } from "./staff-access-tasks";
import { bookingRequestStaffActions } from "./staff-booking-requests";
import { inventoryOperationActions } from "./inventory-domain/staff-actions";
import { orthoReportActions } from "./staff-access-ortho-reports";
import { clinicStaffActions } from "./staff-access-clinic";
import { clinicalFullActions } from "./staff-access-clinical-full";
import { operationsStaffActions } from "./staff-access-operations";
import { shiftActions } from "./staff-shift-policy";
import { financeStaffActions } from "./staff-access-finance";
import { intakeStaffActions } from "./staff-access-intake";
import { labPrintAction, labStaffActions } from "./staff-access-lab";
import { referralStaffActions } from "./staff-access-referrals";
import { opsStaffActions } from "./staff-access-ops";
import { patientTagStaffActions } from "./staff-access-patient-tags";
import type { StaffAccessAction } from "./staff-access-types";

export const STAFF_ACCESS_ACTIONS: readonly StaffAccessAction[] = [
  ...intakeStaffActions, ...patientTagStaffActions, ...clinicStaffActions, ...expenseStaffActions, ...financeStaffActions, ...financeLeafActions, ...shiftActions, ...clinicalFullActions, ...operationsStaffActions, ...referralStaffActions, ...opsStaffActions, ...labStaffActions, labPrintAction,
  ...orthoReportActions, ...inventoryOperationActions, ...bookingRequestStaffActions, ...taskStaffActions, ...historyStaffActions, prescriptionPrintAction,
  {
    key: "finance.invoices.cancel", module: "المالية والصندوق", label: "إلغاء الفواتير الصادرة بالخطأ",
    scope: "فاتورة غير مدفوعة ضمن ملفات الموظف، في فترة مفتوحة وبعد مراجعة روابطها",
    page: "/staff/finance", allowDelegation: false, requiresVerifiedOwnerGrant: true,
    legacy: (_role, permissions) => permissions.canCancelMistakenInvoices === true,
  },
];

const definitions = new Map(STAFF_ACCESS_ACTIONS.map(action => [action.key, action]));

export function staffActionDefinition(key: string): StaffAccessAction | undefined {
  return definitions.get(key);
}

export function legacyStaffAction(key: string, role: string, rawPermissions: unknown): boolean {
  return definitions.get(key)?.legacy(role, parseDoctorPermissions(rawPermissions, role)) ?? false;
}
