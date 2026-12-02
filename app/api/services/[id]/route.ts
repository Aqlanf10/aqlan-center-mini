import {FinanceLeafDenied,financeLeafDenied,withFinanceLeaf} from "@/lib/finance-leaf-authority";
import {staffActionVisible} from "@/lib/staff-access-types";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getService, insertAuditRow, updateService } from "@/lib/db";
import { SERVICE_AUDIT_FIELDS, auditChanges } from "@/lib/audit-diff";
import { parseAmount, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { canHandleMoney, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { readForeignPrices } from "@/lib/service-foreign-prices";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!staffActionVisible(session,"finance.service-prices.edit",isAdmin(session.role))) {
    return NextResponse.json({ message: "تعديل الأسعار للمدير وحده." }, { status: 403 });
  }

  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم الخدمة غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const patch: {
    name?: string; category?: string | null; priceMinor?: number; isActive?: boolean;
    priceSarMinor?: number | null; priceUsdMinor?: number | null;
  } = {};

  if (typeof source.name === "string") {
    const name = source.name.trim();
    if (!name || name.length > 120) {
      return NextResponse.json({ message: "اكتب اسم الخدمة." }, { status: 400 });
    }
    patch.name = name;
  }
  if (typeof source.category === "string") {
    patch.category = source.category.trim().slice(0, 60) || null;
  }
  if (source.price !== undefined) {
    // (TD-05) الأساس دستوري من الكود — دليل الأسعار بعملته الأساسية.
    const base = CLINIC_BASE_CURRENCY;
    const priceMinor = parseAmount(String(source.price), base);
    if (priceMinor === null) {
      return NextResponse.json({ message: "اكتب سعرًا صحيحًا." }, { status: 400 });
    }
    patch.priceMinor = priceMinor;
  }
  if (typeof source.isActive === "boolean") patch.isActive = source.isActive;
  // (DAY1) سعرها بالسعودي والدولار — قرار المالك: أسعار خاصة بكل عملة.
  const foreign = readForeignPrices(source);
  if (!foreign.ok) return NextResponse.json({ message: foreign.message }, { status: 400 });
  Object.assign(patch, foreign.patch);

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ message: "لا يوجد ما يُحدَّث." }, { status: 400 });
  }

  try {
    return await withFinanceLeaf(session,["finance.service-prices.edit"],true,async client=>{
    const before = await getService(id,client,true);
    const updated = await updateService(id, patch,client);
    if (!updated) return NextResponse.json({ message: "الخدمة غير موجودة." }, { status: 404 });
    // (P1-4) «من رفع سعر هذه الخدمة ومتى؟» — السعر قبل وبعد في سجل التدقيق.
    const changes = auditChanges(
      before as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>,
      SERVICE_AUDIT_FIELDS,
    );
    if (Object.keys(changes).length > 0) {
      await insertAuditRow(client,{
        action: "service.update",
        entity: "service", entityId: id, entityLabel: updated.name,
        details: changes,
        actor: session.username, actorRole: session.role,
      });
    }
    return NextResponse.json(updated);
    });
  } catch (error) {
    if(error instanceof FinanceLeafDenied)return financeLeafDenied();
    if (error instanceof Error && "code" in error && error.code === "23514" &&
        "constraint" in error && error.constraint === "invoiced_service_category_locked") {
      return NextResponse.json({
        message: "استُخدمت هذه الخدمة في فاتورة. للحفاظ على الأجور المسجّلة، أضف خدمة بالفئة الجديدة لاستخدامها في الفواتير القادمة.",
      }, { status: 409 });
    }
    return NextResponse.json({ message: "تعذّر حفظ التعديل." }, { status: 500 });
  }
}
