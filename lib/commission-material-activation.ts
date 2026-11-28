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

function hasNameOnlyRule(policy: unknown, inRateHistory = false): boolean {
  if (!isObject(policy)) return false;
  const list = Array.isArray(policy.customServiceRates) ? policy.customServiceRates : null;
  // The top-level parser rebuilds the map from every explicit list, even []. Historical
  // entries are passed through: with an empty list their legacy map still supplies rules.
  const useMap = list === null || (inRateHistory && list.length === 0);
  const local = useMap
    ? isObject(policy.serviceRates) && Object.entries(policy.serviceRates).some(([key, rate]) =>
      key.trim() !== "" && !/^[0-9]*[1-9][0-9]*$/.test(key) && typeof rate === "number" && Number.isFinite(rate))
    : list.some(rule => isObject(rule) && typeof rule.serviceName === "string" && rule.serviceName.trim() !== ""
      && (!inRateHistory || typeof rule.percent === "number")
      && (typeof rule.serviceId !== "number" || !Number.isInteger(rule.serviceId) || rule.serviceId <= 0));
  return local || (Array.isArray(policy.rateHistory) && policy.rateHistory.some(entry => hasNameOnlyRule(entry, true)));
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
