import { staffActionAllowed } from "@/lib/staff-action-access";
import { findUserByUsername } from "@/lib/db";
import { NextResponse } from "next/server";
import { fullLabPriceRow, labPriceCommand } from "@/lib/lab-price-command";
import {
  listLabPricingRules,
  resolveLabOrderPrice,
  CLINIC_TIME_ZONE,
} from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();

  const legacy = session.role === "admin" || (session.role === "doctor"
    && (await findUserByUsername(session.username).catch(() => null))?.permissions?.canViewCostPrices === true);
  if (!await staffActionAllowed(session, "finance.lab-price-list.view", legacy)) {
    return NextResponse.json({ message: "عرض أسعار تكلفة المختبر يتطلب صلاحية الأسعار." }, { status: 403 });
  }
  const { searchParams } = new URL(request.url);
  const partyIdRaw = searchParams.get("partyId");
  const labServiceIdRaw = searchParams.get("labServiceId");
  const resolve = searchParams.get("resolve") === "1" || searchParams.get("resolve") === "true";
  const dateStr = searchParams.get("date");

  const partyId = partyIdRaw ? Number(partyIdRaw) : undefined;
  const labServiceId = labServiceIdRaw ? Number(labServiceIdRaw) : undefined;

  try {
    // استعلام محدد لتحديد السعر الفعال بتاريخ معين
    if (resolve && !legacy) return NextResponse.json({ message: "استعلام تسعير الطلب غير متاح لهذا الحساب." }, { status: 403 });
    if (resolve && partyId && labServiceId) {
      const targetDate = dateStr && DATE_REGEX.test(dateStr) ? dateStr : clinicDateString(new Date(), CLINIC_TIME_ZONE);
      const resolved = await resolveLabOrderPrice(partyId, labServiceId, targetDate);
      return NextResponse.json({ resolved: resolved && { ruleId: resolved.ruleId, costMinor: resolved.costMinor, costCurrency: resolved.costCurrency } }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const rules = await listLabPricingRules(partyId, labServiceId);
    return NextResponse.json({ rules: legacy ? rules.map(fullLabPriceRow) : rules.map(({ partyName, serviceName, costMinor, costCurrency, effectiveFrom, effectiveTo }) =>
      ({ partyName, serviceName, costMinor, costCurrency, effectiveFrom, effectiveTo })) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Failed to list lab pricing rules:", error);
    return NextResponse.json({ message: "تعذّر تحميل جدول تسعير خدمات المختبرات." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return labPriceCommand(await requireSession(), request);
}
