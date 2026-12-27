import type { Currency } from "@/lib/money";
import type { LabPricingRule } from "@/lib/lab";

export interface Laboratory {
  id: number;
  name: string;
  currency: Currency;
  isActive: boolean;
  deliveryDays: number;
}

export type RuleStatus = "active" | "historical" | "future";
export type StatusFilter = "all" | RuleStatus;
export type ViewGrouping = "by_lab" | "by_service" | "flat";

export interface PricingFormData {
  partyId: string;
  labServiceId: string;
  cost: string;
  costCurrency: Currency;
  effectiveFrom: string;
  effectiveTo: string;
  note: string;
  closePreviousRule: boolean;
}

export interface HistoryServiceLab {
  labId: number;
  serviceId: number;
  labName: string;
  serviceName: string;
}

export interface LabPricingStats {
  totalRules: number;
  activeRules: number;
  uniqueLabsPriced: number;
  uniqueServicesPriced: number;
}

export interface LabRuleGroup {
  lab: Laboratory | { id: number; name: string; currency: Currency };
  rules: LabPricingRule[];
}
