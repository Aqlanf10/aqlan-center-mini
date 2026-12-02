import type { SessionPayload } from "../lib/auth";
import { financeLeafActions } from "../lib/staff-access-finance-leaves";
import { DEFAULT_DOCTOR_PERMISSIONS } from "../lib/doctor-permissions";
import { staffActionVisible } from "../lib/staff-access-types";

// Transport tests provide the database method results. The PostgreSQL suite exercises
// the canonical credential lookup, actor locks and transaction rollback.
export const transportClient = { query: async () => ({ rows: [] }) };
export class FinanceLeafDenied extends Error {}
export const financeLeafDenied = () => Response.json({}, { status: 403 });
export async function withFinanceLeaf<T>(session: SessionPayload, keys: string[], _write: boolean,
  work: (client: typeof transportClient, who: { session: SessionPayload; permits: (key: string) => boolean }) => Promise<T>) {
  const permits = (key: string) => {
    const action = financeLeafActions.find(item => item.key === key);
    return !!action && staffActionVisible(session, key, action.legacy(session.role, DEFAULT_DOCTOR_PERMISSIONS));
  };
  if (keys.length && !keys.some(permits)) throw new FinanceLeafDenied();
  return work(transportClient, { session, permits });
}
