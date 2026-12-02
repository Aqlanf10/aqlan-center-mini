import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { withTransaction } from "@/lib/transactions";
import { clinicOperationsRole } from "@/lib/staff-access-ops";
import { getPool, updateInventoryItem } from "@/lib/db";
import { inventoryDetailWithLinks } from "@/lib/inventory-domain/read";
import { inventoryMovementForRead } from "@/lib/inventory-domain/presentation";
import { canManageInventory, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const readId = (raw: string): number | null => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** تفصيل بند: الرصيد المشتق، وسجل الحركات، ودفعات الصلاحية بما بقي فيها. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (!clinicOperationsRole(session.role) || !await staffActionAllowed(session, "inventory.references.view", true)) {
    return NextResponse.json({ message: "لا تملك صلاحية عرض سجل حركات المادة." }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const id = readId(rawId);
  if (!id) return NextResponse.json({ message: "رقم البند غير صالح." }, { status: 400 });
  try {
    const {inventoryIntegrationEnabled}=await import("@/lib/inventory-domain/rollout-flag");
    if(inventoryIntegrationEnabled()){
      const {branchItemDetail}=await import("@/lib/inventory-domain/branch-read");
      const {clinicDateString}=await import("@/lib/schedule");const {CLINIC_ZONE_FALLBACK}=await import("@/lib/clinicZone");
      const scoped=await withTransaction(getPool(),client=>branchItemDetail(client,session,id,clinicDateString(new Date(),CLINIC_ZONE_FALLBACK)));
      if(scoped){
        if(!scoped.item)return NextResponse.json({message:"البند غير موجود."},{status:404});
        return NextResponse.json(scoped);
      }
    }
    const detail = await inventoryDetailWithLinks(id);
    if (!detail) return NextResponse.json({ message: "البند غير موجود." }, { status: 404 });
    const prices = await staffActionAllowed(session, "inventory.costs.view", isAdmin(session.role));
    return NextResponse.json({ ...detail, movements: detail.movements.map(movement => inventoryMovementForRead(movement, prices, isAdmin(session.role))) });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل تفاصيل البند." }, { status: 500 });
  }
}

/**
 * تعديل بيانات البند — بياناتُ وصفٍ فقط: الاسم والوحدة والحدّ والتفعيل.
 * لا رصيدًا هنا ولا في أي مسار: الرصيد حصيلةُ حركاتٍ أو مرفوض الدستور (ZONE_D).
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const legacy = canManageInventory(session.role);
  const forbidden = () => NextResponse.json({ message: "لا تملك صلاحية هذا التغيير في المخزون." }, { status: 403 });
  if (!await staffActionAllowed(session, "inventory.items.edit", legacy)
    && !await staffActionAllowed(session, "inventory.items.set-active", legacy)) {
    return NextResponse.json({ message: "تعديل البنود للمدير والاستقبال." }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const id = readId(rawId);
  if (!id) return NextResponse.json({ message: "رقم البند غير صالح." }, { status: 400 });

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  const source = body as Record<string, unknown>;
  const changesState = Object.hasOwn(source, "isActive");
  const changesDetails = !changesState || Object.keys(source).some(key => key !== "isActive");

  const patch: Parameters<typeof updateInventoryItem>[1] = {};
  if (typeof source.name === "string" && source.name.trim()) patch.name = source.name.trim().slice(0, 120);
  if (typeof source.category === "string" && source.category.trim()) patch.category = source.category.trim().slice(0, 40);
  if (typeof source.unit === "string" && source.unit.trim()) patch.unit = source.unit.trim().slice(0, 20);
  if (source.minLevel !== undefined) {
    const minLevel = Number(source.minLevel);
    if (!Number.isFinite(minLevel) || minLevel < 0) {
      return NextResponse.json({ message: "حد الطلب رقمٌ لا يقل عن صفر." }, { status: 400 });
    }
    patch.minLevel = minLevel;
  }
  if (source.note !== undefined) {
    patch.note = typeof source.note === "string" && source.note.trim()
      ? source.note.trim().slice(0, 300) : null;
  }
  if (source.isActive !== undefined) patch.isActive = Boolean(source.isActive);

  try {
    return await withTransaction(getPool(), async client => {
      if (changesDetails && !await staffActionAllowed(session, "inventory.items.edit", legacy, client)) return forbidden();
      if (changesState && !await staffActionAllowed(session, "inventory.items.set-active", legacy, client)) return forbidden();
      const item = await updateInventoryItem(id, patch, session.username, client);
      if (!item) return NextResponse.json({ message: "البند غير موجود." }, { status: 404 });
      if (!clinicOperationsRole(session.role)) return NextResponse.json({ id: item.id, isActive: item.isActive });
      return NextResponse.json(item);
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "historical_unit_change") {
      return NextResponse.json({ code: "historical_unit_change", message: "وحدة الصنف مرتبطة بحركات تاريخية. تحتاج تحويلًا معتمدًا يحفظ معنى الكميات السابقة." }, { status: 409 });
    }
    return NextResponse.json({ message: "تعذّر تعديل البند. أعد المحاولة." }, { status: 500 });
  }
}
