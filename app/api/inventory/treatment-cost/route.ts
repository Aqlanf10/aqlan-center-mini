import { NextResponse } from "next/server";
import { canAccessPatient } from "@/lib/patient-access";
import { getPool } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { withIsolation, withTransaction } from "@/lib/transactions";
import { withStageInventoryTargetProof } from "@/lib/inventory-domain/stage-target-proof";
import {
  scopedAnalysis,
  analysisCommand,
  type AnalysisCommand,
} from "@/lib/inventory-domain/treatment-analysis-service";
import {
  InventoryDomainError,
  invariant,
} from "@/lib/inventory-domain/quantities";
import { inventoryIntegrationEnabled } from "@/lib/inventory-domain/rollout";
import { requireInventoryAction } from "@/lib/inventory-domain/procurement-store";
import type { TreatmentScope } from "@/lib/inventory-domain/treatment-cost";
export const dynamic = "force-dynamic";
function errorResponse(error: unknown) {
  const bounded = bodyErrorResponse(error);
  if (bounded) return bounded;
  const code =
    error instanceof InventoryDomainError
      ? error.code
      : (error as { code?: string })?.code;
  const status = code?.includes("forbidden")
    ? 403
    : code === "settlement_target_unavailable" || code === "schema_not_ready"
      ? 503
      : code === "23505" || code === "idempotency_conflict"
        ? 409
        : error instanceof InventoryDomainError
          ? 400
          : 500;
  return NextResponse.json(
    {
      code: status === 500 ? "operation_failed" : code,
      message:
        status === 403
          ? "تعذّر عرض هذه البيانات لهذا الحساب."
          : status === 503
            ? "بيئة تحليل التكلفة غير مجهزة."
            : "تحقّق من المراجع والعملة وحدّث الطلب.",
    },
    { status },
  );
}
async function processRequest(req: Request, write: boolean) {
  if (!inventoryIntegrationEnabled())
    return NextResponse.json(
      { message: "تحليل تكلفة العهد غير مفعل." },
      { status: 404 },
    );
  const session = await requireSession();
  if (!session)
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401 });
  const a = { ...session, session };
  try {
    const x = write
      ? ((await readJsonBody(req, JSON_BODY_LIMIT_BYTES)) as AnalysisCommand)
      : null;
    const q = new URL(req.url).searchParams;
    const value = await withStageInventoryTargetProof((proof) =>
      withTransaction(getPool(), async (c) => {
        if (write)
          await c.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
        const binding = await proof?.current(c, session);
        invariant(
          binding,
          "settlement_target_unavailable",
          "Verified cost execution target required",
        );
        if (x) return analysisCommand(c, a, binding, x);
        await requireInventoryAction(
          c,
          a,
          "inventory.costs.view",
          a.role === "admin" ||
            (a.role === "doctor" &&
              (await (async () => {
                const {
                  rows: [u],
                } = await c.query<{ allowed: boolean }>(
                  "SELECT permissions->'canViewCostPrices'='true'::jsonb allowed FROM users WHERE id=$1",
                  [a.userId],
                );
                return u?.allowed === true;
              })())),
        );
        const patientId = q.get("patientId");
        if (!patientId) {
          const history = (
            await c.query<{
              id: string;
              document: { kind: string; report: object };
            }>(
              "SELECT id,document FROM inventory_cost_observations WHERE realm=$1 AND subject=$2 ORDER BY created_at DESC,id LIMIT 20",
              [binding.realmId, binding.subjectId],
            )
          ).rows;
          const visible = [];
          for (const row of history) {
            if (row.document.kind === "forecast") {
              const patientId = (
                row.document.report as { assumptions?: { patientId?: number } }
              )?.assumptions?.patientId;
              if (
                !patientId ||
                !(await canAccessPatient(
                  session,
                  patientId,
                  undefined,
                  c,
                  "nowait",
                ))
              )
                continue;
              try {
                await requireInventoryAction(
                  c,
                  a,
                  "finance.patient-ledger.view",
                  a.role === "admin",
                );
              } catch (error) {
                if (
                  error instanceof InventoryDomainError &&
                  error.code === "operation_forbidden"
                )
                  continue;
                throw error;
              }
            }
            if (row.document.kind === "overhead") {
              try {
                await requireInventoryAction(
                  c,
                  a,
                  "finance.expense-payees.view",
                  a.role === "admin",
                );
              } catch (error) {
                if (
                  error instanceof InventoryDomainError &&
                  error.code === "operation_forbidden"
                )
                  continue;
                throw error;
              }
            }
            if (row.document.kind === "valuation") {
              try {
                await requireInventoryAction(
                  c,
                  a,
                  "inventory.orders.view",
                  a.role === "admin",
                );
              } catch (error) {
                if (
                  error instanceof InventoryDomainError &&
                  error.code === "operation_forbidden"
                )
                  continue;
                throw error;
              }
            }
            visible.push(row);
          }
          return { authority: binding, history: visible };
        }
        const caseId = q.get("caseId"),
          visitId = q.get("visitId"),
          procedureId = q.get("procedureId");
        const scope: TreatmentScope = procedureId
          ? {
              kind: "procedure",
              patientId,
              visitId: visitId ?? "",
              procedureId,
            }
          : visitId
            ? { kind: "visit", patientId, visitId }
            : caseId
              ? { kind: "case", patientId, caseId }
              : { kind: "patient", patientId };
        // The local actor and external target stay pinned until the read-only snapshot completes.
        return withIsolation(getPool(), "REPEATABLE READ", async (snapshot) => {
          await snapshot.query("SET TRANSACTION READ ONLY");
          return {
            authority: binding,
            report: await scopedAnalysis(
              snapshot,
              a,
              { ...binding, actorUserId: a.userId, username: a.username },
              scope,
            ),
          };
        });
      }),
    );
    return NextResponse.json(value, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
export const GET = (req: Request) => processRequest(req, false);
export const POST = (req: Request) => processRequest(req, true);
