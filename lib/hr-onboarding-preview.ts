import type { DbClient } from "./db";
import {
  HR_CONTRACT_KIND_LABEL,
  HR_DEPARTMENT_LABEL,
  isHrContractKind,
  isHrDepartment,
  type HrContractKind,
  type HrDepartment,
} from "./hr-shared";

export const FORBIDDEN_ONBOARDING_PRIVILEGE_KEYS = [
  "permissions",
  "grants",
  "patientScope",
  "appointmentScope",
  "isOwner",
  "owner",
  "authorizationMode",
  "authorization_mode",
  "confirmation",
] as const;

export class HrOnboardingPreviewError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HrOnboardingPreviewError";
  }
}

export interface HrOnboardingCatalogView {
  readonly identityCutoverActive: false;
  readonly b2AccountCreateReserved: true;
  readonly mutationMode: "preview_only";
  readonly mutationBlockedReasonAr: string;
  readonly staff: ReadonlyArray<{
    readonly id: number;
    readonly fullName: string;
    readonly jobTitle: string;
    readonly department: string;
    readonly workStatus: string;
    readonly linkedUserId: number | null;
  }>;
  readonly accounts: ReadonlyArray<{
    readonly id: number;
    readonly username: string;
    readonly displayName: string;
    readonly role: string;
    readonly isActive: boolean;
    readonly partyId: number | null;
  }>;
  readonly parties: ReadonlyArray<{
    readonly id: number;
    readonly name: string;
    readonly kind: string;
    readonly isActive: boolean;
  }>;
}

export interface HrOnboardingPlanPreview {
  readonly readOnly: true;
  readonly commitEnabled: false;
  readonly commitBlockedCode: "onboarding_commit_requires_identity_cutover";
  readonly personKind: "doctor" | "staff";
  readonly fullName: string;
  readonly department: HrDepartment;
  readonly departmentLabelAr: string;
  readonly contractKind: HrContractKind | "unspecified";
  readonly contractKindLabelAr: string;
  readonly salaryRequired: boolean;
  readonly accountMode: "none" | "link_existing" | "create_new";
  readonly partyMode: "none" | "link_existing" | "create_new";
  readonly stepsAr: readonly string[];
  readonly blockers: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

export function contractKindRequiresSalary(kind: HrContractKind | "unspecified"): boolean {
  return kind === "salary" || kind === "salary_commission";
}

export function assertNoPrivilegeEscalationKeys(raw: Record<string, unknown>): void {
  for (const key of FORBIDDEN_ONBOARDING_PRIVILEGE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined) {
      throw new HrOnboardingPreviewError(
        "privilege_escalation_forbidden",
        400,
        `لا يُسمح بتمرير حقل الصلاحيات (${key}) ضمن مسار التوظيف أو الربط.`,
      );
    }
  }
}

export function buildHrOnboardingPlanPreview(raw: Record<string, unknown>): HrOnboardingPlanPreview {
  assertNoPrivilegeEscalationKeys(raw);

  const personKind = raw.personKind === "doctor" ? "doctor" : "staff";
  const fullName = typeof raw.fullName === "string" ? raw.fullName.trim() : "";
  const department: HrDepartment = isHrDepartment(raw.department)
    ? raw.department
    : personKind === "doctor"
      ? "doctors"
      : "other";
  const contractKind: HrContractKind | "unspecified" =
    raw.contractKind === "unspecified"
      ? "unspecified"
      : isHrContractKind(raw.contractKind)
        ? raw.contractKind
        : "unspecified";
  const salaryRequired = contractKindRequiresSalary(contractKind);
  const salaryAmountMinor =
    typeof raw.salaryAmountMinor === "number" && Number.isFinite(raw.salaryAmountMinor)
      ? raw.salaryAmountMinor
      : null;
  const accountMode =
    raw.accountMode === "link_existing" || raw.accountMode === "create_new"
      ? raw.accountMode
      : "none";
  const partyMode =
    raw.partyMode === "link_existing" || raw.partyMode === "create_new"
      ? raw.partyMode
      : "none";

  const blockers: Array<{ code: string; message: string }> = [];
  if (fullName.length < 2) {
    blockers.push({ code: "full_name_required", message: "أدخل الاسم الكامل (حرفان على الأقل)." });
  }
  if (salaryRequired && (salaryAmountMinor === null || salaryAmountMinor <= 0)) {
    blockers.push({
      code: "salary_required",
      message: "نوع التعاقد المختار يتطلب تحديد مبلغ راتب أكبر من صفر.",
    });
  }
  if (accountMode === "create_new") {
    blockers.push({
      code: "b2_account_create_reserved",
      message:
        "إنشاء حساب دخول جديد من مسار التوظيف الموحّد معلّق لحين تفعيل ترحيل الهوية (0107) ومسار الصلاحيات المعتمد من Dot.",
    });
  }

  const stepsAr: string[] = [
    `1. ملف الموارد البشرية: ${personKind === "doctor" ? "طبيب" : "موظف"} — ${fullName || "غير محدد"} (${HR_DEPARTMENT_LABEL[department]}).`,
    `2. شروط التعاقد: ${HR_CONTRACT_KIND_LABEL[contractKind]}${salaryRequired ? " (يتطلب راتبًا أساسيًا)" : " (لا يشترط راتبًا ثابتًا)"}.`,
    accountMode === "none"
      ? "3. حساب الدخول: بدون حساب دخول حاليًا (ملف موظف مستقل)."
      : accountMode === "link_existing"
        ? "3. حساب الدخول: ربط مقترح بحساب قائم (قراءة ومعاينة فقط)."
        : "3. حساب الدخول: إنشاء حساب جديد (محجوز لمسار B2 والهوية الموحّدة — غير مفعّل في Mini).",
    partyMode === "none"
      ? "4. الجهة المالية (parties): بدون ربط مالي."
      : partyMode === "link_existing"
        ? "4. الجهة المالية (parties): ربط مقترح بجهة قائمة (قراءة ومعاينة فقط)."
        : "4. الجهة المالية (parties): إنشاء جهة مالية جديدة (قراءة ومعاينة فقط — غير مفعّل).",
  ];

  return {
    readOnly: true,
    commitEnabled: false,
    commitBlockedCode: "onboarding_commit_requires_identity_cutover",
    personKind,
    fullName,
    department,
    departmentLabelAr: HR_DEPARTMENT_LABEL[department],
    contractKind,
    contractKindLabelAr: HR_CONTRACT_KIND_LABEL[contractKind],
    salaryRequired,
    accountMode,
    partyMode,
    stepsAr,
    blockers,
  };
}

export async function loadHrOnboardingCatalogPreviewOn(client: DbClient): Promise<HrOnboardingCatalogView> {
  const { rows: [reg] } = await client.query<{
    has_staff: boolean;
    has_users: boolean;
    has_parties: boolean;
  }>(
    `SELECT to_regclass('public.hr_staff') IS NOT NULL AS has_staff,
            to_regclass('public.users') IS NOT NULL AS has_users,
            to_regclass('public.parties') IS NOT NULL AS has_parties`,
  );

  const staffRows = reg?.has_staff
    ? (
        await client.query<{
          id: number;
          full_name: string;
          job_title: string | null;
          department: string;
          work_status: string;
          user_id: number | null;
        }>("SELECT id, full_name, job_title, department, work_status, user_id FROM hr_staff ORDER BY id DESC LIMIT 100")
      ).rows
    : [];

  const accountRows = reg?.has_users
    ? (
        await client.query<{
          id: number;
          username: string;
          display_name: string | null;
          role: string;
          is_active: boolean;
          party_id: number | null;
        }>("SELECT id, username, display_name, role, is_active, party_id FROM users ORDER BY id ASC LIMIT 100")
      ).rows
    : [];

  const partyRows = reg?.has_parties
    ? (
        await client.query<{
          id: number;
          name: string;
          kind: string;
          is_active: boolean;
        }>("SELECT id, name, kind, is_active FROM parties WHERE kind IN ('doctor', 'employee') ORDER BY id ASC LIMIT 100")
      ).rows
    : [];

  return {
    identityCutoverActive: false,
    b2AccountCreateReserved: true,
    mutationMode: "preview_only",
    mutationBlockedReasonAr:
      "مسار التوظيف والربط الموحّد في Mini يعمل بوضع المعاينة والقراءة فقط؛ الحفظ الموحّد وإنشاء الحسابات معلّقان لحين تنسيق ترحيل 0107 والصلاحيات مع Dot.",
    staff: staffRows.map((row) => ({
      id: Number(row.id),
      fullName: row.full_name,
      jobTitle: row.job_title ?? "",
      department: row.department,
      workStatus: row.work_status,
      linkedUserId: row.user_id === null ? null : Number(row.user_id),
    })),
    accounts: accountRows.map((row) => ({
      id: Number(row.id),
      username: row.username,
      displayName: row.display_name ?? row.username,
      role: row.role,
      isActive: Boolean(row.is_active),
      partyId: row.party_id === null ? null : Number(row.party_id),
    })),
    parties: partyRows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      kind: row.kind,
      isActive: Boolean(row.is_active),
    })),
  };
}
