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

  // The first authenticated lookup can succeed while a later access-row read
  // fails. Never substitute role defaults for an unavailable live grant row.
  let live;
  try {
    live = await Promise.all([
      findUserByUsername(session.username),
      evaluateOwnerAuthorityForSession(session),
    ] as const);
  } catch {
    return NextResponse.json({ message: "تعذّر التحقق من صلاحيات الجلسة الآن." }, { status: 503, headers: NO_STORE_HEADERS });
  }
  const [user, ownerAuth] = live;
  if (!user) {
    return NextResponse.json({ message: "تعذّر التحقق من صلاحيات الجلسة الآن." }, { status: 503, headers: NO_STORE_HEADERS });
  }
  if (!user.isActive || user.id !== session.userId || user.role !== session.role) {
    return NextResponse.json({ message: "غير مسجل الدخول." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const role = user.role;
  // A deliberately unlinked identity remains null, never the old token claim.
  const doctorPartyId = user.partyId ?? null;
  const capability = clinicalCapabilityOf({
    role,
    doctorPartyId,
  });
  const access = resolveEffectiveStaffAccess(user, role, ownerAuth.isVerifiedOwner);

  return NextResponse.json(
    {
      username: user.username,
      displayName: user.displayName ?? session.username,
      role,
      isOwner: ownerAuth.isVerifiedOwner,
      ownerBindingState: ownerAuth.state,
      id: user.id,
      specialty: user.specialty,
      branch: user.branch,
      doctorPartyId,
      clinicalCapability: capability.ok,
      permissions: user.permissions,
      effectivePermissions: access.effectivePermissions,
      moduleVisibility: access.moduleVisibility,
      commissionConfig: user.commissionConfig,
    },
    { headers: NO_STORE_HEADERS },
  );
}
