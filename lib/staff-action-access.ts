import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { readStaffActionOverride } from "./staff-access-store";
import { staffActionVisible } from "./staff-access-types";

export { staffActionVisible } from "./staff-access-types";

/** Session overlays come from the authenticated account on this request. A write
 * supplying its transaction reads again under the account lock. */
export async function staffActionAllowed(
  session: SessionPayload | null, key: string, legacyAllowed: boolean, client?: DbClient,
): Promise<boolean> {
  if (!session) return false;
  if (client) return (await readStaffActionOverride(session, key, client)) ?? legacyAllowed;
  return staffActionVisible(session, key, legacyAllowed);
}
