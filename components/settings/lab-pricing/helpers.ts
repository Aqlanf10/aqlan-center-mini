import type { LabPricingRule, LabService, LabServiceCategory } from "@/lib/lab";
import type {
  LabPricingStats,
  LabRuleGroup,
  Laboratory,
  PricingFormData,
  RuleStatus,
  StatusFilter,
} from "./types";

export const LAB_PRICING_NAV_LINKS = [
  { href: "/settings", label: "عام" },
  { href: "/settings/laboratories", label: "المختبرات" },
  { href: "/settings/lab-services", label: "دليل الخدمات" },
  { href: "/settings/lab-pricing", label: "جدول التسعير", current: true },
  { href: "/settings/users", label: "المستخدمون" },
  { href: "/settings/audit", label: "سجل التدقيق" },
  { href: "/settings/export", label: "النسخ والتصدير" },
];

export const SERVICE_CATEGORY_OPTGROUPS: ReadonlyArray<{
  key: LabServiceCategory;
  label: string;
}> = [
  { key: "prostho", label: "👑 تركيبات سنية" },
  { key: "implant", label: "🔩 زراعة أسنان" },
  { key: "ortho", label: "🦷 تقويم أسنان" },
  { key: "restorative", label: "✨ ترميمات ومعمل" },
  { key: "appliance", label: "🛡️ أجهزة وجبائر" },
  { key: "other", label: "📦 تشخيص وقوالب وطبعات" },
];

export function groupServicesByCategory(
  services: LabService[],
): Record<LabServiceCategory, LabService[]> {
  const map: Record<LabServiceCategory, LabService[]> = {
    prostho: [],
    implant: [],
    ortho: [],
    restorative: [],
    appliance: [],
    other: [],
  };
  services.forEach((s) => {
    const cat = s.category || "other";
    if (!map[cat]) map[cat] = [];
    map[cat].push(s);
  });
  return map;
}

export function getRuleStatus(rule: LabPricingRule, today: string): RuleStatus {
  if (rule.effectiveFrom > today) return "future";
  if (rule.effectiveTo && rule.effectiveTo < today) return "historical";
  return "active";
}

export function filterPricingRules(
  rules: LabPricingRule[],
  services: LabService[],
  filters: {
    selectedLabId: string;
    selectedStatus: StatusFilter;
    selectedCategory: string;
    searchQuery: string;
  },
  today: string,
): LabPricingRule[] {
  const { selectedLabId, selectedStatus, selectedCategory, searchQuery } = filters;
  return rules.filter((rule) => {
    // Lab filter
    if (selectedLabId !== "all" && String(rule.partyId) !== selectedLabId) {
      return false;
    }
    // Status filter
    const status = getRuleStatus(rule, today);
    if (selectedStatus !== "all" && status !== selectedStatus) {
      return false;
    }
    // Category filter
    const svc = services.find((s) => s.id === rule.labServiceId);
    if (selectedCategory !== "all" && svc && svc.category !== selectedCategory) {
      return false;
    }
    // Search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const labMatch = (rule.partyName || "").toLowerCase().includes(q);
      const svcMatch = (rule.serviceName || "").toLowerCase().includes(q);
      const codeMatch = (svc?.code || "").toLowerCase().includes(q);
      const noteMatch = (rule.note || "").toLowerCase().includes(q);
      if (!labMatch && !svcMatch && !codeMatch && !noteMatch) {
        return false;
      }
    }
    return true;
  });
}

export function computePricingStats(rules: LabPricingRule[], today: string): LabPricingStats {
  const totalRules = rules.length;
  const activeRules = rules.filter((r) => getRuleStatus(r, today) === "active").length;
  const uniqueLabsPriced = new Set(rules.map((r) => r.partyId)).size;
  const uniqueServicesPriced = new Set(rules.map((r) => r.labServiceId)).size;
  return { totalRules, activeRules, uniqueLabsPriced, uniqueServicesPriced };
}

export function groupRulesByLab(
  filteredRules: LabPricingRule[],
  laboratories: Laboratory[],
): LabRuleGroup[] {
  const map = new Map<number, LabRuleGroup>();
  filteredRules.forEach((rule) => {
    const lab = laboratories.find((l) => l.id === rule.partyId) || {
      id: rule.partyId,
      name: rule.partyName || `مختبر #${rule.partyId}`,
      currency: rule.costCurrency,
    };
    if (!map.has(rule.partyId)) {
      map.set(rule.partyId, { lab, rules: [] });
    }
    map.get(rule.partyId)!.rules.push(rule);
  });
  return Array.from(map.values());
}

export function buildCreateFormData(
  laboratories: Laboratory[],
  services: LabService[],
  effectiveFrom: string,
  defaultLabId?: number,
  defaultServiceId?: number,
): PricingFormData {
  const targetLab = defaultLabId
    ? laboratories.find((l) => l.id === defaultLabId)
    : laboratories[0];
  return {
    partyId: defaultLabId ? String(defaultLabId) : targetLab ? String(targetLab.id) : "",
    labServiceId: defaultServiceId
      ? String(defaultServiceId)
      : services[0]
      ? String(services[0].id)
      : "",
    cost: "",
    costCurrency: targetLab ? targetLab.currency : "YER",
    effectiveFrom,
    effectiveTo: "",
    note: "",
    closePreviousRule: true,
  };
}

export function getFirstDayOfCurrentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
}

export function getFirstDayOfNextMonth(): string {
  const now = new Date();
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, "0")}-01`;
}
