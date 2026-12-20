import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: NO_STORE_HEADERS });
const denied = () =>
  json(
    { code: "owner_proof_required", message: "مواءمة هوية الطاقم متاحة للمالك المحمي الموثّق فقط." },
    403,
  );

/**
 * Guarded read-only status/boundary endpoint for Classic's /api/hr/identity-reconcile.
 * Mutating identity reconciliation remains strictly locked behind proposed migration 0107
 * and explicit Dot/Coordinator approval; Mini exposes /api/hr/identity-preview for read-only inspection.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const session = await requireSession();
  if (!session) return json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (session.role !== "admin") return denied();

  const initial = await evaluateOwnerAuthorityForSession(session);
  if (
    !initial.isVerifiedOwner ||
    initial.boundOwnerUserId !== session.userId ||
    !initial.authorizationFingerprint
  ) {
    return denied();
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(request, 8192);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    return json({ code: "invalid_body", message: "بيانات طلب مواءمة الهوية غير صالحة." }, bounded?.status ?? 400);
  }
  const body = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const operation = typeof body.operation === "string" ? body.operation : "apply";

  try {
    return await withTransaction(getPool(), async (client) => {
      const live = await revalidateSessionInTransaction(session, client);
      if (!live || live.role !== "admin") return denied();
      const current = await evaluateOwnerAuthorityForSession(live, client);
      if (
        !current.isVerifiedOwner ||
        current.boundOwnerUserId !== live.userId ||
        current.authorizationFingerprint !== initial.authorizationFingerprint
      ) {
        return denied();
      }

      const { rows: [reg] } = await client.query<{
        has_runs: boolean;
        has_account_links: boolean;
        has_party_links: boolean;
      }>(
        `SELECT to_regclass('public.hr_identity_import_runs') IS NOT NULL AS has_runs,
                to_regclass('public.hr_staff_account_links') IS NOT NULL AS has_account_links,
                to_regclass('public.hr_staff_party_links') IS NOT NULL AS has_party_links`,
      );
      const schemaReady = Boolean(reg?.has_runs && reg?.has_account_links && reg?.has_party_links);

      if (operation === "status" || operation === "preview") {
        return json({
          readOnly: true,
          schemaReady,
          mutationEnabled: false,
          previewEndpoint: "/api/hr/identity-preview",
          blockedReasonAr: schemaReady
            ? "تنفيذ المواءمة معلّق لحين تنسيق إجراءات التدقيق ومسار الصلاحيات مع المنسق."
            : "جداول هوية الطاقم المقترحة (0107) غير مثبّتة بعد في قاعدة بيانات Mini. استخدم /api/hr/identity-preview للمعاينة الآمنة فقط.",
        });
      }

      return json(
        {
          code: "identity_reconcile_requires_schema_0107",
          message:
            "تنفيذ مواءمة الهوية مقفل في Mini لحين اعتماد وتطبيق ترحيل 0107 (hr_identity_import_runs / hr_staff_account_links / hr_staff_party_links). لم يتم أي تعديل.",
          previewEndpoint: "/api/hr/identity-preview",
        },
        409,
      );
    });
  } catch {
    return json({ code: "identity_reconcile_error", message: "تعذّر فحص جاهزية مواءمة الهوية." }, 503);
  }
}
