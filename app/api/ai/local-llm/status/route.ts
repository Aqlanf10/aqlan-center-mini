import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { isAdmin } from "@/lib/roles";
import { probeLocalLlm } from "@/lib/local-llm/client";
import { RECOMMENDED_LOCAL_MODELS } from "@/lib/local-llm/config";
import { loadLocalNluWeights } from "@/lib/local-llm/nlu-classifier";
import { AI_TOOL_POLICIES } from "@/lib/ai-tools/policy";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json(
      { message: "فحص حالة النموذج اللغوي المحلي متاح للمدير فقط." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewSettings"))) {
    return staffRolePermissionDenied(session.role, "canViewSettings");
  }

  const [probe, nlu] = await Promise.all([
    probeLocalLlm(),
    Promise.resolve(loadLocalNluWeights()),
  ]);

  return NextResponse.json(
    {
      ok: true,
      localLlm: probe,
      localNluModel: nlu
        ? {
            modelName: nlu.modelName,
            version: nlu.version,
            trainedAt: nlu.trainedAt,
            trainSamples: nlu.trainSamples,
            numClasses: nlu.labels.length,
            valAccuracy: nlu.valAccuracy,
            testAccuracy: nlu.testAccuracy,
          }
        : null,
      registeredCanonicalTools: Object.keys(AI_TOOL_POLICIES).length,
      recommendedModels: RECOMMENDED_LOCAL_MODELS,
    },
    { status: 200, headers: { "Cache-Control": "private, no-store" } },
  );
}
