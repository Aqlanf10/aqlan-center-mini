import type { DbClient } from "../db";
import { canAccessPatient } from "../patient-access";
import type { ReferenceAuthority } from "../inventory-reference-protocol";
import { revalidateSessionInTransaction } from "../session";
import { canDoctorViewCostPrices } from "../doctor-permissions";
import { legacyStaffAction } from "../staff-access-actions";
import { readStaffActionOverride } from "../staff-access-store";
import type { InventoryPrincipal } from "./principal";
import {
  requireInventoryAction,
  writeInventoryAudit,
  type InventoryActor,
} from "./procurement-store";
import { createPatientConsumptionCostReader } from "./patient-consumption-cost";
import {
  nativeCaseForecast,
  type CaseForecast,
  nativeOverhead,
  lotValuationReview,
  datedPriceModel,
  caseEconomics,
  type PeriodOverhead,
  type PriceModel,
} from "./treatment-analysis";
import {
  type InspectedReturn,
  returnUnusedTreatmentIssue,
  costCommandDigest,
} from "./treatment-return";
import { invariant } from "./quantities";
import { requireInventoryIntegration } from "./rollout";
import { payloadIdentity } from "./procurement";
import type { TreatmentScope } from "./treatment-cost";

export type AnalysisCommand = {
  id: string;
  authority: ReferenceAuthority;
  reason: string;
} & (
  | { kind: "valuation"; lotId: string; replacementLotId?: string }
  | { kind: "overhead"; policy: PeriodOverhead }
  | { kind: "price"; model: PriceModel }
  | { kind: "forecast"; forecast: CaseForecast }
  | { kind: "return"; inspection: InspectedReturn }
);
const safeId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[1-9]\d*$/.test(id) &&
  Number.isSafeInteger(Number(id));
export async function scopedAnalysis(
  c: DbClient,
  a: InventoryActor,
  principal: InventoryPrincipal,
  scope: TreatmentScope,
) {
  requireInventoryIntegration();
  invariant(
    a.session && safeId(scope.patientId),
    "invalid_patient",
    "Patient is required",
  );
  const fresh = await revalidateSessionInTransaction(a.session, c, "snapshot");
  invariant(fresh, "operation_forbidden", "Session changed");
  const user = (
    await c.query<{
      permissions: Parameters<typeof canDoctorViewCostPrices>[0];
    }>("SELECT permissions FROM users WHERE id=$1", [a.userId])
  ).rows[0];
  const allowed =
    (await readStaffActionOverride(
      fresh,
      "inventory.costs.view",
      c,
      "snapshot",
    )) ??
    (a.role === "admin" ||
      (a.role === "doctor" &&
        canDoctorViewCostPrices(user?.permissions, a.role)));
  invariant(
    allowed &&
      (await canAccessPatient(
        fresh,
        Number(scope.patientId),
        undefined,
        c,
        "snapshot",
      )),
    "operation_forbidden",
    "The current patient and cost grants are required",
  );
  if (scope.kind === "case")
    invariant(
      safeId(scope.caseId) &&
        (
          await c.query(
            "SELECT 1 FROM treatment_plans WHERE id=$1 AND patient_id=$2",
            [scope.caseId, scope.patientId],
          )
        ).rowCount,
      "case_not_found",
      "Exact patient case required",
    );
  if (scope.kind === "visit" || scope.kind === "procedure")
    invariant(
      safeId(scope.visitId) &&
        (
          await c.query("SELECT 1 FROM visits WHERE id=$1 AND patient_id=$2", [
            scope.visitId,
            scope.patientId,
          ])
        ).rowCount,
      "visit_not_found",
      "Exact patient visit required",
    );
  if (scope.kind === "procedure")
    invariant(
      safeId(scope.procedureId) &&
        (
          await c.query(
            "SELECT 1 FROM planned_visits WHERE id=$1 AND patient_id=$2 AND visit_id=$3",
            [scope.procedureId, scope.patientId, scope.visitId],
          )
        ).rowCount,
      "procedure_not_found",
      "Exact procedure required",
    );
  const patient = await createPatientConsumptionCostReader({
    resolvePrincipal: async () => principal,
    authorizeRead: async () => ({ patientId: scope.patientId, ...principal }),
  })(c, a, scope.patientId, scope);
  const rows = patient.rows.filter(
    (r) =>
      scope.kind === "patient" ||
      (scope.kind === "case"
        ? r.caseId === scope.caseId
        : r.visitId === scope.visitId &&
          (scope.kind === "visit" || scope.procedureId === r.procedureId)),
  );
  const includes = new Set(rows.map((r) => r.usageId));
  // A cost-price grant does not expose an agreement or its collections.
  const money =
    scope.kind === "case" &&
    ((await readStaffActionOverride(
      fresh,
      "finance.patient-ledger.view",
      c,
      "snapshot",
    )) ??
      legacyStaffAction(
        "finance.patient-ledger.view",
        a.role,
        user?.permissions,
      ));
  return {
    scope,
    rows,
    asOf: patient.asOf,
    returns: patient.returns.filter((r) => includes.has(r.allocationId)),
    base: patient.base,
    native: patient.native,
    registration: patient.registration,
    caseFinance:
      scope.kind === "case" && money
        ? await caseEconomics(
            c,
            Number(scope.patientId),
            Number(scope.caseId),
            patient.asOf,
          )
        : null,
  };
}

export async function analysisCommand(
  c: DbClient,
  a: InventoryActor,
  auth: ReferenceAuthority,
  x: AnalysisCommand,
) {
  requireInventoryIntegration();
  invariant(
    x &&
      ["valuation", "overhead", "price", "return", "forecast"].includes(
        x.kind,
      ) &&
      typeof x.id === "string" &&
      /^[0-9a-f-]{36}$/.test(x.id) &&
      typeof x.reason === "string" &&
      x.reason.trim().length >= 3 &&
      x.reason.length <= 240,
    "invalid_document",
    "Command ID and reason are required",
  );
  invariant(
    payloadIdentity(x.authority) === payloadIdentity(auth),
    "settlement_target_mismatch",
    "The saved target changed",
  );
  await requireInventoryAction(
    c,
    a,
    "inventory.costs.view",
    a.role === "admin",
  );
  await c.query("SAVEPOINT treatment_report");
  await c.query("RELEASE SAVEPOINT treatment_report");
  if (x.kind === "return") {
    invariant(
      a.session &&
        (await canAccessPatient(
          a.session,
          x.inspection.patientId,
          undefined,
          c,
          "nowait",
        )) &&
        x.inspection.id === x.id,
      "operation_forbidden",
      "Current return patient scope required",
    );
    return returnUnusedTreatmentIssue(c, a, auth, x.inspection);
  }
  if (x.kind === "forecast") {
    invariant(
      a.session &&
        (await canAccessPatient(
          a.session,
          x.forecast.patientId,
          undefined,
          c,
          "nowait",
        )),
      "operation_forbidden",
      "Authorized patient required",
    );
    await requireInventoryAction(
      c,
      a,
      "finance.patient-ledger.view",
      a.role === "admin",
    );
  }
  if (x.kind === "overhead")
    await requireInventoryAction(
      c,
      a,
      "finance.expense-payees.view",
      a.role === "admin",
    );
  if (x.kind === "valuation")
    await requireInventoryAction(
      c,
      a,
      "inventory.orders.view",
      a.role === "admin",
    );
  // Observations only, with stable source provenance. No stock or journal entry is created.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [x.id]);
  const hash = costCommandDigest(x);
  const prior = (
    await c.query<{
      request_digest: string;
      realm: string;
      subject: string;
      document: object;
    }>(
      "SELECT request_digest,realm,subject,document FROM inventory_cost_observations WHERE id=$1",
      [x.id],
    )
  ).rows[0];
  if (prior) {
    invariant(
      prior.realm === auth.realmId &&
        prior.subject === auth.subjectId &&
        prior.request_digest === hash,
      "idempotency_conflict",
      "Observation changed",
    );
    return { id: x.id, document: prior.document, replayed: true };
  }
  const principal = { ...auth, actorUserId: a.userId, username: a.username };
  const report =
    x.kind === "valuation"
      ? await lotValuationReview(c, principal, x.lotId, x.replacementLotId)
      : x.kind === "price"
        ? datedPriceModel(x.model)
        : x.kind === "forecast"
          ? await nativeCaseForecast(c, x.forecast)
          : await nativeOverhead(c, x.policy);
  const source =
    x.kind === "valuation"
      ? x.lotId
      : x.kind === "price"
        ? x.model.quoteRef
        : x.kind === "forecast"
          ? String(x.forecast.caseId)
          : x.policy.approvedPolicyRef;
  const document = { kind: x.kind, reason: x.reason, report };
  await c.query(
    "INSERT INTO inventory_cost_observations(id,realm,subject,generation,kind,request_digest,source_id,document,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      x.id,
      auth.realmId,
      auth.subjectId,
      auth.generation,
      x.kind === "price" || x.kind === "forecast" ? "case_projection" : x.kind,
      hash,
      source,
      document,
      a.userId,
    ],
  );
  if (x.kind === "overhead")
    for (const expenseId of [...x.policy.expenseIds].sort((a, b) => a - b))
      await c.query(
        "INSERT INTO inventory_cost_overhead_sources(expense_id,observation_id) VALUES($1,$2)",
        [expenseId, x.id],
      );
  await writeInventoryAudit(c, a, "inventory_cost_observation", x.id, x.kind, {
    sourceRef: source,
  });
  return { id: x.id, document, replayed: false };
}
