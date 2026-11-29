import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { getPool, findUserByUsername } from "./db";
import { isCurrency } from "./money";
import { staffActionAllowed } from "./staff-action-access";
import { labOrderGrants, legacyLabOrderCost } from "./staff-access-lab";
import { inStaffPatientScope } from "./staff-clinic-authority";
import { withTransaction } from "./transactions";

const json = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function lookupLabOrderCost(session: SessionPayload, params: URLSearchParams) {
  const rawId = params.get("id") ?? "";
  const id = Number(rawId);
  if (params.size !== 2 || !/^[1-9]\d*$/.test(rawId) || id > 2147483647) {
    return json({ message: "أدخل رقم أمر مختبر صالحًا." }, 400);
  }
  try {
    return await withTransaction(getPool(), async client => {
      const user = session.role === "doctor" ? await findUserByUsername(session.username, client) : null;
      if (!await staffActionAllowed(session, labOrderGrants.cost, legacyLabOrderCost(session.role, user?.permissions), client)) {
        return json({ message: "عرض تكلفة الطلب غير متاح لهذا الحساب." }, 403);
      }
      const { rows: [order] } = await client.query<{ patient_id: number; cost_minor: string | null; cost_currency: string | null }>(
        "SELECT patient_id, cost_minor::text, cost_currency FROM lab_orders WHERE id = $1 FOR SHARE", [id],
      );
      if (!order || !await inStaffPatientScope(session, order.patient_id, client) || session.expiresAt <= Date.now()) {
        return json({ message: "أمر المختبر غير متاح." }, 404);
      }
      if (order.cost_minor === null) return json({ costMinor: null, costCurrency: null }, 200);
      const costMinor = Number(order.cost_minor);
      if (!Number.isSafeInteger(costMinor) || costMinor < 0 || !isCurrency(order.cost_currency)) {
        return json({ message: "تعذّر التحقق من تكلفة الطلب." }, 409);
      }
      return json({ costMinor, costCurrency: order.cost_currency }, 200);
    });
  } catch {
    return json({ message: "تعذّر تحميل تكلفة الطلب." }, 503);
  }
}
