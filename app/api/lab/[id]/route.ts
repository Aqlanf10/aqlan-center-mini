import { canAccessPatient } from "@/lib/patient-access";
import { visibleLabOrderEvents } from "@/lib/lab-event-visibility";
import { labClinicalEditProblem, parseLabClinicalSnapshot } from "@/lib/lab-clinical-edit";
import { parseLabShadeSpecification } from "@/lib/lab-shades";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  findUserByUsername, deleteLabOrder,
  getLabOrderById,
  getSettings,
  labOrderEvents,
  recordAudit,
  setLabOrderDueDate,
  setLabOrderStatus,
  updateLabOrderAccounting,
  updateLabOrderShades,
  updateLabOrderClinical,
} from "@/lib/db";
import { canHandleMoney, isAdmin } from "@/lib/roles";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { isCurrency, parseAmount, type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { rateFromSettings } from "@/lib/settings";
import { clinicalLabOrder, type LabOrder, type LabOrderStatus } from "@/lib/lab";
import { isLabAccountingRate } from "@/lib/lab-accounting-edit";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/* المختبرات السنية V2: في طور التصنيع والإعادة حالتان كاملتان — بلا `needed`
 * (يولّده توقيع الزيارة وحده) ولا قفزات إلى الوراء. */
const STATUSES: LabOrderStatus[] = [
  "needed", "sent", "in_progress", "received", "delivered", "remake", "cancelled",
];

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canEditLabOrders"))) {
    return receptionPermissionDenied("canEditLabOrders");
  }
  if ((session.role === "doctor" || session.role === "admin") && !(await hasLiveStaffRolePermission(session, "canEditLabOrders"))) {
    return staffRolePermissionDenied(session.role, "canEditLabOrders");
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم العمل غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  try {
    const orderResponse = async (order: LabOrder) => {
      const costs = (session.role === "admin" && await hasLiveStaffRolePermission(session, "canViewCostPrices")) || (session.role === "doctor" && (await findUserByUsername(session.username))?.permissions?.canViewCostPrices === true);
      return NextResponse.json(costs ? order : clinicalLabOrder(order));
    };
    if (source.action === "update_clinical") {
      if (!["admin", "doctor", "reception"].includes(session.role)) return NextResponse.json({ message: "غير مصرح بتصحيح الإرسالية." }, { status: 403 });
      const clinical = parseLabClinicalSnapshot(source.clinical);
      const expectedClinical = parseLabClinicalSnapshot(source.expectedClinical);
      if (!clinical || !expectedClinical) return NextResponse.json({ message: "بيانات الإرسالية أو نسختها السابقة غير صالحة." }, { status: 400 });
      const problem = labClinicalEditProblem(clinical, expectedClinical);
      if (problem) return NextResponse.json({ message: problem }, { status: 400 });
      const result = await updateLabOrderClinical(id, { clinical, expectedClinical, session });
      if (result === "forbidden") return NextResponse.json({ message: "غير مصرح لهذا المريض أو الطبيب." }, { status: 403 });
      if (result === "not_found") return NextResponse.json({ message: "الإرسالية غير موجودة." }, { status: 404 });
      if (result === "invalid") return NextResponse.json({ message: "بيانات الطبيب أو المعمل أو الأسنان غير صالحة؛ أعد مراجعتها." }, { status: 400 });
      if (result === "financial_doctor_locked") return NextResponse.json({ message: "تغيير الطبيب قد يعيد توزيع العمولة التاريخية؛ لهذه الإرسالية أثر مالي أو فاتورة مرتبطة ويحتاج تصحيح الطبيب مراجعة مالية مستقلة." }, { status: 409 });
      if (result === "financial_lab_locked") return NextResponse.json({ message: "للإرسالية تكلفة أو التزام مالي؛ تغيير المعمل يحتاج مراجعة الربط المالي أولًا ولا يُنفّذ من التصحيح السريري." }, { status: 409 });
      if (result === "conflict") return NextResponse.json({ message: "تغيّرت الإرسالية منذ فتحها؛ أغلق النافذة وأعد تحميلها قبل التصحيح." }, { status: 409 });
      return NextResponse.json({ ok: true });
    }

    if (source.action === "complete_prescription") {
      const { completeLabPrescription, LabPrescriptionError } = await import("@/lib/lab-prescription-write");
      try {
        const result = await completeLabPrescription(
          id,
          source.prescription,
          typeof source.expected === "string" ? source.expected : "",
          source.dispatch === true,
          session,
        );
        return NextResponse.json(result);
      } catch (error) {
        if (error instanceof LabPrescriptionError) {
          return NextResponse.json({ message: error.message }, { status: error.status });
        }
        throw error;
      }
    }

    if (source.action === "update_shade") {
      if (!["admin", "doctor", "reception"].includes(session.role)) return NextResponse.json({ message: "غير مصرح بتعديل ألوان المعمل." }, { status: 403 });
      const next = parseLabShadeSpecification(source.shadeSpecification);
      const expected = parseLabShadeSpecification(source.expectedShadeSpecification);
      if (!next.ok || !expected.ok) return NextResponse.json({ message: "مواصفات الألوان أو نسختها السابقة غير صالحة." }, { status: 400 });
      const result = await updateLabOrderShades(id, { shadeSpecification: next.value, expectedShadeSpecification: expected.value, session });
      if (result === "forbidden") return NextResponse.json({ message: "غير مصرح لهذا المريض." }, { status: 403 });
      if (result === "not_found") return NextResponse.json({ message: "الإرسالية غير موجودة." }, { status: 404 });
      if (result === "invalid") return NextResponse.json({ message: "الألوان تخص أسنانًا غير موجودة في الإرسالية؛ راجع الاختيار." }, { status: 400 });
      if (result === "conflict") return NextResponse.json({ message: "تغيّرت الألوان منذ فتح الإرسالية؛ أعد تحميلها قبل التعديل." }, { status: 409 });
      return NextResponse.json({ ok: true, shadeSpecification: next.value });
    }

    /* سجل أحداث الطلب (المختبرات V2) — قبل أي تغيير أو بدونه عند الطلب المجرد. */
    if (source.action === "events") {
      if (session.role !== "admin" && session.role !== "doctor") {
        return NextResponse.json({ message: "سجل المختبر السريري للطبيب المخوّل والإدارة." }, { status: 403 });
      }
      const order = await getLabOrderById(id);
      if (!order || !await canAccessPatient(session, order.patientId)) {
        return NextResponse.json({ message: "الإرسالية غير متاحة." }, { status: 404 });
      }
      const admin = session.role === "admin";
      const permissions = admin ? null : (await findUserByUsername(session.username))?.permissions;
      const events = visibleLabOrderEvents(await labOrderEvents(id), {
        costs: admin ? await hasLiveStaffRolePermission(session, "canViewCostPrices") : permissions?.canViewCostPrices === true,
        expenses: admin ? await hasLiveStaffRolePermission(session, "canViewExpenses") : permissions?.canViewExpenses === true,
        allPatients: admin || permissions?.canViewAllPatients === true,
      });
      return NextResponse.json({ events }, { headers: { "Cache-Control": "private, no-store" } });
    }

    /* إجراءات الربط المحاسبي والترحيل النهائي (بنود المصروفات): تحديث البند
     * والحسابين، أو ترحيل نهائي، أو إلغاء ترحيل — عمل المسؤول المالي. */
    if (source.action === "update_accounting" || source.action === "post" || source.action === "unpost") {
      if (!canHandleMoney(session.role)) {
        return NextResponse.json({ message: "الربط والترحيل المحاسبي للإدارة والاستقبال." }, { status: 403 });
      }
      if ((session.role === "admin" || session.role === "reception") &&
        !(await hasLiveStaffRolePermission(session, "canManageLabAccounting"))) {
        return staffRolePermissionDenied(session.role, "canManageLabAccounting");
      }
      const isPosted =
        source.action === "post"
          ? true
          : source.action === "unpost"
            ? false
            : source.isPosted !== undefined
              ? Boolean(source.isPosted)
              : undefined;

      const expenseCategoryIdRaw = Number(source.expenseCategoryId);
      const expenseCategoryId =
        Number.isInteger(expenseCategoryIdRaw) && expenseCategoryIdRaw > 0
          ? expenseCategoryIdRaw
          : source.expenseCategoryId === null
            ? null
            : undefined;

      const expenseAccountCode =
        typeof source.expenseAccountCode === "string" && source.expenseAccountCode.trim()
          ? source.expenseAccountCode.trim().slice(0, 10)
          : undefined;

      const payableAccountCode =
        typeof source.payableAccountCode === "string" && source.payableAccountCode.trim()
          ? source.payableAccountCode.trim().slice(0, 10)
          : undefined;

      let costMinor: number | null | undefined = undefined;
      let costCurrency: Currency | undefined = undefined;
      let exchangeRate: number | undefined = undefined;
      if (source.cost !== undefined && String(source.cost).trim() !== "") {
        const curr = typeof source.costCurrency === "string" ? source.costCurrency : "YER";
        costCurrency = isCurrency(curr) ? curr : "YER";
        costMinor = parseAmount(String(source.cost), costCurrency);
        if (costMinor === null || costMinor < 0) {
          return NextResponse.json({ message: "اكتب تكلفة صحيحة أو اتركها فارغة." }, { status: 400 });
        }
        // سعر الصرف من الإعدادات عند تغيّر التكلفة بعملة أجنبية — لا سعرَ افتراضيًّا.
        const settings = await getSettings();
        // (TD-05) الأساس دستوري من الكود — والإعدادات لأسعار الصرف.
        const baseCurrency: Currency = CLINIC_BASE_CURRENCY;
        const rate = costCurrency === baseCurrency ? 1 : rateFromSettings(settings, costCurrency, baseCurrency);
        exchangeRate = rate != null && rate > 0 ? rate : undefined;
        // Optional UI quote fence; unchanged-money requests omit all these fields.
        // The server still owns the current rate and the existing writer owns money.
        if (source.expectedExchangeRate !== undefined) {
          if (!isLabAccountingRate(source.expectedExchangeRate)) {
            return NextResponse.json({ code: "lab_accounting_rate_invalid", message: "سعر معاينة غير صالح. أعد تحميل المعاينة." }, { status: 400 });
          }
          if (!isLabAccountingRate(exchangeRate) || source.expectedExchangeRate !== exchangeRate) {
            return NextResponse.json({ code: "lab_accounting_rate_changed", message: "تغيّر سعر الصرف أو تعذّر التحقق منه. حدّث المعاينة وراجعها قبل الحفظ." }, { status: 409 });
          }
        }
      } else if (source.cost === null || source.cost === "") {
        costMinor = null;
      }

      const updated = await updateLabOrderAccounting(id, {
        authorize: async client => {
          const active = await revalidateSessionInTransaction(session, client);
          if (!active || !canHandleMoney(active.role)) return false;
          if (active.role === "admin" || active.role === "reception") {
            return await hasLiveStaffRolePermission(active, "canEditLabOrders", client) &&
              await hasLiveStaffRolePermission(active, "canManageLabAccounting", client);
          }
          return false;
        },
        expenseCategoryId,
        expenseAccountCode,
        payableAccountCode,
        isPosted,
        costMinor,
        costCurrency,
        exchangeRate,
        actor: session.username,
        actorRole: session.role,
      });

      if (!updated) {
        return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404 });
      }
      return await orderResponse(updated);
    }

    if (typeof source.dueDate === "string") {
      if (!DATE_PATTERN.test(source.dueDate)) {
        return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
      }
      const updated = await setLabOrderDueDate(id, source.dueDate, session.username, session);
      if (!updated) {
        return NextResponse.json(
          { message: "لا يمكن تأجيل عمل وصل أو أُلغي." },
          { status: 409 },
        );
      }
      return await orderResponse(updated);
    }

    const status = typeof source.status === "string" ? source.status : "";
    if (!STATUSES.includes(status as LabOrderStatus)) {
      return NextResponse.json({ message: "حالة غير معروفة." }, { status: 400 });
    }
    // Sent work still requires an administrator to cancel; cancellation does not waive debt.
    if (status === "cancelled") {
      if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canCancelLabOrders"))) {
        return staffRolePermissionDenied(session.role, "canCancelLabOrders");
      }
      const existing = await getLabOrderById(id);
      if (existing && existing.status !== "needed" && !isAdmin(session.role)) {
        return NextResponse.json(
          { message: "إلغاء إرسالية أُرسلت للمختبر للمدير وحده." },
          { status: 403 },
        );
      }
    }
    const updated = await setLabOrderStatus(id, status as LabOrderStatus, {
      session,
      actor: session.username,
      actorRole: session.role,
      notes: typeof source.note === "string" && source.note.trim() ? source.note.trim().slice(0, 300) : null,
    });
    if (!updated) {
      // الرفض هنا يعني أن جهازًا آخر سبقنا، أو أن الانتقال غير منطقي (مركَّب ثم مُرسَل).
      return NextResponse.json(
        { message: "حالة العمل تغيّرت من جهاز آخر. حدّثت القائمة — راجعها." },
        { status: 409 },
      );
    }
    if (status === "cancelled") {
      await recordAudit({
        action: "lab_order.cancel",
        entity: "lab_order",
        entityId: id,
        entityLabel: `${updated.patientName} — ${updated.workType}`,
        details: {
          labName: updated.labName,
          teeth: updated.toothNumbers ?? null,
          costMinor: updated.costMinor ?? null,
          costCurrency: updated.costCurrency ?? null,
          note: typeof source.note === "string" ? source.note.slice(0, 300) : null,
        },
        actor: session.username,
        actorRole: session.role,
      });
    }
    return await orderResponse(updated);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "lab_order_accounting_forbidden") return staffRolePermissionDenied(session.role, "canManageLabAccounting");
    if (code === "LAB_PATIENT_SCOPE_DENIED") return NextResponse.json({ message: "الإرسالية غير متاحة." }, { status: 403 });
    if (code === "lab_order_accounting_price_invalid") return NextResponse.json({ code, message: "التكلفة المعدّلة يجب أن تكون مبلغًا موجبًا؛ لا يمكن مسح الالتزام المالي من هذا الإجراء." }, { status: 400 });
    const accountingConflicts: Record<string, string> = {
      lab_order_accounting_settled: "للإرسالية أثر سداد؛ لا يمكن تغيير بياناتها المالية. راجع التسوية المحاسبية دون تعديل المدفوعات السابقة.",
      lab_order_accounting_period_locked: "الفترة المالية للإرسالية مقفلة؛ لا يمكن تعديل بياناتها المالية.",
      lab_order_accounting_busy: "تُحدّث بيانات الإرسالية أو سدادها الآن؛ أعد تحميلها ثم حاول مجددًا.",
      lab_order_accounting_link_invalid: "ربط الالتزام المالي للإرسالية غير متسق؛ راجعه قبل التعديل.",
    };
    if (accountingConflicts[code]) return NextResponse.json({ code, message: accountingConflicts[code] }, { status: 409 });
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء. أعد المحاولة." }, { status: 500 });
  }
}

/* الحذف الدائم لمسودة لم تُرسل ولم تدخل الحسابات؛ الإلغاء التشغيلي مسار منفصل. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "حذف أوامر المختبر للمدير وحده." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canCancelLabOrders"))) {
    return staffRolePermissionDenied(session.role, "canCancelLabOrders");
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم العمل غير صالح." }, { status: 400 });
  }

  let reason: string | null = null;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    const source = (body ?? {}) as Record<string, unknown>;
    if (typeof source.reason === "string" && source.reason.trim()) {
      reason = source.reason.trim().slice(0, 300);
    }
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    /* جسمٌ غير مقروء: يُعامل كغياب السبب — فيُرفض أدناه. */
  }
  /* (FIA-3) سبب الحذف النهائي إلزامي — الإلغاء الطبيعي ليس حذفًا. */
  if (!reason || reason.length < 3) {
    return NextResponse.json({ message: "اكتب سبب الحذف النهائي — يُسجَّل في التدقيق. (للإلغاء الطبيعي استعمل «إلغاء» لا الحذف.)" }, { status: 400 });
  }

  try {
    const result = await deleteLabOrder(id, {
      actor: session.username,
      actorRole: session.role,
      reason,
    });
    if (!result.ok) {
      if (result.reason === "reason_required") {
        return NextResponse.json({ message: "اكتب سبب الحذف النهائي — يُسجَّل في التدقيق." }, { status: 400 });
      }
      if (result.reason === "protected_history") {
        return NextResponse.json(
          { message: "الحذف النهائي لمسودة لم تُرسل ولم تدخل الحسابات فقط. يبقى سجل العمل والتزامه محفوظين." },
          { status: 409 },
        );
      }
      if (result.reason === "settled") {
        return NextResponse.json(
          { message: "التزام هذا العمل مسدَّد بسند صرف — ألغِه سريريًا بدل حذفه ليبقى الأثر المالي." },
          { status: 409 },
        );
      }
      return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404 });
    }
    return NextResponse.json({ message: "حُذف أمر المختبر وسُجِّل في التدقيق." });
  } catch {
    return NextResponse.json({ message: "تعذّر حذف أمر المختبر. أعد المحاولة." }, { status: 500 });
  }
}
