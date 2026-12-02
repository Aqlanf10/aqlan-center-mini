import {FinanceLeafDenied,financeLeafDenied,withFinanceLeaf} from "@/lib/finance-leaf-authority";
import {staffActionVisible} from "@/lib/staff-access-types";
import { invoicePriceQuote } from "@/lib/invoice-price-quote";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createService, getSettingsInTransaction, listServices, insertAuditRow } from "@/lib/db";
import { SERVICE_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { parseAmount, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { canHandleMoney, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { readForeignPrices } from "@/lib/service-foreign-prices";
import { catalogPricesByCurrency, foreignRatesFromSettings } from "@/lib/service-pricing";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  /* صلاحيات الوكيل المساعد: لائحة الأسعار من «المالية المخفية» — الطبيب يراها
     بتصريح المدير فقط (بعض المراكز تُبعد أسعارها عن أطبائها المتعاونين). */
  const includeInactive = new URL(request.url).searchParams.get("all") === "1";
  try {
    return await withFinanceLeaf(session,["finance.service-prices.view"],false,async client=>{
    const [services, settings, invoiceSettings] = await Promise.all([listServices(includeInactive,client), getSettingsInTransaction(client),
      canHandleMoney(session.role) ? getSettingsInTransaction(client,{requireStoredExchangeRates:true}) : Promise.resolve(null)]);
    // (DAY1) سعر كل خدمة بكل عملة كما ستُسعَّر في الزيارة — الخاص أو المحوَّل بسعر الصرف.
    const rates = foreignRatesFromSettings(settings);
    return NextResponse.json(services.map((service) => ({
      ...service,
      priceIn: catalogPricesByCurrency(service, rates),
      ...(invoiceSettings ? { invoiceQuotes: Object.fromEntries((["YER", "SAR", "USD"] as const).map(currency => [currency, invoicePriceQuote(service, currency, foreignRatesFromSettings(invoiceSettings))])) } : {}),
    })));
    });
  } catch(error) {
    if(error instanceof FinanceLeafDenied)return financeLeafDenied();
    return NextResponse.json({ message: "تعذّر تحميل قائمة الأسعار." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  // قائمة الأسعار تحكم كل فاتورة بعدها، فتحريرها للمدير وحده.
  if (!staffActionVisible(session,"finance.service-prices.edit",isAdmin(session.role))) {
    return NextResponse.json({ message: "تعديل الأسعار للمدير وحده." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ message: "اكتب اسم الخدمة." }, { status: 400 });
  }
  // (TD-05) الأساس دستوري من الكود — دليل الأسعار بعملته الأساسية.
  const base = CLINIC_BASE_CURRENCY;
  const priceMinor = parseAmount(String(source.price ?? ""), base);
  if (priceMinor === null) {
    return NextResponse.json({ message: "اكتب سعرًا صحيحًا." }, { status: 400 });
  }
  const category = typeof source.category === "string" && source.category.trim()
    ? source.category.trim().slice(0, 60) : null;

  const foreign = readForeignPrices(source);
  if (!foreign.ok) return NextResponse.json({ message: foreign.message }, { status: 400 });

  try {
    return await withFinanceLeaf(session,["finance.service-prices.edit"],true,async client=>{
    const service = await createService({ name, category, priceMinor, ...foreign.patch },client);
    // (P1-4) قائمة الأسعار تحكم كل فاتورة: إضافة خدمةٍ بسعرها تُدقَّق.
    await insertAuditRow(client,{
      action: "service.create",
      entity: "service", entityId: service.id, entityLabel: service.name,
      details: auditSnapshot(service as unknown as Record<string, unknown>, SERVICE_AUDIT_FIELDS),
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(service, { status: 201 });
    });
  } catch(error) {
    if(error instanceof FinanceLeafDenied)return financeLeafDenied();
    return NextResponse.json({ message: "تعذّر حفظ الخدمة." }, { status: 500 });
  }
}
