import { NextResponse } from "next/server";
import { findUserByUsername, issuedCostForPatient } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { canDoctorViewCostPrices } from "@/lib/doctor-permissions";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

// Enforce the privacy policy at the handler too, independently of proxy routing.
function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * تكلفة المواد المشتقّة لما صُرف على مريض — لربحية الحالة.
 *
 * تحلّ محلّ الإدخال اليدوي الذي كان يقوم به المستخدم من ذاكرته: الرقم الآن من
 * حركات المخزون نفسها بالمتوسّط المرجّح لحظة كل صرف. وتبقى إمكانية التعديل
 * اليدوي في الشاشة — رقمٌ يُقرأ ويُصحّح لا رقمٌ يُخمَّن من الصفر.
 *
 * والمال المخفي يبقى مخفيًا (P0.13): التكلفة بالوحدة والربحية من «المالية
 * المخفية» — تُحجب قيمتها عن الطبيب ما لم يصرّح له المدير (سياسة أسعار
 * التكلفة نفسها التي يحكمها مسار المعمل). صلاحية الاستقبال لتحصيل رصيد
 * المريض لا تمنح عرض تكلفة المواد الداخلية. تبقى أعداد الصرف والتواريخ.
 */
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  }
  // Mirror the existing CLINIC route allowlist even when called without proxy.
  if (session.role !== "admin" && session.role !== "doctor" && session.role !== "reception") {
    return privateJson({ message: "غير مصرّح لك بالوصول لهذا الملف." }, 403);
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewInventory"))) {
    return staffRolePermissionDenied(session.role, "canViewInventory");
  }
  const rawPatientId = new URL(request.url).searchParams.get("patientId");
  const patientId = Number(rawPatientId);
  // Reject alternate numeric syntax and lossy IEEE-754 conversions before any patient lookup.
  if (rawPatientId === null || !/^\d+$/.test(rawPatientId) || !Number.isSafeInteger(patientId) || patientId <= 0) {
    return privateJson({ message: "رقم الملف غير صالح." }, 400);
  }
  if (!(await canAccessPatient(session, patientId))) {
    return privateJson({ message: "غير مصرّح لك بالوصول لهذا الملف." }, 403);
  }

  /* أعداد الصرف والتواريخ للتشغيل؛ رقم التكلفة للتحليل المالي المصرّح به. */
  let maskCost = session.role === "reception";
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewInventoryValue"))) {
    maskCost = true;
  }
  if (session.role === "doctor") {
    const user = await findUserByUsername(session.username).catch(() => null);
    if (!canDoctorViewCostPrices(user?.permissions, session.role)) maskCost = true;
  }

  try {
    const result = await issuedCostForPatient(patientId);
    if (maskCost) {
      return privateJson({
        issuedCount: result.issuedCount,
        firstIssuedAt: result.firstIssuedAt,
        materialCostMinor: null,
        costHidden: true,
      });
    }
    return privateJson(result);
  } catch {
    return privateJson({ message: "تعذّر حساب تكلفة المواد." }, 500);
  }
}
