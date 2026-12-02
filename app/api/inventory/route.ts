import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  createInventoryItem, getPool, inventoryAlerts, listInventoryItems,
} from "@/lib/db";
import { itemCategoryLabel } from "@/lib/inventory";
import { clinicDateString } from "@/lib/schedule";
import { canManageInventory } from "@/lib/roles";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { clinicOperationsRole } from "@/lib/staff-access-ops";
import { withTransaction } from "@/lib/transactions";
import { requireSession } from "@/lib/session";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const forbidden = () => NextResponse.json({ message: "لا تملك صلاحية هذه العملية في المخزون." }, { status: 403 });

/** قائمة المخزون مع التنبيهات — القراءة لكل من دخول البرنامج: المخزون ليس سرًّا. */
export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  const legacy = clinicOperationsRole(session.role);
  if (!await staffActionAllowed(session, "inventory.references.view", legacy)) return forbidden();
  try {
    const {branchOverview}=await import("@/lib/inventory-domain/branch-read");
    const {inventoryIntegrationEnabled}=await import("@/lib/inventory-domain/rollout-flag");
    const today=clinicDateString(new Date(),CLINIC_ZONE_FALLBACK);
    const scoped=inventoryIntegrationEnabled()?await withTransaction(getPool(),client=>branchOverview(client,session,today)):null;
    const [items, alerts] = scoped?[scoped.items,scoped.alerts] as const:await Promise.all([
      listInventoryItems(),
      inventoryAlerts(clinicDateString(new Date(), CLINIC_ZONE_FALLBACK)),
    ]);
    const visibleItems = legacy ? items : items.map(({ id, name, category, unit, minLevel, balance, status, isActive }) =>
      ({ id, name, category, unit, minLevel, balance, status, isActive }));
    const trackedSourcesEnabled=inventoryIntegrationEnabled() && await (await import("@/lib/inventory-domain/stock-issue")).stockSchemaReady(getPool());
    return NextResponse.json({ items: visibleItems, alerts, ...(trackedSourcesEnabled?{trackedSourcesEnabled:true}:{}) });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المخزون." }, { status: 500 });
  }
}

/** بند جديد — للمدير والاستقبال. البداية بلا رصيد: أول حركة إدخال موثَّق. */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!await staffActionAllowed(session, "inventory.items.create", canManageInventory(session.role))) {
    return NextResponse.json(
      { message: "بنود المخزون للمدير والاستقبال — الطبيب يسجّل الاستهلاك على البنود القائمة." },
      { status: 403 },
    );
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim().slice(0, 120) : "";
  if (!name) {
    return NextResponse.json({ message: "اكتب اسم البند." }, { status: 400 });
  }
  const category = typeof source.category === "string" && source.category.trim()
    ? source.category.trim().slice(0, 40) : "other";
  const unit = typeof source.unit === "string" && source.unit.trim()
    ? source.unit.trim().slice(0, 20) : "وحدة";
  const minLevel = Number(source.minLevel);
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;
  if (!Number.isFinite(minLevel) || minLevel < 0) {
    return NextResponse.json({ message: "حد الطلب رقمٌ لا يقل عن صفر." }, { status: 400 });
  }

  try {
    return await withTransaction(getPool(), async client => {
      if (!await staffActionAllowed(session, "inventory.items.create", canManageInventory(session.role), client)) return forbidden();
      const item = await createInventoryItem({
        name, category, unit, minLevel, note, createdBy: session.username,
      }, client);
      return NextResponse.json({ ...item, categoryLabel: itemCategoryLabel(item.category) }, { status: 201 });
    });
  } catch {
    return NextResponse.json({ message: "تعذّر إنشاء البند. أعد المحاولة." }, { status: 500 });
  }
}
