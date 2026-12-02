import { NextResponse } from "next/server";
import { clinicalCapabilityOf } from "@/lib/clinical-identity";
import { findUserByUsername } from "@/lib/db";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { staffAccessAvailability } from "@/lib/staff-access-store";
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

  return NextResponse.json(
    {
      username: user?.username ?? session.username,
      displayName: user?.displayName ?? session.username,
      role,
      isOwner: ownerAuth.isVerifiedOwner,
      mayManageStaffAccess: ownerAuth.isVerifiedOwner || (session.staffAccessOverrides &&
        await staffAccessAvailability(session).then((result) => result.available).catch(() => false)) || false,
      staffAccessOverrides: session.staffAccessOverrides,
      ownerBindingState: ownerAuth.state,
      id: user?.id,
      specialty: user?.specialty,
      branch: user?.branch,
      doctorPartyId,
      clinicalCapability: capability.ok,
      permissions: user?.permissions,
      commissionConfig: user?.commissionConfig,
    },
    { headers: NO_STORE_HEADERS },
  );
}
