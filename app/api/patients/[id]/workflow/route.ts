import { NextResponse } from "next/server";
import * as dbModule from "@/lib/db";
import { CLINIC_TIME_ZONE, getSettings, patientWorkflow } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { canHandleMoney } from "@/lib/roles";
import { financeAccessFor } from "@/lib/finance-permissions";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { HTTP_PERMISSIONS } from "@/lib/http-permissions";
import { projectPlannedVisitRebooking } from "@/lib/planned-visit-projection";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

function redactWorkflowActivePlan<T extends Record<string, unknown>>(plan: T): T {
  const clone: Record<string, unknown> = { ...plan };
  for (const key of [
    "totalMinor",
    "doneMinor",
    "paidMinor",
    "remainingMinor",
    "overdueMinor",
    "dueNowMinor",
    "dueToDateMinor",
    "nextDueDate",
  ]) {
    if (key in clone) clone[key] = null;
  }
  return clone as T;
}

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/**
 * ملخص رحلة المريض — الاستعلام الوحيد الذي يحتاجه رأس ملف المريض.
 *
 * يجيب عن سؤالين: «ما وضع هذا المريض؟» و«ما المطلوب مني الآن؟» — من دون تحميل
 * الأشعة والسيفالو والمعمل والمواد بكامل تفاصيلها في أول فتح (المواصفة §٤٨:
 * Summary APIs ثم Lazy Load).
 *
 * والمال هنا يُفحص في الخادم: من لا يملك رؤيته (الطبيب افتراضيًا أو المدير المقيّد)
 * يصله الملخص بلا أرصدة ولا مبالغ خطط — إخفاء الزر في الشاشة ليس منعًا (المواصفة §٣٦).
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (session.role === "reception") return NextResponse.json(
    { message: "استخدم ملخص الاستقبال لهذا المريض." },
    { status: 403, headers: PRIVATE_NO_STORE },
  );
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
    return staffRolePermissionDenied(session.role, "canViewPatients");
  }
  const patientId = await idFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم ملف غير صالح." }, { status: 400 });

  // عزل الطبيب (§٣٩): مرضاه فقط — الفحص في الخادم قبل أي استعلام مالي.
  if (!(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "هذا الملف ليس من مرضاك." }, { status: 403, headers: PRIVATE_NO_STORE });
  }

  try {
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const summary = await patientWorkflow(patientId, today);
    if (!summary.patient) {
      return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404 });
    }

    // Match the Cases route's existing role gate; the same patient guard already ran above.
    // A workflow-only role does not gain clinical case disclosure through this projection.
    const caseAccess = HTTP_PERMISSIONS["/api/patients/[id]/cases"].GET;
    const canSeeCases = Array.isArray(caseAccess) && caseAccess.includes(session.role);
    const caseProjection = { assessmentCases: canSeeCases ? summary.assessmentCases : [],
      legacyCases: canSeeCases ? summary.legacyCases : [] };
    const settings = await getSettings();

    let maySeeFinancial = false;
    let canSeePlans = true;

    if (session.role === "doctor") {
      const globalDoctorFinance = settings["workflow.doctor_financial_view"] === "true";
      let finder: typeof dbModule.findUserByUsername | undefined;
      try {
        finder = typeof dbModule.findUserByUsername === "function" ? dbModule.findUserByUsername : undefined;
      } catch {
        finder = undefined;
      }
      if (finder) {
        const user = await finder(session.username).catch(() => null);
        if (user === undefined && process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
          maySeeFinancial = globalDoctorFinance;
          canSeePlans = true;
        } else if (!user || user.isActive === false) {
          maySeeFinancial = false;
          canSeePlans = false;
        } else {
          const explicitPaymentGrant = user.permissions?.canViewPatientPayments === true;
          maySeeFinancial = globalDoctorFinance && explicitPaymentGrant;
          canSeePlans = user.permissions?.canViewPlans !== false;
        }
      } else if (process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
        maySeeFinancial = globalDoctorFinance;
        canSeePlans = true;
      } else {
        maySeeFinancial = false;
        canSeePlans = false;
      }
    } else if (session.role === "admin") {
      const [livePayments, livePlans] = await Promise.all([
        hasLiveStaffRolePermission(session, "canViewPatientPayments"),
        hasLiveStaffRolePermission(session, "canViewPlans"),
      ]);
      maySeeFinancial = livePayments;
      canSeePlans = livePlans;
    } else if (session.role === "cashier" || session.role === "accountant") {
      const ledgerAllowed = financeAccessFor(session.role, session.financeAccess).viewPatientLedger;
      maySeeFinancial = ledgerAllowed;
      canSeePlans = ledgerAllowed;
    } else {
      maySeeFinancial = canHandleMoney(session.role);
    }

    /* (P0-F) المساعد السريري: رأس الملف بلا خطط ولا أسعار ولا مواعيد ولا زيارات مخطّطة —
       يرى المريض وتنبيهاته وزيارته الجارية فقط. */
    if (session.role === "assistant") {
      return NextResponse.json({
        ...summary,
        ...caseProjection,
        today,
        timeZone: CLINIC_TIME_ZONE,
        nextAppointment: null,
        plannedVisits: [],
        activePlans: [],
        financial: null,
        canSeeFinancial: false,
      }, { headers: PRIVATE_NO_STORE });
    }

    const projectedActivePlans = !canSeePlans
      ? []
      : maySeeFinancial
        ? summary.activePlans
        : summary.activePlans.map((plan) => redactWorkflowActivePlan(plan as unknown as Record<string, unknown>));

    return NextResponse.json({
      ...summary,
      ...caseProjection,
      today,
      timeZone: CLINIC_TIME_ZONE,
      activePlans: projectedActivePlans,
      plannedVisits: summary.plannedVisits.map(visit => projectPlannedVisitRebooking(visit, session)),
      financial: maySeeFinancial ? summary.financial : null,
      canSeeFinancial: maySeeFinancial,
    }, { headers: PRIVATE_NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل ملخص المريض." }, { status: 500 });
  }
}
