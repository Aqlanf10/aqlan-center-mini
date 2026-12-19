import type { DbClient } from "./db";
import { parseDoctorPermissions } from "./doctor-permissions";

type Reader = Pick<DbClient, "query">;
export const COLLECTION_SCOPE_MESSAGE = "لم تمنح الإدارة هذا الموظف صلاحية تحصيل مدفوعات المرضى.";
export const RECEIPT_PRINT_DENIED = "لم تمنح الإدارة هذا الموظف صلاحية طباعة سندات القبض التي أصدرها.";

export class CollectionScopeDenied extends Error {
  readonly status = 403;
  constructor(message = COLLECTION_SCOPE_MESSAGE) { super(message); }
}

/** A receipt writer holds the employee row through commit. A permission update
 * therefore takes effect before or after the entire collection, including replay. */
export async function readReceptionMoneyPermissions(db: Reader, username: string, lock = false) {
  const { rows: [employee] } = await db.query<{ permissions: string | null }>(
    `SELECT permissions FROM users WHERE username=$1 AND role='reception' AND is_active${lock ? " FOR SHARE" : ""}`,
    [username],
  );
  const permissions = parseDoctorPermissions(employee?.permissions, "reception");
  return {
    canCollectPayments: permissions.canCollectPayments === true,
    canPrintOwnReceipts: permissions.canPrintOwnReceipts === true,
    canCancelMistakenInvoices: permissions.canCancelMistakenInvoices === true,
  };
}

export async function requireReceptionCollection(db: Reader, role: string | null | undefined, username: string) {
  if (role !== "reception") return;
  if (!(await readReceptionMoneyPermissions(db, username, true)).canCollectPayments) throw new CollectionScopeDenied();
}
