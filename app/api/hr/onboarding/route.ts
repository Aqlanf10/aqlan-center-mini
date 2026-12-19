import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import {
  buildHrOnboardingPlanPreview,
  HrOnboardingPreviewError,
  loadHrOnboardingCatalogPreviewOn,
} from "@/lib/hr-onboarding-preview";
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
    { code: "owner_proof_required", message: "دليل ومعاينة التوظيف الموحّد متاحان للمالك المحمي الموثّق فقط." },
    403,
  );

async function requireVerifiedOwner() {
  const session = await requireSession();
  if (!session) return { error: json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401) };
  if (session.role !== "admin") return { error: denied() };

  const initial = await evaluateOwnerAuthorityForSession(session);
  if (
    !initial.isVerifiedOwner ||
    initial.boundOwnerUserId !== session.userId ||
    !initial.authorizationFingerprint
  ) {
    return { error: denied() };
  }
  return { session, fingerprint: initial.authorizationFingerprint };
}

export async function GET(): Promise<NextResponse> {
  const auth = await requireVerifiedOwner();
  if ("error" in auth) return auth.error;

  try {
    return await withTransaction(getPool(), async (client) => {
      const live = await revalidateSessionInTransaction(auth.session, client);
      if (!live || live.role !== "admin") return denied();
      const current = await evaluateOwnerAuthorityForSession(live, client);
      if (
        !current.isVerifiedOwner ||
        current.boundOwnerUserId !== live.userId ||
        current.authorizationFingerprint !== auth.fingerprint
      ) {
        return denied();
      }
      return json(await loadHrOnboardingCatalogPreviewOn(client));
    });
  } catch {
    return json({ code: "onboarding_catalog_error", message: "تعذّر تحميل دليل التوظيف." }, 503);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireVerifiedOwner();
  if ("error" in auth) return auth.error;

  let raw: unknown;
  try {
    raw = await readJsonBody(request, 8192);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    return json({ code: "invalid_body", message: "بيانات طلب التوظيف غير صالحة." }, bounded?.status ?? 400);
  }

  const body = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const operation = typeof body.operation === "string" ? body.operation : "";

  try {
    if (operation === "preview") {
      return json(buildHrOnboardingPlanPreview(body));
    }
    if (operation === "commit" || operation === "create") {
      return json(
        {
          code: "onboarding_commit_requires_identity_cutover",
          message:
            "تنفيذ التوظيف الموحّد وإنشاء الحسابات معطّل في Mini لحين استكمال ترحيل الهوية (0107) وتنسيق مسار الصلاحيات مع Dot. استخدم المعاينة فقط.",
        },
        409,
      );
    }
    return json({ code: "unsupported_operation", message: "العملية المطلوبة غير مدعومة." }, 400);
  } catch (error) {
    if (error instanceof HrOnboardingPreviewError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    return json({ code: "onboarding_error", message: "تعذّر بناء معاينة خطة التوظيف." }, 500);
  }
}
