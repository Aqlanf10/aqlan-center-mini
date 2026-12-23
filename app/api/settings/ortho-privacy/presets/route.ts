import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { applyOrthoPrivacyPresetDb, logOrthoPrivacyAudit } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import type { OrthoSubjectType } from "@/lib/orthocore/orthoPermissions";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const ALLOWED_PRESETS = new Set(["blind_photo_assistant", "hide_ortho_module", "standard_doctor", "reset_subject"]);

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (session.role !== "admin" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "تطبيق قوالب خصوصية التقويم للمالك الموثّق فقط." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: { subjectType?: OrthoSubjectType; subjectKey?: string; preset?: string; reason?: string };
  try {
    body = await readJsonBody<typeof body>(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const subjectType: OrthoSubjectType = body.subjectType === "user" ? "user" : "role";
  const subjectKey = (body.subjectKey || "").trim();
  const preset = body.preset || "";
  const reason = (body.reason || "").trim() || `تطبيق القالب ${preset}`;

  if (!subjectKey || !ALLOWED_PRESETS.has(preset)) {
    return NextResponse.json({ message: "الهدف أو القالب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const result = await applyOrthoPrivacyPresetDb({
    subjectType,
    subjectKey,
    preset: preset as "blind_photo_assistant" | "hide_ortho_module" | "standard_doctor" | "reset_subject",
    reason,
    session,
  });
  if (!result.ok) {
    if (result.status === 403) {
      await logOrthoPrivacyAudit({
        actorId: String(session.userId),
        actorName: session.username,
        actorRole: session.role,
        action: "DENIED_ACCESS",
        subjectType,
        subjectKey,
        reason,
        details: `Denied preset ${preset}: ${result.message}`,
      });
    }
    return NextResponse.json({ message: result.message }, { status: result.status, headers: NO_STORE_HEADERS });
  }

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "GRANT",
    subjectType,
    subjectKey,
    reason,
    details: `Applied preset ${preset}`,
  });

  await recordAudit({
    action: "ortho.privacy.update",
    entity: "ortho_permission_preset",
    entityId: `${subjectType}:${subjectKey}`,
    details: { operation: "preset_apply", preset, reason },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
