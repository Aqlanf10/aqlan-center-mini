import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import {
  PORTAL_ADMIN_PREVIEW_COOKIE,
  readPortalAdminPreviewToken,
} from "@/lib/portal";
import { requireSessionStrict } from "@/lib/session";

export const dynamic = "force-dynamic";

/** إنهاء وضع «عرض بوابة المريض» الإداري صراحةً مع تسجيل وقت الخروج في سجل التدقيق. */
export async function POST() {
  const store = await cookies();
  const preview = readPortalAdminPreviewToken(store.get(PORTAL_ADMIN_PREVIEW_COOKIE)?.value);
  const staffSession = await requireSessionStrict();

  const previewVerified =
    preview !== null &&
    staffSession !== null &&
    staffSession.userId === preview.staffUserId &&
    Boolean(preview.staffCredentialVersion) &&
    preview.staffCredentialVersion === staffSession.credentialVersion;

  if (preview && previewVerified && staffSession) {
    await recordAudit({
      action: "portal.admin_preview.exit",
      entity: "patient",
      entityId: preview.patientId,
      details: {
        staffUserId: preview.staffUserId,
        staffUsername: preview.staffUsername,
        reason: preview.reason,
        durationSeconds: Math.max(0, Math.round((Date.now() - preview.startedAt) / 1000)),
      },
      actor: staffSession.username,
      actorRole: staffSession.role,
    });
  }

  const response = NextResponse.json({
    ok: true,
    returnTo: preview && previewVerified ? `/patients/${preview.patientId}` : "/",
  });
  response.cookies.set(PORTAL_ADMIN_PREVIEW_COOKIE, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
