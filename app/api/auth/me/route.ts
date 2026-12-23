import { NextResponse } from "next/server";
import { clinicalCapabilityOf } from "@/lib/clinical-identity";
import { findUserByUsername } from "@/lib/db";
import { resolveEffectiveStaffAccess } from "@/lib/effective-staff-access";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "غير مسجل الدخول." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const [user, ownerAuth] = await Promise.all([
    findUserByUsername(session.username).catch(() => null),
    evaluateOwnerAuthorityForSession(session),
  ]);

  const role = user?.role ?? session.role;
  const doctorPartyId = user?.partyId ?? session.partyId ?? null;
  const capability = clinicalCapabilityOf({
    role,
    doctorPartyId,
  });
  const access = resolveEffectiveStaffAccess(user, role, ownerAuth.isVerifiedOwner);

  return NextResponse.json(
    {
      username: user?.username ?? session.username,
      displayName: user?.displayName ?? session.username,
      role,
      isOwner: ownerAuth.isVerifiedOwner,
      ownerBindingState: ownerAuth.state,
      id: user?.id,
      specialty: user?.specialty,
      branch: user?.branch,
      doctorPartyId,
      clinicalCapability: capability.ok,
      permissions: user?.permissions,
      effectivePermissions: access.effectivePermissions,
      moduleVisibility: access.moduleVisibility,
      commissionConfig: user?.commissionConfig,
    },
    { headers: NO_STORE_HEADERS },
  );
}
