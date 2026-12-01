"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { OwnerIdentityStatusPayload } from "@/lib/owner-identity-contract";

function statePresentation(state: OwnerIdentityStatusPayload["state"]): {
  badge: string;
  badgeClass: string;
  summary: string;
} {
  switch (state) {
    case "bound_self":
      return {
        badge: "مفعّلة لهذا الحساب",
        badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
        summary:
          "صفة المالك مرتبطة بحسابك الحالي ونسخة دخوله الحالية. الصلاحيات الحصرية للمالك متاحة في هذه الجلسة وتسقط فورًا عند إلغاء الربط.",
      };
    case "unbound":
      return {
        badge: "غير مرتبطة بعد",
        badgeClass: "border-blue-200 bg-blue-50 text-blue-800",
        summary:
          "لا يوجد مالك مرتبط في هذه البيئة حاليًا. أصدر رمزًا قصير العمر ولمرة واحدة من أداة الإصدار المستقلة ثم أدخله أدناه لربط حسابك الحالي.",
      };
    case "bound_other":
      return {
        badge: "مرتبطة بحساب آخر",
        badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
        summary:
          "صفة المالك مرتبطة بحساب آخر في هذه البيئة. يستمر دخولك وعملك المعتاد، بينما تبقى صلاحيات المالك الحصرية وتعديل حساب المالك محجوبة عن هذا الحساب.",
      };
    case "credential_rotated_self":
      return {
        badge: "تحتاج إعادة ربط بعد تحديث بيانات الدخول",
        badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
        summary:
          "تغيّرت كلمة المرور ونسخة بيانات الدخول لهذا الحساب بعد الربط السابق، لذا أُوقفت صلاحيات المالك الحصرية تلقائيًا حتى يُلغى الربط القديم ويُصدر رمز جديد.",
      };
    case "unreachable":
      return {
        badge: "خدمة الإثبات غير متاحة حاليًا",
        badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
        summary:
          "تعذّر الاتصال بخدمة إثبات هوية المالك المستقلة. لا يتأثر تسجيل الدخول أو العمل اليومي، وتُحجب صلاحيات المالك الحصرية احترازيًا لحين عودة الخدمة.",
      };
    case "unconfigured":
    default:
      return {
        badge: "خدمة الإثبات غير مهيأة",
        badgeClass: "border-slate-200 bg-slate-100 text-slate-700",
        summary:
          "خدمة إثبات هوية المالك المستقلة غير مضبوطة في هذه البيئة. يعمل الدخول المعتاد بشكل طبيعي مع بقاء صلاحيات المالك الحصرية مقفلة افتراضيًا.",
      };
  }
}

export function OwnerIdentityCard() {
  const [status, setStatus] = useState<OwnerIdentityStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [code, setCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [newDoctorName, setNewDoctorName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadStatus = useCallback(async (clearFeedback = false) => {
    setLoading(true);
    if (clearFeedback) {
      setErrorMessage(null);
      setSuccessMessage(null);
    }
    try {
      const response = await fetch("/api/settings/owner-identity", {
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | (OwnerIdentityStatusPayload & { message?: string })
        | null;
      if (!response.ok || !payload || typeof payload.state !== "string") {
        setErrorMessage(
          payload && typeof payload.message === "string"
            ? payload.message
            : "تعذّر تحميل حالة هوية المالك.",
        );
        return;
      }
      setStatus(payload);
      setSelectedPartyId(
        payload.clinicianProfile?.linkedPartyId
          ? String(payload.clinicianProfile.linkedPartyId)
          : "",
      );
    } catch {
      setErrorMessage("تعذّر الاتصال بالخادم لفحص حالة هوية المالك.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  const handleRedeem = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitting) return;
      const submittedCode = code.trim();
      if (!submittedCode) {
        setErrorMessage("أدخل رمز ربط المالك المكوّن من 64 خانة سداسية عشرية.");
        return;
      }

      setSubmitting(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      setCode("");

      try {
        const response = await fetch("/api/settings/owner-identity", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: submittedCode }),
        });
        const payload = (await response.json().catch(() => null)) as
          | (OwnerIdentityStatusPayload & { message?: string })
          | null;

        if (!response.ok || !payload || typeof payload.state !== "string") {
          setErrorMessage(
            payload && typeof payload.message === "string"
              ? payload.message
              : "تعذّر تفعيل ربط هوية المالك.",
          );
          await loadStatus(false);
          return;
        }

        setStatus(payload);
        setSelectedPartyId(
          payload.clinicianProfile?.linkedPartyId
            ? String(payload.clinicianProfile.linkedPartyId)
            : "",
        );
        setSuccessMessage(
          "تم ربط صفة المالك بحسابك الحالي بنجاح عبر الرمز لمرة واحدة.",
        );
      } catch {
        setErrorMessage("تعذّر الاتصال بالخادم أثناء التحقق من رمز الربط.");
      } finally {
        setSubmitting(false);
      }
    },
    [code, loadStatus, submitting],
  );

  const submitClinicianLink = useCallback(
    async (body: { partyId?: number | null; createDoctorName?: string }) => {
      if (submitting) return;
      setSubmitting(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const response = await fetch("/api/settings/owner-identity", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "link_clinician", ...body }),
        });
        const payload = (await response.json().catch(() => null)) as
          | (OwnerIdentityStatusPayload & { message?: string })
          | null;
        if (!response.ok || !payload || typeof payload.state !== "string") {
          setErrorMessage(
            payload && typeof payload.message === "string"
              ? payload.message
              : "تعذّر تحديث ربط الملف السريري لحساب المالك.",
          );
          return;
        }
        setStatus(payload);
        setSelectedPartyId(
          payload.clinicianProfile?.linkedPartyId
            ? String(payload.clinicianProfile.linkedPartyId)
            : "",
        );
        setNewDoctorName("");
        setSuccessMessage(
          payload.clinicianProfile?.linkedPartyName
            ? `تم ربط حساب المالك المحمي بملف الطبيب «${payload.clinicianProfile.linkedPartyName}» بنفس تسجيل الدخول ودون حساب ثانٍ.`
            : "تم فكّ ربط الملف السريري عن حساب المالك.",
        );
      } catch {
        setErrorMessage("تعذّر الاتصال بالخادم لتحديث الملف السريري للمالك.");
      } finally {
        setSubmitting(false);
      }
    },
    [submitting],
  );

  const handleCopyTarget = useCallback(async () => {
    const descriptor = status?.enrollmentTarget?.descriptor;
    if (!descriptor || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(descriptor);
      setCopiedTarget(true);
      setTimeout(() => setCopiedTarget(false), 2500);
    } catch {
      // Clipboard may be restricted in non-HTTPS contexts; text remains selectable.
    }
  }, [status?.enrollmentTarget?.descriptor]);

  const presentation = status ? statePresentation(status.state) : null;

  return (
    <section
      aria-labelledby="owner-identity-card-title"
      data-testid="owner-identity-card"
      className="mb-4 min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="owner-identity-card-title"
              className="text-base font-black text-navy-950"
            >
              هوية المالك السيادية
            </h2>
            {presentation ? (
              <span
                data-testid="owner-identity-state-badge"
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${presentation.badgeClass}`}
              >
                {presentation.badge}
              </span>
            ) : null}
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">
              ترقيم الملفات المخصّص: مقفل
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
            {loading && !presentation
              ? "جارٍ فحص حالة إثبات هوية المالك…"
              : presentation?.summary}
          </p>
        </div>

        <button
          type="button"
          data-testid="owner-identity-refresh"
          disabled={loading || submitting}
          onClick={() => void loadStatus(true)}
          className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "جارٍ الفحص…" : "تحديث حالة الإثبات"}
        </button>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          data-testid="owner-identity-error"
          className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800"
        >
          {errorMessage}
        </div>
      ) : null}

      {successMessage ? (
        <div
          data-testid="owner-identity-success"
          aria-live="polite"
          className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800"
        >
          {successMessage}
        </div>
      ) : null}

      {status ? (
        <div className="mt-3 space-y-3">
          <div className="grid min-w-0 gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-700 sm:grid-cols-2">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <span className="text-slate-500">الحساب الحالي: </span>
              <strong className="font-black text-navy-950">
                {status.account.displayName}
              </strong>{" "}
              <span className="text-slate-500">
                (@{status.account.username} · معرّف #{status.account.id})
              </span>
            </div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <span className="text-slate-500">النطاق التشغيلي: </span>
              {status.scope ? (
                <strong className="font-bold text-navy-950" dir="ltr">
                  {status.scope.clinic} / {status.scope.environment}
                </strong>
              ) : (
                <span className="text-slate-500">غير مهيأ في متغيرات الخدمة</span>
              )}
            </div>
          </div>

          {status.state === "bound_self" && status.binding ? (
            <div
              data-testid="owner-binding-details"
              className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold">
                  إصدار الربط النشط: #{status.binding.bindingGeneration}
                </span>
                <span className="text-[11px] text-emerald-800">
                  يتحقق الخادم من الربط لحظيًا في كل عملية حساسة
                </span>
              </div>
              {status.binding.authorizationFingerprint ? (
                <p
                  dir="ltr"
                  className="mt-1.5 break-all font-mono text-[11px] text-emerald-900"
                >
                  {status.binding.authorizationFingerprint}
                </p>
              ) : null}
            </div>
          ) : null}

          {status.state === "bound_self" ? (
            <div
              data-testid="owner-clinician-link-section"
              className="rounded-xl border border-sky-200 bg-sky-50/60 p-3.5 text-xs text-slate-800"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-black text-navy-950">
                  الملف السريري للمالك كطبيب (نفس تسجيل الدخول — دون حساب أو كلمة مرور ثانية)
                </p>
                <span
                  data-testid="owner-clinician-status-badge"
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                    status.clinicianProfile.clinicalCapabilityActive
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-amber-200 bg-amber-50 text-amber-800"
                  }`}
                >
                  {status.clinicianProfile.linkedPartyName
                    ? `مربوط بـ ${status.clinicianProfile.linkedPartyName} (#${status.clinicianProfile.linkedPartyId})`
                    : "غير مربوط بجهة طبيب بعد"}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                يمكّن هذا الربط المالك من العمل السريري كطبيب معالج (الزيارات، الوصفات، التقويم، والجدول الشخصي) مع إدارة المركز من الحساب نفسه وبنفس كلمة المرور. لا يملك أي مدير آخر تغيير هذا الربط أو تعطيل حساب المالك.
              </p>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="owner-clinician-party-select"
                    className="mb-1 block text-[11px] font-bold text-slate-700"
                  >
                    اختيار ملف طبيب قائم في الدليل
                  </label>
                  <div className="flex gap-2">
                    <select
                      id="owner-clinician-party-select"
                      data-testid="owner-clinician-party-select"
                      value={selectedPartyId}
                      onChange={(e) => setSelectedPartyId(e.target.value)}
                      disabled={submitting}
                      className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-navy-950"
                    >
                      <option value="">— بلا ربط سريري —</option>
                      {status.clinicianProfile.availableDoctorParties.map((doctor) => (
                        <option key={doctor.id} value={doctor.id}>
                          {doctor.name} (#{doctor.id})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-testid="owner-clinician-link-btn"
                      disabled={submitting}
                      onClick={() =>
                        void submitClinicianLink({
                          partyId: selectedPartyId ? Number(selectedPartyId) : null,
                        })
                      }
                      className="shrink-0 rounded-xl bg-navy-950 px-3.5 py-2 text-xs font-black text-white hover:bg-navy-800 disabled:opacity-50"
                    >
                      حفظ الربط
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="owner-clinician-new-name"
                    className="mb-1 block text-[11px] font-bold text-slate-700"
                  >
                    أو إنشاء ملف طبيب جديد وربطه فورًا
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="owner-clinician-new-name"
                      data-testid="owner-clinician-new-name"
                      type="text"
                      value={newDoctorName}
                      onChange={(e) => setNewDoctorName(e.target.value)}
                      disabled={submitting}
                      placeholder={status.account.displayName || "د. عقلان الكامل"}
                      className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      data-testid="owner-clinician-create-link-btn"
                      disabled={submitting || newDoctorName.trim().length < 2}
                      onClick={() =>
                        void submitClinicianLink({
                          createDoctorName: newDoctorName.trim(),
                        })
                      }
                      className="shrink-0 rounded-xl border border-emerald-700 bg-emerald-700 px-3.5 py-2 text-xs font-black text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      إنشاء وربط
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {status.state === "unbound" &&
          status.proofServiceReachable &&
          status.enrollmentTarget ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="min-w-0">
                <p className="text-xs font-bold text-navy-950">
                  ١) معرّف جلسة الربط لإصدار الرمز المستقل (خارج اتصال التطبيق)
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                  يربط هذا المعرّف الرمز بمعرّف حسابك الثابت والعيادة والبيئة ونسخة بيانات دخولك الحالية دون مشاركة كلمة المرور:
                </p>
                <div className="mt-2 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                  <code
                    dir="ltr"
                    data-testid="owner-enrollment-target"
                    className="min-w-0 flex-1 break-all rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[11px] text-slate-800"
                  >
                    {status.enrollmentTarget.descriptor}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyTarget()}
                    className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedTarget ? "تم النسخ ✓" : "نسخ معرّف الهدف"}
                  </button>
                </div>
              </div>

              <form onSubmit={handleRedeem} className="mt-3.5 border-t border-slate-200 pt-3.5">
                <label
                  htmlFor="owner-one-time-code"
                  className="block text-xs font-bold text-navy-950"
                >
                  ٢) رمز ربط المالك لمرة واحدة (صالح حتى 60 ثانية)
                </label>
                <div className="mt-2 flex min-w-0 flex-col gap-2 sm:flex-row">
                  <input
                    id="owner-one-time-code"
                    data-testid="owner-enrollment-code-input"
                    type={showCode ? "text" : "password"}
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="64 hex chars"
                    className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/10"
                  />
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCode((current) => !current)}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      {showCode ? "إخفاء" : "إظهار"}
                    </button>
                    <button
                      type="submit"
                      data-testid="owner-enrollment-submit"
                      disabled={submitting || !code.trim()}
                      className="rounded-xl bg-navy-950 px-4 py-2 text-xs font-black text-white transition hover:bg-navy-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting ? "جارٍ التحقق…" : "ربط صفة المالك"}
                    </button>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500">
                  يُستهلك الرمز لمرة واحدة فقط ولا يُحفظ نصه في قاعدة البيانات أو السجلات.
                </p>
              </form>
            </div>
          ) : null}

          {status.state === "credential_rotated_self" && status.enrollmentTarget ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3 text-xs text-rose-950">
              <p className="font-bold">خطوات استعادة الربط بعد تغيير بيانات الدخول:</p>
              <p className="mt-1 leading-relaxed text-[11px]">
                ١) شغّل أمر <code dir="ltr">revoke</code> من أداة الإصدار المستقلة لإغلاق الربط السابق · ٢) حدّث هذه البطاقة · ٣) أصدر رمزًا جديدًا لمعرّف هدفك المحدّث ثم اربط حسابك من جديد.
              </p>
            </div>
          ) : null}

          <details className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
            <summary className="cursor-pointer font-bold text-slate-700">
              الصلاحيات الحصرية المحكومة بهوية المالك ({status.exclusiveOperations.length})
            </summary>
            <ul className="mt-2 space-y-1.5 border-t border-slate-100 pt-2 text-[11px] text-slate-600">
              {status.exclusiveOperations.map((item) => (
                <li
                  key={item.key}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{item.label}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      status.exclusiveOperationsAllowed
                        ? "bg-emerald-50 text-emerald-800"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {status.exclusiveOperationsAllowed ? "مسموحة" : "مقفلة"}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : null}
    </section>
  );
}
