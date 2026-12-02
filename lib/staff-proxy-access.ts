import { readSessionToken } from "./auth";
import { readStaffActionOverrides, staffAccessAvailability } from "./staff-access-store";

/** No user-provided permission header or signed historical role default opens
 * one of these paths. Evaluated only on a request the legacy proxy would deny. */
export async function proxyStaffAccess(token: string, actions: readonly string[], management: boolean): Promise<boolean> {
  const session = readSessionToken(token);
  if (!session?.credentialVersion) return false;
  if (management) return (await staffAccessAvailability(session)).available;
  const overrides = await readStaffActionOverrides(session);
  return actions.some(key => overrides?.[key] === true);
}
