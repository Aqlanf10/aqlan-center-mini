import { NextResponse } from "next/server";
import { getPool, type DbClient } from "@/lib/db";
import { readJsonBody, bodyErrorResponse } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { withIsolation } from "@/lib/transactions";
import { isCurrency } from "@/lib/money";
import {
  createAnnualSettlementService,
  type SettlementCommand,
} from "@/lib/inventory-domain/annual-settlement";
import { InventoryDomainError } from "@/lib/inventory-domain/quantities";
import { inventoryIntegrationEnabled } from "@/lib/inventory-domain/rollout";
import { withStageInventoryTargetProof } from "@/lib/inventory-domain/stage-target-proof";
import type { InventoryActor } from "@/lib/inventory-domain/procurement-store";

export const dynamic = "force-dynamic";
type Service = ReturnType<typeof createAnnualSettlementService>;
async function run(
  work: (c: DbClient, service: Service, a: InventoryActor) => Promise<unknown>,
) {
  if (!inventoryIntegrationEnabled())
    return NextResponse.json(
      { message: "دورة العهد غير مفعّلة." },
      { status: 404 },
    );
  const session = await requireSession();
  if (!session)
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401 });
  try {
    const value = await withStageInventoryTargetProof(async (proof) => {
      const service = createAnnualSettlementService(
        async (c) => (await proof?.current(c, session)) ?? null,
      );
      const execute = () =>
        withIsolation(getPool(), "SERIALIZABLE", (c) =>
          work(c, service, { ...session, session }),
        );
      try {
        return await execute();
      } catch (error) {
        if ((error as { code?: string })?.code === "40001") return execute();
        throw error;
      }
    });
    return NextResponse.json(value, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InventoryDomainError) {
      const status =
        error.code.includes("forbidden") ||
        error.code === "independent_review_required"
          ? 403
          : ["settlement_target_unavailable", "schema_not_ready"].includes(
                error.code,
              )
            ? 503
            : error.code.startsWith("invalid_")
              ? 400
              : 409;
      return NextResponse.json(
        {
          code: error.code,
          message:
            status === 503
              ? "تتطلب التسوية مخططاً معتمداً وهوية تنفيذ موثّقة."
              : status === 403
                ? "لا تملك صلاحية هذه العملية."
                : "تعذّرت العملية. راجع المستندات وحدّث الكشف.",
        },
        { status },
      );
    }
    if (
      ["23505", "40001", "40P01"].includes(
        (error as { code?: string })?.code ?? "",
      )
    )
      return NextResponse.json(
        { message: "تغيّر المستند أثناء المراجعة. حدّث الكشف." },
        { status: 409 },
      );
    return NextResponse.json(
      { message: "تعذّر تحميل مستند التسوية." },
      { status: 500 },
    );
  }
}
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const currency = q.get("currency");
  if (!isCurrency(currency))
    return NextResponse.json({ message: "اختر عملة الكشف." }, { status: 400 });
  return run((c, s, a) =>
    s.read(c, a, {
      doctorId: Number(q.get("doctorId")),
      year: Number(q.get("year")),
      currency,
    }),
  );
}
export async function POST(req: Request) {
  let input: unknown;
  try {
    input = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
  } catch (e) {
    return (
      bodyErrorResponse(e) ??
      NextResponse.json({ message: "مستند غير صالح." }, { status: 400 })
    );
  }
  return run((c, s, a) => s.command(c, a, input as SettlementCommand));
}
