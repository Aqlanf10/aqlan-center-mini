import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { recordReceptionReceiptPrint } from "@/lib/reception-receipt-print";
import { CollectionScopeDenied } from "@/lib/reception-collection-scope";
import { getPayment, getPrescription, recordAudit, recordPrint } from "@/lib/db";
import { getRadiologyRequest, registerRadiologyPrint } from "@/lib/radiology-requests";
import { canAccessPatient } from "@/lib/patient-access";
import { canHandleMoney, canViewMoney, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const DOC_TYPES = ["receipt", "invoice", "voucher", "statement", "prescription", "radiology"] as const;

/**
 * يسجّل طبعة مستند ويقول إن كانت إعادة.
 *
 * يُستدعى عند الضغط على «اطبع» لا عند فتح الصفحة: فتحُ الصفحة للمراجعة ليس طباعة،
 * وعدّه طباعةً يجعل كل سند يُراجَع مرةً يظهر «معاد طبعه» زورًا — فتفقد العلامة معناها.
 */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const docType = String(source.docType ?? "");
  let docId = String(source.docId ?? "");
  if (!(DOC_TYPES as readonly string[]).includes(docType) || !docId) {
    return NextResponse.json({ message: "مستند غير معروف." }, { status: 400 });
  }

  /* الوصفات وثائق سريرية: طباعتها وإعادة طباعتها للطبيب والمدير — والسندات
     المالية للإدارة والاستقبال. فحص النوع قبل فحص الدور. */
  // Reception may print patient receipts, not clinic disbursements.
  // Deny before touching the print counter or append-only audit.
  if (docType === "voucher" && session.role === "reception") {
    return NextResponse.json({ message: "المصروفات غير متاحة للاستقبال." }, { status: 403 });
  }
  if (docType === "receipt" && session.role === "reception") {
    const id = Number(docId);
    if (!/^[1-9]\d*$/.test(docId) || !Number.isSafeInteger(id)) {
      return NextResponse.json({ message: "رقم السند غير صالح." }, { status: 400 });
    }
    try {
      const previous = await recordReceptionReceiptPrint(id, session.username);
      if (previous === null) return NextResponse.json({ message: "السند غير موجود." }, { status: 404 });
      return NextResponse.json({ reprint: previous > 0, previous });
    } catch (error) {
      if (error instanceof CollectionScopeDenied) return NextResponse.json({ message: error.message }, { status: error.status });
      return NextResponse.json({ message: "تعذّر تسجيل طباعة السند. أعد المحاولة." }, { status: 503 });
    }
  }
  if (docType === "radiology") {
    if (!["doctor", "admin"].includes(session.role) || !/^[1-9]\d*$/.test(docId) || !Number.isSafeInteger(Number(docId))) {
      return NextResponse.json({ message: "الطلب غير متاح." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
    }
    if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
      return staffRolePermissionDenied(session.role, "canViewPatients");
    }
    const order = await getRadiologyRequest(Number(docId)).catch(() => null);
    if (!order || !await canAccessPatient(session, order.patientId).catch(() => false)) {
      return NextResponse.json({ message: "الطلب غير متاح." }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
    }
    try {
      return NextResponse.json(await registerRadiologyPrint(order.id, session.username, session.role), { headers: { "Cache-Control": "private, no-store" } });
    } catch {
      return NextResponse.json({ message: "تعذّر تسجيل الطباعة." }, { status: 500, headers: { "Cache-Control": "private, no-store" } });
    }
  }
  if (docType === "prescription") {
    if (!isAdmin(session.role) && session.role !== "doctor") {
      return NextResponse.json({ message: "طباعة الوصفات للطبيب والمدير." }, { status: 403 });
    }
    if (!(await hasLiveStaffRolePermission(session, "canViewPrescriptions"))) {
      return staffRolePermissionDenied(session.role, "canViewPrescriptions");
    }
    // The log must be scoped to the same saved patient document as the print
    // page. Logging is neither issuance nor a record of dispensing medication.
    const rxId = Number(docId);
    if (!/^\d+$/.test(docId) || !Number.isSafeInteger(rxId) || rxId <= 0) {
      return NextResponse.json({ message: "رقم الوصفة غير صالح." }, { status: 400 });
    }
    const saved = await getPrescription(rxId).catch(() => null);
    if (!saved || !await canAccessPatient(session, saved.patientId).catch(() => false)) {
      return NextResponse.json({ message: "الوصفة غير موجودة." }, { status: 404 });
    }
    docId = String(saved.id);
  } else if (!(docType === "receipt" ? canViewMoney(session.role) : canHandleMoney(session.role))) {
    return NextResponse.json({ message: "المستندات المالية للإدارة والاستقبال." }, { status: 403 });
  } else if (session.role === "admin") {
    const adminPerm =
      docType === "invoice"
        ? "canViewInvoices"
        : docType === "voucher"
          ? "canViewExpenses"
          : "canViewPatientPayments";
    if (!(await hasLiveStaffRolePermission(session, adminPerm))) {
      return staffRolePermissionDenied(session.role, adminPerm);
    }
  }

  if (session.role === "cashier") {
    const viewKey = docType === "invoice" ? "canViewInvoices" : docType === "voucher" ? "canViewExpenses" : null;
    if (viewKey && !(await hasLiveStaffRolePermission(session, viewKey))) {
      return staffRolePermissionDenied(session.role, viewKey);
    }
    if (docType === "statement" && session.financeAccess?.viewPatientLedger === false) {
      return staffRolePermissionDenied(session.role, "viewPatientLedger");
    }
  }

  try {
    if (docType === "receipt") {
      const receiptId = Number(docId);
      if (!/^[1-9]\d*$/.test(docId) || !Number.isSafeInteger(receiptId)) {
        return NextResponse.json({ message: "رقم السند غير صالح." }, { status: 400 });
      }
      if (session.role === "cashier" && !(await hasLiveStaffRolePermission(session, "canPrintOwnReceipts"))) {
        return staffRolePermissionDenied(session.role, "canPrintOwnReceipts");
      }
      if (session.role === "accountant" && !(await hasLiveStaffRolePermission(session, "canPrintAllReceipts"))) {
        return staffRolePermissionDenied(session.role, "canPrintAllReceipts");
      }
      const ownedPayment = session.role === "cashier"
        ? await getPayment(receiptId, { username: session.username })
        : await getPayment(receiptId);
      if (!ownedPayment) {
        return NextResponse.json({ message: "السند غير موجود." }, { status: 404 });
      }
    }
    const previous = await recordPrint({ docType, docId, printedBy: session.username });
    if (previous > 0) {
      await recordAudit({
        action: "document.reprint", entity: docType, entityId: docId,
        details: { الطبعة_رقم: previous + 1 },
        actor: session.username, actorRole: session.role,
      });
    }
    return NextResponse.json({ reprint: previous > 0, previous });
  } catch {
    if (docType === "receipt") {
      return NextResponse.json({ message: "تعذّر تسجيل طباعة السند. أعد المحاولة." }, { status: 503 });
    }
    // لا نغيّر سلوك المستندات الأخرى في هذا النقل.
    return NextResponse.json({ reprint: false, previous: 0 });
  }
}
