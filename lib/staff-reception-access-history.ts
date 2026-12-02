import { isPlainCapabilityRecord } from "./staff-permission-envelope";

export const receptionHistoryLabels = {
  canCollectPayments: "تحصيل مدفوعات المرضى",
  canPrintOwnReceipts: "طباعة سندات القبض التي أصدرها الموظف",
} as const;
type ReceptionKey = keyof typeof receptionHistoryLabels;
export type ReceptionHistoryChanges = Partial<Record<ReceptionKey, boolean | null>>;
export type ReceptionHistoryEntry = { id: string; actor: string; createdAt: string; changes: ReceptionHistoryChanges };
const centralKeys: Record<string, ReceptionKey | undefined> = {
  "finance.payments.collect": "canCollectPayments",
  "finance.receipts.print-own": "canPrintOwnReceipts",
};

/** Historic #662 events use the two reception fields. Central events can contain
 * unrelated grants, reasons and delegation changes; none belong to this view. */
export function receptionHistoryChanges(raw: unknown): ReceptionHistoryChanges {
  const changes: ReceptionHistoryChanges = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isPlainCapabilityRecord(item) || typeof item.key !== "string" || !Object.hasOwn(centralKeys, item.key)) continue;
      const key = centralKeys[item.key];
      if (key && (typeof item.after === "boolean" || item.after === null)) changes[key] = item.after;
    }
  } else if (isPlainCapabilityRecord(raw)) {
    for (const key of Object.keys(receptionHistoryLabels) as ReceptionKey[]) {
      if (typeof raw[key] === "boolean") changes[key] = raw[key];
    }
  }
  return changes;
}
