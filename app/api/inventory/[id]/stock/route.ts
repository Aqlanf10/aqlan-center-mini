import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { InventoryDomainError } from "@/lib/inventory-domain/quantities";
import { stockIssueValue } from "@/lib/inventory-domain/stock-issue-value";
import { readSettlementLotCost } from "@/lib/inventory-domain/patient-consumption-cost";
import { withStageInventoryTargetProof } from "@/lib/inventory-domain/stage-target-proof";
import { readBranchTransfers, runBranchCommand, type BranchInput } from "@/lib/inventory-domain/stock-branches";
import { recordStockKit, type StockKitInput } from "@/lib/inventory-domain/stock-kit";
import { controlStock, readStockControl, type StockControlInput } from "@/lib/inventory-domain/stock-control";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

async function handle(request: Request, context: Context) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });
  const itemId = Number((await context.params).id);
  if (!Number.isSafeInteger(itemId) || itemId <= 0)
    return NextResponse.json({ message: "المادة غير صالحة." }, { status: 400 });
  try {
    let input: StockControlInput | StockKitInput | BranchInput | undefined;
    if (request.method === "POST") {
      const value = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
      if (!value || Array.isArray(value) || typeof value !== "object")
        return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
      input = value as StockControlInput;
    }
    const movement = new URL(request.url).searchParams.get("movement");
    if (!input && movement != null) {
      const movementId = Number(movement);
      if (!Number.isSafeInteger(movementId) || movementId <= 0)
        return NextResponse.json({ message: "الحركة غير صالحة." }, { status: 400 });
      const value = await withStageInventoryTargetProof((proof) =>
        withTransaction(getPool(), async (client) => {
          await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          const binding = await proof?.current(client, session);
          return stockIssueValue(
            client,
            session,
            itemId,
            movementId,
            readSettlementLotCost,
            binding
              ? {
                  actorUserId: session.userId,
                  username: session.username,
                  realmId: binding.realmId,
                  subjectId: binding.subjectId,
                }
              : null,
          );
        }),
      );
      return NextResponse.json(value);
    }
    const result = await withTransaction(getPool(), async (client) => {
      if (!input && new URL(request.url).searchParams.get("view") === "branches")
        return readBranchTransfers(client, session, itemId);
      if (input && typeof input.command === "string" && input.command.startsWith("branch."))
        return runBranchCommand(client, session, itemId, input as BranchInput);
      if (!input) return readStockControl(client, session, itemId);
      if (input.command === "package.open" || input.command === "kit.decompose")
        return recordStockKit(client, session, itemId, input as StockKitInput);
      return controlStock(client, session, itemId, input as StockControlInput);
    });
    return NextResponse.json(result, { status: input ? 201 : 200 });
  } catch (error) {
    const bodyError = bodyErrorResponse(error);
    if (bodyError) return bodyError;
    if (error instanceof InventoryDomainError)
      return NextResponse.json(
        { code: error.code, message: error.message },
        {
          status: [
            "operation_forbidden",
            "actor_forbidden",
            "location_forbidden",
            "branch_scope_forbidden",
            "clinical_context_forbidden",
          ].includes(error.code)
            ? 403
            : error.code === "inventory_integration_disabled"
              ? 404
              : ["schema_not_ready", "branch_schema_not_ready"].includes(error.code)
                ? 503
                : 409,
        },
      );
    return NextResponse.json({ message: "تعذر التحقق من حركة المخزون." }, { status: 500 });
  }
}
export const GET = handle;
export const POST = handle;
