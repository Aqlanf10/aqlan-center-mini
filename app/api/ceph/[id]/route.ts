import { legacyCephRetired } from "@/lib/legacy-ceph-retired";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getCephStudy } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/** Historic studies remain readable, with all legacy mutations retired. */

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const forbidden = () =>
  NextResponse.json({ message: "غير مصرّح لك بالوصول لهذا التحليل." }, { status: 403 });

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });

  try {
    const study = await getCephStudy(id);
    if (!study) return NextResponse.json({ message: "التحليل غير موجود." }, { status: 404 });
    if (!(await canAccessPatient(session, study.analysis.patientId, "canViewXrays", undefined, undefined, "read"))) {
      return forbidden();
    }
    return NextResponse.json(study);
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل التحليل." }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });

  const study = await getCephStudy(id);
  if (!study) return NextResponse.json({ message: "التحليل غير موجود." }, { status: 404 });
  if (!(await canAccessPatient(session, study.analysis.patientId, "canUploadXrays", undefined, undefined, "write"))) {
    return forbidden();
  }

  try { await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  return legacyCephRetired();
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });

  const study = await getCephStudy(id);
  if (!study) return NextResponse.json({ message: "التحليل غير موجود." }, { status: 404 });
  if (!(await canAccessPatient(session, study.analysis.patientId, "canUploadXrays", undefined, undefined, "write"))) {
    return forbidden();
  }

  try { await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded; }
  return legacyCephRetired();
}
