import { legacyCephRetired } from "@/lib/legacy-ceph-retired";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getCephStudy } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { hasLiveStaffRolePermission } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

/** Retired legacy analysis/AI path. Never initiate a new AI prediction or send archived images. */

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const forbidden = () =>
  NextResponse.json({ message: "غير مصرّح لك بالوصول لهذا التحليل." }, { status: 403 });

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();

  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });

  let body: {
    action?: "suggest-landmarks" | "generate-diagnosis";
    imageWidth?: number;
    imageHeight?: number;
    save?: boolean;
    saveToDiagnosis?: boolean;
    useAiChat?: boolean;
  };

  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح — مطلوب JSON." }, { status: 400 });
  }

  const study = await getCephStudy(id);
  if (!study) {
    return NextResponse.json({ message: "التحليل غير موجود أو مرفوض." }, { status: 404 });
  }
  const wantsWrite = Boolean(body.save || body.saveToDiagnosis);
  if (
    !(await canAccessPatient(
      session,
      study.analysis.patientId,
      wantsWrite ? "canUploadXrays" : "canViewXrays",
      undefined,
      undefined,
      wantsWrite ? "write" : "read",
    ))
  ) {
    return forbidden();
  }

  // Keep the explicit AI permission denial even though no AI request can run.
  if (body.useAiChat === true && !(await hasLiveStaffRolePermission(session, "canUseAiChat").catch(() => false))) {
    return forbidden();
  }

  return legacyCephRetired();
}
