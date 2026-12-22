"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Modal } from "@/components/Modal";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { clinicDateString } from "@/lib/schedule";
import {
  contractKindRequiresSalary,
  type HrOnboardingCatalogView,
  type HrOnboardingPlanPreview,
} from "@/lib/hr-onboarding-preview";
import {
  HR_CONTRACT_KINDS,
  HR_CONTRACT_KIND_LABEL,
  HR_DEPARTMENT_LABEL,
  HR_SALARY_PERIOD_LABEL,
  type HrContractKind,
  type HrDepartment,
  type HrSalaryPeriod,
} from "@/lib/hr-shared";
import { CURRENCIES, CURRENCY_SHORT, parseAmount, type Currency } from "@/lib/money";
import { ROLES, ROLE_LABEL, type Role } from "@/lib/roles";

export { contractKindRequiresSalary };

export interface UnifiedOnboardingCommitReceipt {
  ok: true;
  staffId: number;
  userId: number | null;
  partyId: number | null;
  staffCreated: boolean;
  userCreated: boolean;
  partyCreated: boolean;
  summaryAr: string;
}

export function UnifiedOnboardingModal({
  onClose,
  onSuccess,
}: {
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const [catalog, setCatalog] = useState<HrOnboardingCatalogView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [personKind, setPersonKind] = useState<"doctor" | "staff">("doctor");

  // Step 1: HR Staff Profile
  const [staffMode, setStaffMode] = useState<"create_new" | "link_existing">("create_new");
  const [existingStaffId, setExistingStaffId] = useState("");
  const [fullName, setFullName] = useState("");
  const [jobTitle, setJobTitle] = useState("طبيب أسنان");
  const [department, setDepartment] = useState<HrDepartment>("doctors");
  const [hireDate, setHireDate] = useState(() => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK));
  const [phone, setPhone] = useState("");
  const [contractKind, setContractKind] = useState<HrContractKind>("commission");
  const [salaryAmount, setSalaryAmount] = useState("");
  const [salaryCurrency, setSalaryCurrency] = useState<Currency>("YER");
  const [salaryPeriod, setSalaryPeriod] = useState<HrSalaryPeriod>("monthly");
  const [salaryEffectiveOn, setSalaryEffectiveOn] = useState(() =>
    clinicDateString(new Date(), CLINIC_ZONE_FALLBACK),
  );

  // Step 2: Login Account
  const [accountMode, setAccountMode] = useState<"none" | "link_existing" | "create_new">("none");
  const [existingUserId, setExistingUserId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("doctor");
  const [specialty, setSpecialty] = useState("");
  const [branch, setBranch] = useState("");

  // Step 3: Doctor Party
  const [partyMode, setPartyMode] = useState<"none" | "link_existing" | "create_new">("none");
  const [existingPartyId, setExistingPartyId] = useState("");
  const [partyName, setPartyName] = useState("");
  const [commissionPercent, setCommissionPercent] = useState("0");

  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<HrOnboardingPlanPreview | null>(null);
  const [receipt, setReceipt] = useState<UnifiedOnboardingCommitReceipt | null>(null);
  const [busyMode, setBusyMode] = useState<"preview" | "commit" | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch("/api/hr/onboarding", { cache: "no-store", signal: abort.signal });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.message ?? "تعذّر تحميل دليل التوظيف.");
        if (!abort.signal.aborted) setCatalog(data as HrOnboardingCatalogView);
      } catch (err) {
        if (!abort.signal.aborted) {
          setError(err instanceof Error ? err.message : "تعذّر تحميل دليل التوظيف.");
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    })();
    return () => abort.abort();
  }, []);

  const salaryRequired = contractKindRequiresSalary(contractKind);

  const selectedExistingStaff = useMemo(
    () => catalog?.staff.find((s) => String(s.id) === existingStaffId) ?? null,
    [catalog, existingStaffId],
  );

  const claimedUserIds = useMemo(() => {
    const set = new Set<number>();
    for (const s of catalog?.staff ?? []) {
      if (s.linkedUserId !== null) set.add(s.linkedUserId);
    }
    return set;
  }, [catalog]);

  const claimedPartyIds = useMemo(() => {
    const set = new Set<number>();
    for (const a of catalog?.accounts ?? []) {
      if (a.partyId !== null) set.add(a.partyId);
    }
    return set;
  }, [catalog]);

  const doctorParties = useMemo(
    () => (catalog?.parties ?? []).filter((p) => p.kind === "doctor" && p.isActive),
    [catalog],
  );

  const switchPersonKind = (next: "doctor" | "staff") => {
    setPersonKind(next);
    if (next === "doctor") {
      setDepartment("doctors");
      setJobTitle("طبيب أسنان");
      setContractKind("commission");
      setRole("doctor");
    } else {
      setDepartment("secretariat");
      setJobTitle("موظف استقبال");
      setContractKind("salary");
      setRole("reception");
      setPartyMode("none");
    }
    setPreview(null);
    setError(null);
  };

  const buildPayload = (
    operation: "preview" | "commit",
  ): Record<string, unknown> | { validationError: string } => {
    const effectiveName =
      staffMode === "create_new"
        ? fullName.trim()
        : (selectedExistingStaff?.fullName ?? "");

    if (staffMode === "link_existing" && !existingStaffId) {
      return { validationError: "اختر ملف الموظف القائم بالمعرّف." };
    }
    if (staffMode === "create_new" && effectiveName.length < 2) {
      return { validationError: "أدخل الاسم الكامل (حرفان على الأقل)." };
    }

    let salaryMinor: number | null = null;
    if (staffMode === "create_new" && salaryRequired) {
      const parsed = parseAmount(salaryAmount.trim(), salaryCurrency);
      if (parsed === null || parsed <= 0) {
        return {
          validationError: `أدخل مبلغ الراتب الصحيح بعملة ${CURRENCY_SHORT[salaryCurrency]}.`,
        };
      }
      if (!salaryEffectiveOn) {
        return { validationError: "اختر تاريخ سريان الراتب." };
      }
      salaryMinor = parsed;
    }

    if (operation === "preview") {
      return {
        operation: "preview",
        personKind,
        fullName: effectiveName,
        department,
        contractKind,
        salaryAmountMinor: salaryMinor,
        accountMode,
        partyMode,
      };
    }

    if (accountMode === "link_existing" && !existingUserId) {
      return { validationError: "اختر حساب الدخول القائم للربط." };
    }
    if (accountMode === "create_new") {
      if (!/^[A-Za-z0-9._-]{3,32}$/.test(username.trim())) {
        return { validationError: "اسم الدخول بالإنجليزية والأرقام فقط (3 إلى 32 حرفًا)." };
      }
      if (password.length < 8) {
        return { validationError: "كلمة المرور يجب ألا تقل عن 8 أحرف." };
      }
    }
    if (partyMode === "link_existing" && !existingPartyId) {
      return { validationError: "اختر جهة الطبيب القائمة للربط." };
    }

    const payload: Record<string, unknown> = {
      operation: "commit",
      personKind,
      staffMode,
      accountMode,
      partyMode,
      reason: reason.trim() || undefined,
    };

    if (staffMode === "link_existing") {
      payload.staffId = Number(existingStaffId);
    } else {
      payload.fullName = effectiveName;
      payload.jobTitle = jobTitle.trim();
      payload.department = department;
      payload.hireDate = hireDate || null;
      payload.phone = phone.trim() || null;
      payload.contractKind = contractKind;
      if (salaryRequired && salaryMinor !== null) {
        payload.salaryAmountMinor = salaryMinor;
        payload.salaryCurrency = salaryCurrency;
        payload.salaryPeriod = salaryPeriod;
        payload.salaryEffectiveOn = salaryEffectiveOn;
      }
    }

    if (accountMode === "link_existing") {
      payload.existingUserId = Number(existingUserId);
    } else if (accountMode === "create_new") {
      payload.username = username.trim();
      payload.displayName = effectiveName || username.trim();
      payload.password = password;
      payload.role = personKind === "doctor" ? "doctor" : role;
      payload.specialty = personKind === "doctor" ? specialty.trim() || null : null;
      payload.branch = branch.trim() || null;
    }

    if (partyMode === "link_existing") {
      payload.existingPartyId = Number(existingPartyId);
    } else if (partyMode === "create_new") {
      payload.partyName = partyName.trim() || effectiveName;
      payload.commissionPercent = commissionPercent.trim() === "" ? 0 : Number(commissionPercent);
      payload.partyPhone = phone.trim() || null;
    }

    return payload;
  };

  const runPreview = async () => {
    const built = buildPayload("preview");
    if ("validationError" in built && typeof built.validationError === "string") {
      setError(built.validationError);
      return;
    }
    setBusyMode("preview");
    setError(null);
    setPreview(null);
    try {
      const res = await fetch("/api/hr/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message ?? "تعذّرت معاينة خطة التوظيف.");
      setPreview(data as HrOnboardingPlanPreview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّرت معاينة خطة التوظيف.");
    } finally {
      setBusyMode(null);
    }
  };

  const runCommit = async () => {
    const built = buildPayload("commit");
    if ("validationError" in built && typeof built.validationError === "string") {
      setError(built.validationError);
      return;
    }
    setBusyMode("commit");
    setError(null);
    try {
      const res = await fetch("/api/hr/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message ?? "تعذّر تنفيذ التوظيف الموحّد.");
      setReceipt(data as UnifiedOnboardingCommitReceipt);
      onSuccess?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تنفيذ التوظيف الموحّد.");
    } finally {
      setBusyMode(null);
    }
  };

  const busy = busyMode !== null;

  return (
    <Modal onClose={onClose} label="التوظيف والربط الموحّد" alignTop>
      <div
        data-testid="unified-onboarding-modal"
        className="mx-auto w-full max-w-2xl min-w-0 space-y-4 overflow-x-hidden rounded-2xl bg-white p-4 shadow-raised sm:p-5"
        dir="rtl"
      >
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-navy-100 pb-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-base font-bold text-navy-900 [overflow-wrap:anywhere] sm:text-lg">
              التوظيف والربط الموحّد
            </h2>
            <p className="text-xs leading-5 text-navy-600 [overflow-wrap:anywhere]">
              ينشئ أو يربط ملف الموارد البشرية وحساب الدخول وجهة الطبيب المالية في معاملة ذرية واحدة دون إنشاء سلطة مالك ثانية أو تغيير صلاحيات افتراضية.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-xs font-bold text-navy-500 hover:bg-navy-50"
          >
            إغلاق ✕
          </button>
        </div>

        {loading ? (
          <p className="py-6 text-center text-sm text-navy-500">جارٍ تحميل دليل السجلات القائمة…</p>
        ) : receipt ? (
          <div data-testid="unified-onboarding-receipt" className="space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
              <p className="font-bold">✓ تم تنفيذ التوظيف الموحّد بنجاح</p>
              <p className="mt-1 text-xs leading-6">{receipt.summaryAr}</p>
              <ul className="mt-2 space-y-1 text-xs">
                <li>ملف الموارد البشرية: <bdi>#{receipt.staffId}</bdi></li>
                <li>حساب الدخول: {receipt.userId !== null ? <bdi>#{receipt.userId}</bdi> : "بدون حساب دخول"}</li>
                <li>جهة الطبيب: {receipt.partyId !== null ? <bdi>#{receipt.partyId}</bdi> : "بدون ربط بجهة"}</li>
              </ul>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-navy-900 px-5 py-2 text-sm font-bold text-white"
              >
                تم
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3.5 text-xs">
            <div className="rounded-xl border border-blue-200 bg-blue-50/80 p-3 leading-6 text-navy-900 [overflow-wrap:anywhere]">
              <strong>حساب المالك المحمي:</strong> لربط حساب المالك نفسه كطبيب معالج، استخدم{" "}
              <Link prefetch={false} href="/settings/owner-setup" className="font-bold text-brand-blue underline">
                صفحة إعداد حساب المالك
              </Link>
              . السجلات القائمة: الموظفون ({catalog?.staff.length ?? 0}) · الحسابات ({catalog?.accounts.length ?? 0}) · الجهات ({catalog?.parties.length ?? 0}).
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="onboarding-kind-doctor"
                onClick={() => switchPersonKind("doctor")}
                className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                  personKind === "doctor"
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-navy-200 bg-white text-navy-700 hover:bg-navy-50"
                }`}
              >
                طبيب (ملف + جهة + حساب)
              </button>
              <button
                type="button"
                data-testid="onboarding-kind-staff"
                onClick={() => switchPersonKind("staff")}
                className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                  personKind === "staff"
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-navy-200 bg-white text-navy-700 hover:bg-navy-50"
                }`}
              >
                موظف / طاقم إداري
              </button>
            </div>

            {/* Step 1: HR Staff Profile */}
            <fieldset className="space-y-3 rounded-xl border border-navy-100 p-3">
              <legend className="px-1 font-bold text-navy-900">1) ملف العمل في الموارد البشرية</legend>
              <div className="flex flex-wrap gap-3 font-semibold text-navy-800">
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="staffMode"
                    checked={staffMode === "create_new"}
                    onChange={() => { setStaffMode("create_new"); setPreview(null); setError(null); }}
                  />
                  إنشاء ملف HR جديد
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="staffMode"
                    checked={staffMode === "link_existing"}
                    onChange={() => { setStaffMode("link_existing"); setPreview(null); setError(null); }}
                  />
                  ربط بملف HR موجود
                </label>
              </div>

              {staffMode === "link_existing" ? (
                <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                  ملف الموظف القائم
                  <select
                    aria-label="ملف الموظف القائم"
                    value={existingStaffId}
                    onChange={(e) => { setExistingStaffId(e.target.value); setPreview(null); setError(null); }}
                    className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                  >
                    <option value="">— اختر ملف الموظف بالمعرّف —</option>
                    {(catalog?.staff ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        ملف #{s.id} — {s.fullName} ({s.jobTitle || HR_DEPARTMENT_LABEL[s.department as HrDepartment] || s.department})
                        {s.linkedUserId !== null ? ` [مرتبط بحساب #${s.linkedUserId}]` : " [بلا حساب]"}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    الاسم الكامل *
                    <input
                      value={fullName}
                      onChange={(e) => { setFullName(e.target.value); setPreview(null); }}
                      maxLength={120}
                      placeholder={personKind === "doctor" ? "د. سالم عبدالله" : "أروى محمد"}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>

                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    المسمّى الوظيفي
                    <input
                      value={jobTitle}
                      onChange={(e) => { setJobTitle(e.target.value); setPreview(null); }}
                      maxLength={80}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>

                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    القسم
                    <select
                      value={department}
                      onChange={(e) => { setDepartment(e.target.value as HrDepartment); setPreview(null); }}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                    >
                      {(Object.keys(HR_DEPARTMENT_LABEL) as HrDepartment[]).map((k) => (
                        <option key={k} value={k}>{HR_DEPARTMENT_LABEL[k]}</option>
                      ))}
                    </select>
                  </label>

                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    نوع التعاقد
                    <select
                      value={contractKind}
                      onChange={(e) => { setContractKind(e.target.value as HrContractKind); setPreview(null); }}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                    >
                      {HR_CONTRACT_KINDS.map((k) => (
                        <option key={k} value={k}>{HR_CONTRACT_KIND_LABEL[k]}</option>
                      ))}
                    </select>
                  </label>

                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    تاريخ الالتحاق
                    <input
                      type="date"
                      value={hireDate}
                      onChange={(e) => { setHireDate(e.target.value); setPreview(null); }}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal ltr-nums"
                    />
                  </label>

                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    الهاتف
                    <input
                      value={phone}
                      onChange={(e) => { setPhone(e.target.value); setPreview(null); }}
                      maxLength={40}
                      dir="ltr"
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>

                  {salaryRequired && (
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:col-span-2 sm:grid-cols-4">
                      <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                        المبلغ ({CURRENCY_SHORT[salaryCurrency]})
                        <input
                          type="text"
                          inputMode="decimal"
                          value={salaryAmount}
                          onChange={(e) => { setSalaryAmount(e.target.value); setPreview(null); }}
                          dir="ltr"
                          placeholder={salaryCurrency === "YER" ? "150000" : "500.00"}
                          className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                        />
                      </label>
                      <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                        العملة
                        <select
                          value={salaryCurrency}
                          onChange={(e) => { setSalaryCurrency(e.target.value as Currency); setPreview(null); }}
                          className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                        >
                          {CURRENCIES.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </label>
                      <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                        الدورية
                        <select
                          value={salaryPeriod}
                          onChange={(e) => { setSalaryPeriod(e.target.value as HrSalaryPeriod); setPreview(null); }}
                          className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                        >
                          {(Object.keys(HR_SALARY_PERIOD_LABEL) as HrSalaryPeriod[]).map((p) => (
                            <option key={p} value={p}>{HR_SALARY_PERIOD_LABEL[p]}</option>
                          ))}
                        </select>
                      </label>
                      <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                        سريان الراتب
                        <input
                          type="date"
                          value={salaryEffectiveOn}
                          onChange={(e) => { setSalaryEffectiveOn(e.target.value); setPreview(null); }}
                          className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal ltr-nums"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}
            </fieldset>

            {/* Step 2: Login Account */}
            <fieldset className="space-y-3 rounded-xl border border-navy-100 p-3">
              <legend className="px-1 font-bold text-navy-900">2) حساب الدخول</legend>
              <div className="flex flex-wrap gap-3 font-semibold text-navy-800">
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="accountMode"
                    checked={accountMode === "none"}
                    onChange={() => { setAccountMode("none"); setPreview(null); setError(null); }}
                  />
                  بدون حساب دخول
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="accountMode"
                    checked={accountMode === "link_existing"}
                    onChange={() => { setAccountMode("link_existing"); setPreview(null); setError(null); }}
                  />
                  ربط بحساب قائم
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="accountMode"
                    checked={accountMode === "create_new"}
                    onChange={() => { setAccountMode("create_new"); setPreview(null); setError(null); }}
                  />
                  إنشاء حساب جديد
                </label>
              </div>

              {accountMode === "link_existing" && (
                <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                  الحساب القائم
                  <select
                    aria-label="حساب الدخول الموجود"
                    value={existingUserId}
                    onChange={(e) => { setExistingUserId(e.target.value); setPreview(null); }}
                    className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                  >
                    <option value="">— اختر حساب الدخول —</option>
                    {(catalog?.accounts ?? []).map((u) => {
                      const claimed = claimedUserIds.has(u.id);
                      return (
                        <option key={u.id} value={u.id} disabled={claimed}>
                          حساب #{u.id} — @{u.username} ({u.displayName}) · {ROLE_LABEL[u.role as Role] ?? u.role}
                          {claimed ? " [مرتبط بملف HR]" : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}

              {accountMode === "create_new" && (
                <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    اسم الدخول (إنجليزية) *
                    <input
                      aria-label="اسم الدخول"
                      value={username}
                      onChange={(e) => { setUsername(e.target.value); setPreview(null); }}
                      dir="ltr"
                      placeholder="dr.salem"
                      maxLength={32}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    كلمة المرور (8 أحرف فأكثر) *
                    <input
                      aria-label="كلمة المرور الأولية"
                      type="password"
                      value={password}
                      onChange={(e) => { setPassword(e.target.value); setPreview(null); }}
                      dir="ltr"
                      maxLength={128}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    الدور المصرّح
                    <select
                      aria-label="الدور المصرّح"
                      value={personKind === "doctor" ? "doctor" : role}
                      disabled={personKind === "doctor"}
                      onChange={(e) => { setRole(e.target.value as Role); setPreview(null); }}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal disabled:opacity-70"
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                      ))}
                    </select>
                  </label>
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    الفرع (اختياري)
                    <input
                      value={branch}
                      onChange={(e) => { setBranch(e.target.value); setPreview(null); }}
                      maxLength={80}
                      placeholder="الفرع الرئيسي"
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>
                  {personKind === "doctor" && (
                    <label className="grid min-w-0 gap-1 font-bold text-navy-800 sm:col-span-2">
                      التخصص الطبي (اختياري)
                      <input
                        value={specialty}
                        onChange={(e) => { setSpecialty(e.target.value); setPreview(null); }}
                        maxLength={80}
                        placeholder="تقويم أسنان"
                        className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                      />
                    </label>
                  )}
                  <p className="text-[11px] text-navy-600 sm:col-span-2">
                    يُنشأ الحساب بصلاحيات قياسية فارغة (permissions = NULL) بلا أي صلاحيات مالك إضافية، وتُدار الصلاحيات التفصيلية لاحقًا من شاشة المستخدمين.
                  </p>
                </div>
              )}
            </fieldset>

            {/* Step 3: Doctor Party */}
            <fieldset className="space-y-3 rounded-xl border border-navy-100 p-3">
              <legend className="px-1 font-bold text-navy-900">3) جهة الطبيب المالية (parties)</legend>
              <div className="flex flex-wrap gap-3 font-semibold text-navy-800">
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="partyMode"
                    checked={partyMode === "none"}
                    onChange={() => { setPartyMode("none"); setPreview(null); setError(null); }}
                  />
                  بدون ربط بجهة
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="partyMode"
                    checked={partyMode === "link_existing"}
                    onChange={() => { setPartyMode("link_existing"); setPreview(null); setError(null); }}
                  />
                  ربط بجهة طبيب قائمة
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="partyMode"
                    checked={partyMode === "create_new"}
                    onChange={() => { setPartyMode("create_new"); setPreview(null); setError(null); }}
                  />
                  إنشاء جهة طبيب جديدة
                </label>
              </div>

              {partyMode === "link_existing" && (
                <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                  جهة الطبيب القائمة
                  <select
                    aria-label="جهة الطبيب القائمة"
                    value={existingPartyId}
                    onChange={(e) => { setExistingPartyId(e.target.value); setPreview(null); }}
                    className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 bg-white px-2.5 py-2 font-normal"
                  >
                    <option value="">— اختر جهة الطبيب النشطة —</option>
                    {doctorParties.map((p) => {
                      const claimed = claimedPartyIds.has(p.id);
                      return (
                        <option key={p.id} value={p.id} disabled={claimed}>
                          جهة #{p.id} — {p.name}
                          {claimed ? " [مرتبطة بحساب]" : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}

              {partyMode === "create_new" && (
                <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    اسم جهة الطبيب (اختياري — يتبع الاسم الكامل)
                    <input
                      value={partyName}
                      onChange={(e) => { setPartyName(e.target.value); setPreview(null); }}
                      maxLength={120}
                      placeholder={fullName || selectedExistingStaff?.fullName || "د. سالم عبدالله"}
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>
                  <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                    نسبة العمولة المبدئية (%)
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={commissionPercent}
                      onChange={(e) => { setCommissionPercent(e.target.value); setPreview(null); }}
                      dir="ltr"
                      className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                    />
                  </label>
                </div>
              )}
            </fieldset>

            <label className="grid min-w-0 gap-1 font-bold text-navy-800">
              ملاحظة / سبب التوظيف (يُسجّل في التدقيق)
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={300}
                placeholder="مثال: توظيف طبيب جديد وربط حسابه وجهته"
                className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
              />
            </label>

            {error && (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 font-bold text-red-700 [overflow-wrap:anywhere]">
                {error}
              </p>
            )}

            {preview && (
              <div
                data-testid="onboarding-plan-preview"
                className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 [overflow-wrap:anywhere]"
              >
                <div className="font-bold text-navy-900">ملخص خطة التوظيف:</div>
                <ul className="space-y-1 text-slate-700">
                  {preview.stepsAr.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
                {preview.blockers.filter((b) => b.code !== "b2_account_create_reserved").length > 0 && (
                  <ul className="list-disc space-y-1 pr-5 font-bold text-red-700">
                    {preview.blockers
                      .filter((b) => b.code !== "b2_account_create_reserved")
                      .map((b) => (
                        <li key={b.code}>{b.message}</li>
                      ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-navy-100 px-4 py-2 font-semibold text-navy-800"
              >
                إغلاق
              </button>
              <button
                type="button"
                data-testid="preview-onboarding-plan"
                disabled={busy}
                onClick={() => void runPreview()}
                className="rounded-xl border border-navy-900 bg-white px-4 py-2 font-bold text-navy-900 hover:bg-navy-50 disabled:opacity-50"
              >
                {busyMode === "preview" ? "جارٍ البناء…" : "معاينة الخطة"}
              </button>
              <button
                type="button"
                data-testid="commit-onboarding-plan"
                disabled={busy}
                onClick={() => void runCommit()}
                className="rounded-xl bg-navy-900 px-4 py-2 font-bold text-white hover:bg-navy-800 disabled:opacity-50"
              >
                {busyMode === "commit" ? "جارٍ التنفيذ…" : "تأكيد وتنفيذ التوظيف الموحّد"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
