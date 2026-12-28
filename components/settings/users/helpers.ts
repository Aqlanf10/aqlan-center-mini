import type { CustomDoctorServiceRate, DoctorCommissionConfig } from "@/lib/doctor-permissions";

export const SPECIAL_RATE_QUICK_PRESETS = [
  { name: "تقويم الأسنان", percent: 35, category: "ortho", icon: "🦷" },
  { name: "زراعة الأسنان", percent: 35, category: "implant", icon: "🔩" },
  { name: "ابتسامة هوليوود / فينير", percent: 30, category: "cosmetic", icon: "✨" },
  { name: "علاج الجذور والعصب بالمجهر", percent: 35, category: "endo", icon: "🔬" },
  { name: "خلع جراحي لضرس العقل", percent: 35, category: "surgery", icon: "🔪" },
  { name: "تبييض الأسنان بالليزر", percent: 30, category: "cosmetic", icon: "💎" },
] as const;

export const SPECIAL_RATE_CATEGORY_OPTIONS = [
  { value: "ortho", label: "🦷 تقويم الأسنان" },
  { value: "implant", label: "🔩 زراعة الأسنان" },
  { value: "surgery", label: "🔪 جراحة الوجه والفكين" },
  { value: "endo", label: "🔬 علاج الجذور والعصب" },
  { value: "prostho", label: "👑 تركيبات واستعاضة" },
  { value: "cosmetic", label: "✨ تجميل وابتسامة هوليوود" },
  { value: "pedo", label: "👶 طب أسنان الأطفال" },
  { value: "perio", label: "🛡️ أمراض وجراحة اللثة" },
  { value: "restorative", label: "✨ حشوات وترميم" },
  { value: "general", label: "📋 خدمات عامة" },
] as const;

export function formatSpecialRateCategoryLabel(category?: string): string {
  switch (category) {
    case "ortho":
      return "تقويم أسنان";
    case "implant":
      return "زراعة أسنان";
    case "surgery":
      return "جراحة";
    case "endo":
      return "علاج عصب";
    case "cosmetic":
      return "تجميل وفينير";
    case "prostho":
      return "تركيبات";
    default:
      return category || "عام";
  }
}

export function addSpecialRateToConfig(
  commissionConfig: DoctorCommissionConfig,
  params: {
    targetName: string;
    validPercent: number;
    targetCategory: string;
    targetServiceId: number | null;
    targetNote: string;
  },
): DoctorCommissionConfig {
  const { targetName, validPercent, targetCategory, targetServiceId, targetNote } = params;
  const newEntry: CustomDoctorServiceRate = {
    id: `csr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    serviceName: targetName,
    percent: validPercent,
    serviceId: targetServiceId ?? undefined,
    category: targetCategory,
    note: targetNote || undefined,
  };

  const existing = commissionConfig.customServiceRates ?? [];
  const filtered = existing.filter(
    (r) =>
      r.serviceName.trim().toLowerCase() !== targetName.toLowerCase() &&
      (!targetServiceId || r.serviceId !== targetServiceId),
  );
  const updatedRates = [...filtered, newEntry];
  const newServiceRatesMap: Record<string, number> = {
    ...(commissionConfig.serviceRates ?? {}),
    [targetName.toLowerCase()]: validPercent,
  };
  if (targetServiceId) {
    newServiceRatesMap[String(targetServiceId)] = validPercent;
  }

  return {
    ...commissionConfig,
    customServiceRates: updatedRates,
    serviceRates: newServiceRatesMap,
  };
}

export function removeSpecialRateFromConfig(
  commissionConfig: DoctorCommissionConfig,
  rateId: string,
  serviceName: string,
  serviceId?: number,
): DoctorCommissionConfig {
  const existing = commissionConfig.customServiceRates ?? [];
  const updated = existing.filter((r) => r.id !== rateId);
  const newServiceRatesMap = { ...(commissionConfig.serviceRates ?? {}) };
  delete newServiceRatesMap[serviceName.toLowerCase()];
  if (serviceId) delete newServiceRatesMap[String(serviceId)];

  return {
    ...commissionConfig,
    customServiceRates: updated,
    serviceRates: newServiceRatesMap,
  };
}

export function updateSpecialRatePercentInConfig(
  commissionConfig: DoctorCommissionConfig,
  rateId: string,
  newPercent: number,
): DoctorCommissionConfig {
  const valid = Math.max(0, Math.min(100, newPercent));
  const existing = commissionConfig.customServiceRates ?? [];
  const updated = existing.map((r) => (r.id === rateId ? { ...r, percent: valid } : r));
  const target = existing.find((r) => r.id === rateId);
  const newServiceRatesMap = { ...(commissionConfig.serviceRates ?? {}) };
  if (target) {
    newServiceRatesMap[target.serviceName.toLowerCase()] = valid;
    if (target.serviceId) newServiceRatesMap[String(target.serviceId)] = valid;
  }

  return {
    ...commissionConfig,
    customServiceRates: updated,
    serviceRates: newServiceRatesMap,
  };
}
