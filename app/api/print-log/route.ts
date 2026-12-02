import { expensePermitted } from "@/lib/staff-expense-policy";
import { recordStaffVoucherPrint } from "@/lib/staff-expense-command";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { recordStaffReceiptPrint } from "@/lib/reception-receipt-print";
import { CollectionScopeDenied } from "@/lib/reception-collection-scope";
import { recordAudit, recordPrint } from "@/lib/db";
import { PrescriptionPrintDenied, recordPrescriptionPrint } from "@/lib/prescription-print-log";
import { canPrintSavedPrescription } from "@/lib/staff-prescription-print";
import { StaffAccessError } from "@/lib/staff-access-error";
import { canHandleMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DOC_TYPES = ["receipt", "invoice", "voucher", "statement", "prescription"] as const;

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
  const docId = String(source.docId ?? "");
  if (!(DOC_TYPES as readonly string[]).includes(docType) || !docId) {
    return NextResponse.json({ message: "مستند غير معروف." }, { status: 400 });
  }

  /* الوصفات وثائق سريرية: طباعتها وإعادة طباعتها للطبيب والمدير — والسندات
     المالية للإدارة والاستقبال. فحص النوع قبل فحص الدور. */
  if (docType === "voucher") {
    if (!expensePermitted(session,"print")) return NextResponse.json({message:"طباعة سندات الصرف غير مصرح بها."},{status:403});
    if (!/^[1-9]\d*$/.test(docId) || Number(docId)>2147483647) return NextResponse.json({message:"رقم السند غير صالح."},{status:400});
    try {
      const previous = await recordStaffVoucherPrint(session, Number(docId));
      if (previous === null) return NextResponse.json({message:"سند الصرف غير موجود."},{status:404});
      return NextResponse.json({reprint:previous>0,previous});
    } catch (error) {
      if (error instanceof StaffAccessError) return NextResponse.json({message:error.message},{status:error.status});
      return NextResponse.json({message:"تعذّر التحقق من طباعة سند الصرف."},{status:503});
    }
  }
  if (docType === "invoice" && (session.staffAccessOverrides?.["finance.invoices.view"] !== undefined
    || session.staffAccessOverrides?.["finance.invoices.print"] !== undefined)) {
    if (!/^[1-9]\d*$/.test(docId) || Number(docId)>2147483647) return NextResponse.json({message:"رقم الفاتورة غير صالح."},{status:400});
    try {
      const {recordEmployeeInvoicePrint} = await import("@/lib/staff-financial-documents");
      const previous = await recordEmployeeInvoicePrint(session,Number(docId));
      if (previous === null) return NextResponse.json({message:"الفاتورة غير موجودة."},{status:404});
      return NextResponse.json({reprint:previous>0,previous});
    } catch (error) {
      if (error instanceof StaffAccessError) return NextResponse.json({message:error.message},{status:error.status});
      return NextResponse.json({message:"تعذّر التحقق من طباعة الفاتورة."},{status:503});
    }
  }
  if (docType === "receipt") {
    const id = Number(docId);
    if (!/^[1-9]\d*$/.test(docId) || !Number.isSafeInteger(id)) {
      return NextResponse.json({ message: "رقم السند غير صالح." }, { status: 400 });
    }
    try {
      const previous = await recordStaffReceiptPrint(id, session);
      if (previous === null) return NextResponse.json({ message: "السند غير موجود." }, { status: 404 });
      return NextResponse.json({ reprint: previous > 0, previous });
    } catch (error) {
      if (error instanceof CollectionScopeDenied) return NextResponse.json({ message: error.message }, { status: error.status });
      return NextResponse.json({ message: "تعذّر تسجيل طباعة السند. أعد المحاولة." }, { status: 503 });
    }
  }
  if (docType === "prescription") {
    if (!canPrintSavedPrescription(session)) {
      return NextResponse.json({ message: "لا تملك صلاحية طباعة الوصفة المحفوظة." }, { status: 403 });
    }
    const id = Number(docId);
    if (!/^[1-9]\d*$/.test(docId) || !Number.isSafeInteger(id) || id > 2147483647) {
      return NextResponse.json({ message: "رقم الوصفة غير صالح." }, { status: 400 });
    }
    try {
      const previous = await recordPrescriptionPrint(id, session);
      return NextResponse.json({ reprint: previous > 0, previous });
    } catch (error) {
      if (error instanceof PrescriptionPrintDenied) return NextResponse.json({ message: error.message }, { status: error.status });
      return NextResponse.json({ message: "تعذّر التحقق من طباعة الوصفة. أعد المحاولة." }, { status: 503 });
    }
  } else if (!canHandleMoney(session.role)) {
    return NextResponse.json({ message: "المستندات المالية للإدارة والاستقبال." }, { status: 403 });
  }

  try {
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
    // الطباعة لا تُمنع لتعذّر التسجيل: ورقةٌ بلا علامة أهون من مريض بلا سند.
    return NextResponse.json({ reprint: false, previous: 0 });
  }
}
