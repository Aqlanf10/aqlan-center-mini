import {
  ACCOUNT_BY_CODE,
  AR_ACCOUNT,
  BANK_ACCOUNT,
  CASH_ACCOUNT,
  type Account,
  type JournalEntry,
  type JournalLine,
} from "./accounting";
import type { Currency } from "./money";
import { isCashMethod } from "./shift-close";

/**
 * مساعدات القيود المحاسبية للتأمين — وحدة مستقلة حتى يبقى `lib/accounting.ts`
 * دون تعديل من عامل المجال (يُدمج لاحقًا بواسطة Coordinator إن لزم).
 */

export const INSURANCE_AR_ACCOUNT = "1202";
export const INSURANCE_RECEIVABLE_ACCOUNT_CODES = ["1202", "1203", "1204", "1205"] as const;
export const INSURANCE_ASSET_ACCOUNT_CODES = ["1111", "1112", "1113", "1101", "1102", "1103"] as const;

export const INSURANCE_ACCOUNTS: readonly Account[] = [
  { code: "1202", name: "ذمم شركات التأمين — عام", kind: "asset", parent: "12" },
  { code: "1203", name: "ذمم التأمين الحكومي والشركات الكبرى", kind: "asset", parent: "12" },
  { code: "1204", name: "ذمم التأمين الطبي الخاص والتجاري", kind: "asset", parent: "12" },
  { code: "1205", name: "ذمم المنظمات والهيئات المتعاقدة", kind: "asset", parent: "12" },
];

const INSURANCE_ACCOUNT_BY_CODE = new Map(INSURANCE_ACCOUNTS.map((a) => [a.code, a]));

export function lookupInsuranceAccount(code: string): Account | undefined {
  return ACCOUNT_BY_CODE.get(code) ?? INSURANCE_ACCOUNT_BY_CODE.get(code);
}

function nonZero(lines: JournalLine[]): JournalLine[] {
  return lines.filter((line) => line.amountMinor > 0);
}

function mirrored(lines: JournalLine[]): JournalLine[] {
  return lines.map((line) => ({
    ...line,
    side: line.side === "debit" ? "credit" : "debit",
  }));
}

function resolveInsuranceArAccount(code?: string | null): string {
  const trimmed = code?.trim();
  if (trimmed && (INSURANCE_RECEIVABLE_ACCOUNT_CODES as readonly string[]).includes(trimmed)) {
    return trimmed;
  }
  return INSURANCE_AR_ACCOUNT;
}

function resolveInsuranceSettlementAssetAccount(
  currency: Currency,
  method?: string | null,
  preferredCode?: string | null,
): string {
  const trimmed = preferredCode?.trim();
  if (trimmed) {
    const isCashPref = trimmed === "1101" || trimmed === "1102" || trimmed === "1103";
    const isBankPref = trimmed === "1111" || trimmed === "1112" || trimmed === "1113";
    if (isCashPref && isCashMethod(method)) return CASH_ACCOUNT[currency];
    if (isBankPref && !isCashMethod(method)) return BANK_ACCOUNT[currency];
  }
  return isCashMethod(method) ? CASH_ACCOUNT[currency] : BANK_ACCOUNT[currency];
}

/**
 * قيد توثيق موافقة تأمين:
 * مدين ذمم شركات التأمين (1202–1205) / دائن ذمم المرضى (1201) بالحصة الموافق عليها فقط.
 */
export function insuranceApprovalEntry(input: {
  approvalId: number;
  approvalNumber: string;
  date: string;
  insurerName: string;
  patientName: string;
  invoiceNumber: string;
  currency: Currency;
  approvedMinor: number;
  receivableAccountCode?: string | null;
}): JournalEntry | null {
  if (input.approvedMinor <= 0) return null;
  const currency = input.currency;
  const arAccount = resolveInsuranceArAccount(input.receivableAccountCode);
  return {
    source: "insurance_approval",
    reference: `INS-APR-${input.approvalId} (${input.approvalNumber})`,
    date: input.date,
    description: `موافقة تأمين ${input.insurerName} — ${input.patientName} — فاتورة ${input.invoiceNumber}`,
    lines: [
      { accountCode: arAccount, currency, amountMinor: input.approvedMinor, side: "debit" },
      { accountCode: AR_ACCOUNT, currency, amountMinor: input.approvedMinor, side: "credit" },
    ],
  };
}

/**
 * قيد عكس موافقة تأمين ملغاة — مرآة القيد الأصلي (مدين ذمم المرضى / دائن ذمم التأمين).
 */
export function insuranceApprovalVoidEntry(input: {
  approvalId: number;
  approvalNumber: string;
  date: string;
  insurerName: string;
  patientName: string;
  invoiceNumber: string;
  currency: Currency;
  approvedMinor: number;
  receivableAccountCode?: string | null;
}): JournalEntry | null {
  if (input.approvedMinor <= 0) return null;
  const currency = input.currency;
  const arAccount = resolveInsuranceArAccount(input.receivableAccountCode);
  return {
    source: "insurance_approval_void",
    reference: `INS-VOID-${input.approvalId} (${input.approvalNumber})`,
    date: input.date,
    description: `إلغاء موافقة تأمين ${input.insurerName} — ${input.patientName} — فاتورة ${input.invoiceNumber}`,
    lines: [
      { accountCode: AR_ACCOUNT, currency, amountMinor: input.approvedMinor, side: "debit" },
      { accountCode: arAccount, currency, amountMinor: input.approvedMinor, side: "credit" },
    ],
  };
}

/**
 * قيد تحصيل أو مرتجع شركة التأمين — بعملة الموافقة والفاتورة نفسها.
 */
export function insurancePaymentEntry(input: {
  receiptNumber: string;
  date: string;
  insurerName: string;
  patientName: string;
  invoiceNumber: string;
  currency: Currency;
  amountMinor: number;
  kind: "payment" | "refund";
  method?: string | null;
  receivableAccountCode?: string | null;
  settlementAssetAccountCode?: string | null;
}): JournalEntry | null {
  if (input.amountMinor <= 0) return null;
  const currency = input.currency;
  const cash = resolveInsuranceSettlementAssetAccount(currency, input.method, input.settlementAssetAccountCode);
  const arAccount = resolveInsuranceArAccount(input.receivableAccountCode);
  const isRefund = input.kind === "refund";
  const baseLines: JournalLine[] = [
    { accountCode: cash, currency, amountMinor: input.amountMinor, side: "debit" },
    { accountCode: arAccount, currency, amountMinor: input.amountMinor, side: "credit" },
  ];
  return {
    source: isRefund ? "insurance_refund" : "insurance_payment",
    reference: input.receiptNumber,
    date: input.date,
    description: `${isRefund ? "مرتجع إلى شركة تأمين" : "تحصيل من شركة تأمين"} ${input.insurerName} — ${input.patientName} (${input.invoiceNumber})`,
    lines: nonZero(isRefund ? mirrored(baseLines) : baseLines),
  };
}
