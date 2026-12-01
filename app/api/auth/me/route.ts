import { NextResponse } from "next/server";
import { clinicalCapabilityOf } from "@/lib/clinical-identity";
import { findUserByUsername } from "@/lib/db";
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

  if (!user || !user.isActive) {
    return NextResponse.json(
      { message: "غير مسجل الدخول." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const capability = clinicalCapabilityOf({
    role: user.role,
    doctorPartyId: user.partyId ?? null,
  });

  return NextResponse.json(
    {
      username: user.username,
      displayName: user.displayName ?? user.username,
      role: user.role,
      isOwner: ownerAuth.isVerifiedOwner,
      ownerBindingState: ownerAuth.state,
      id: user.id,
      specialty: user.specialty,
      branch: user.branch,
      doctorPartyId: user.partyId ?? null,
      clinicalCapability: capability.ok,
      permissions: user.permissions,
      commissionConfig: user.commissionConfig,
    },
    { headers: NO_STORE_HEADERS },
  );
}
