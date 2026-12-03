import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { getPool } from "@/lib/db";
import { inspectPatientNumberingReadiness } from "@/lib/patient-numbering";

export const dynamic = "force-dynamic";
const reply = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function GET() {
  try {
    const session = await requireSession();
    if (!session) return reply({ message: "انتهت الجلسة." }, 401);
    const authority = await evaluateOwnerAuthorityForSession(session);
    if (!authority.isVerifiedOwner || authority.boundOwnerUserId !== session.userId || !authority.authorizationFingerprint) {
      return reply({ message: "جاهزية الحوكمة للمالك الموثّق فقط." }, 403);
    }

    const numbering = await inspectPatientNumberingReadiness(getPool());
    // The live probe is read-only. It must not publish a patient number, an
    // employee record, an authority identifier, or a deployment approval.
    return reply({
      checkedAt: new Date().toISOString(),
      owner: "verified",
      numbering: numbering.ready ? { state: "verified" } : { state: "locked", reason: numbering.message },
      release: "not-certified",
    });
  } catch {
    return reply({ message: "تعذّر التحقق من جاهزية الحوكمة." }, 503);
  }
}
