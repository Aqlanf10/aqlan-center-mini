import type { DbClient } from "./db";
import type { DoctorCommissionConfig } from "./doctor-permissions";

export class CommissionMaterialNameRuleError extends Error {
  constructor() {
    super("بعد تفعيل سياسة استهلاك المواد، اختر كل خدمة من دليل الخدمات لحفظ معرّفها في قواعد العمولة.");
    this.name = "CommissionMaterialNameRuleError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasNameOnlyRule(policy: unknown): boolean {
  if (!isObject(policy)) return false;
  const namedRules = Array.isArray(policy.customServiceRates)
    ? policy.customServiceRates.filter((rule): rule is Record<string, unknown> =>
      isObject(rule) && typeof rule.serviceName === "string" && rule.serviceName.trim() !== "")
    : [];
  // A populated modern list is authoritative. Its generated serviceRates mirror also has name keys.
  const local = namedRules.length
    ? namedRules.some(rule => typeof rule.serviceId !== "number" || !Number.isInteger(rule.serviceId) || rule.serviceId <= 0)
    : isObject(policy.serviceRates) && Object.entries(policy.serviceRates).some(([key, rate]) =>
      key.trim() !== "" && !/^\d+$/.test(key) && typeof rate === "number" && Number.isFinite(rate));
  return local || (Array.isArray(policy.rateHistory) && policy.rateHistory.some(hasNameOnlyRule));
}

/** Call first inside the commission change transaction, before its row locks or baseline inserts. */
export async function guardCommissionMaterialConfigWrite(
  client: Pick<DbClient, "query">,
  config?: DoctorCommissionConfig | null,
): Promise<void> {
  await client.query("LOCK TABLE public.users IN ROW EXCLUSIVE MODE");
  if (!hasNameOnlyRule(config)) return;
  const storage = await client.query<{ installed: boolean }>(
    "SELECT to_regclass('public.commission_material_switch_history') IS NOT NULL AS installed",
  );
  if (!storage.rows[0].installed) return;
  const epoch = await client.query<{ active: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM public.commission_material_switch_history) AS active",
  );
  if (epoch.rows[0].active) throw new CommissionMaterialNameRuleError();
}
