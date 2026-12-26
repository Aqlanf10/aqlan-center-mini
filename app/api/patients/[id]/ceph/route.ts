import { legacyCephRetired } from "@/lib/legacy-ceph-retired";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { listPatientCephAnalyses } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/** Legacy studies remain readable. New studies use the unified studio only. */

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });
  if (!(await canAccessPatient(session, patientId, "canViewXrays", undefined, undefined, "read"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول لتحليلات هذا المريض." }, { status: 403 });
  }

  try {
    const analyses = await listPatientCephAnalyses(patientId);
    return NextResponse.json({ analyses });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل تحليلات السيفالو." }, { status: 500 });
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });
  if (!(await canAccessPatient(session, patientId, "canUploadXrays", undefined, undefined, "write"))) {
    return NextResponse.json({ message: "غير مصرّح لك بفتح تحليل سيفالو لهذا المريض." }, { status: 403 });
  }

  try { await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  return legacyCephRetired();
}
