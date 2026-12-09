import type { BackupAdminSession } from "../backupReadOnly";
import { isAdmin } from "../roles";

/** Explicit operator binding: Mini's legacy admin role alone cannot identify the owner. */
export function isDeviceRestoreOwner(
  session: BackupAdminSession,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const id = env.DEVICE_RESTORE_OWNER_USER_ID ?? "";
  const username = env.DEVICE_RESTORE_OWNER_USERNAME ?? "";
  return isAdmin(session.role) &&
    /^[1-9][0-9]{0,9}$/.test(id) && Number(id) === session.userId &&
    username.length > 0 && username === session.username;
}
