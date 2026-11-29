import type { DbClient } from "./db";
import { parseDoctorPermissions } from "./doctor-permissions";
import { readStaffActionOverrideForAccount } from "./staff-access-store";

type Reader = Pick<DbClient, "query">;
export const COLLECTION_SCOPE_MESSAGE = "لم تمنح الإدارة هذا الموظف صلاحية تحصيل مدفوعات المرضى.";
export const RECEIPT_PRINT_DENIED = "لم تمنح الإدارة هذا الموظف صلاحية طباعة سندات القبض التي أصدرها.";

export class CollectionScopeDenied extends Error {
  readonly status = 403;
  constructor(message = COLLECTION_SCOPE_MESSAGE) { super(message); }
}

/** Receipt writers hold the employee row until commit, including replays. */
export async function readReceptionMoneyPermissions(db: Reader, username: string, lock = false) {
  const { rows: [employee] } = await db.query<{ id: number; permissions: string | null; staff_access: unknown }>(
    `SELECT id, permissions, staff_access FROM users WHERE username=$1 AND role='reception' AND is_active${lock ? " FOR SHARE" : ""}`,
    [username],
  );
  const permissions = parseDoctorPermissions(employee?.permissions, "reception");
  const override = async (key: string) => employee?.staff_access == null ? undefined : readStaffActionOverrideForAccount(db, employee.id, key);
  return {
    canCollectPayments: !!employee && (await override("finance.payments.collect") ?? permissions.canCollectPayments === true),
    canPrintOwnReceipts: !!employee && (await override("finance.receipts.print-own") ?? permissions.canPrintOwnReceipts === true),
    canPrintOtherReceipts: !!employee && (await override("finance.receipts.print-others") ?? false),
  };
}

export async function requireReceptionCollection(db: Reader, role: string | null | undefined, username: string) {
  if (role === "cashier") {
    const { rows: [employee] } = await db.query<{id: number; permissions: string | null; staff_access: unknown}>(
      "SELECT id, permissions, staff_access FROM users WHERE username=$1 AND role='cashier' AND is_active FOR SHARE", [username]);
    if (!employee) throw new CollectionScopeDenied();
    const override = employee.staff_access == null ? undefined : await readStaffActionOverrideForAccount(db, employee.id, "finance.payments.collect");
    if (!(override ?? parseDoctorPermissions(employee.permissions, "cashier").financeAccess?.collectPayments === true)) throw new CollectionScopeDenied();
    return;
  }
  if (role !== "reception") return;
  if (!(await readReceptionMoneyPermissions(db, username, true)).canCollectPayments) throw new CollectionScopeDenied();
}
