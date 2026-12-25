import type { SessionPayload } from "./auth";
import type { Party } from "./db";
import { hasLiveStaffRolePermission } from "./staff-role-permissions-server";

/** Stable public-to-staff selector fields, never financial or private contact data. */
export function partyDirectoryIdentity(party: Party) {
  const { id, name, kind, isActive } = party;
  return { id, name, kind, isActive };
}

export async function adminPartyDirectoryProjection(session: SessionPayload) {
  const [clinicFinance, editFinance, manageLab, manageSupplier, seeCommission] = await Promise.all([
    hasLiveStaffRolePermission(session, "canViewClinicFinance"),
    hasLiveStaffRolePermission(session, "canEditFinanceSettings"),
    hasLiveStaffRolePermission(session, "canManageLabDirectory"),
    hasLiveStaffRolePermission(session, "canManageSupplierFinance"),
    hasLiveStaffRolePermission(session, "canViewCommissions"),
  ]);
  return (party: Party) => {
    const fullContact = clinicFinance || editFinance || (party.kind === "lab" && manageLab) ||
      (party.kind === "supplier" && manageSupplier);
    const { commissionPercent, ...other } = party;
    return {
      ...(fullContact ? other : partyDirectoryIdentity(party)),
      ...(seeCommission ? { commissionPercent } : {}),
    };
  };
}
