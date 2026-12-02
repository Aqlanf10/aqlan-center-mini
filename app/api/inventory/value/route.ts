import { NextResponse } from "next/server";
import { readInventoryValuation } from "@/lib/inventory-domain/read";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { isAdmin } from "@/lib/roles";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * قيمةُ ما في المخزن — **للمدير وحده**. (من مستودع الوكيل الآخر.)
 *
 * فهي تكشف ما اشترى المركز وبكم، كأسعار المختبر وسقوف المصروف. والطبيب يحتاج
 * الرصيد ليعرف أتكفي المادّة، ولا يحتاج ثمنها.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!await staffActionAllowed(session, "inventory.costs.view", isAdmin(session.role))) {
    return NextResponse.json({ message: "لا تملك صلاحية عرض قيمة المخزون." }, { status: 403 });
  }
  try {
    // (TD-05) الأساس دستوري من الكود — والعملة تخرج مع الأرقام كما هي:
    // شاشةٌ تفترض الريال تعرض دولارًا على أنه ريال.
    const baseCurrency = CLINIC_BASE_CURRENCY;
    const {inventoryIntegrationEnabled}=await import("@/lib/inventory-domain/rollout-flag");
    if(inventoryIntegrationEnabled()){
      const {branchLocationScope}=await import("@/lib/inventory-domain/stock-branches");
      const {withTransaction}=await import("@/lib/transactions");const {getPool}=await import("@/lib/db");
      const limited=await withTransaction(getPool(),client=>branchLocationScope(client,session,"read"));
      if(limited!==null)return NextResponse.json({message:"تجميع القيمة لجميع الفروع يحتاج صلاحية التجميع."},{status:403});
    }
    const valuation = await readInventoryValuation();
    return NextResponse.json({ ...valuation, baseCurrency });
  } catch {
    return NextResponse.json({ message: "تعذّر حساب قيمة المخزون." }, { status: 500 });
  }
}
