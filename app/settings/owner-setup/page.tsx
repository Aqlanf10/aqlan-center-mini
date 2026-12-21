"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, KeyRound, ShieldAlert, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { useSessionActions } from "@/components/SessionProvider";
import { OwnerSelfClinicianBindingCard } from "@/components/settings/OwnerSelfClinicianBindingCard";
import type { OwnerIdentityStatusPayload } from "@/lib/owner-identity-contract";

interface OwnerSetupStatusPayload {
  ownerBound: boolean;
  currentUserIsOwner: boolean;
  currentUserEligible: boolean;
  environmentLabel: string;
  ownerSummary: {
    username: string | null;
    bindingVersion: string;
    verifiedBy: string | null;
  } | null;
  ownerIdentity: OwnerIdentityStatusPayload;
}

export default function OwnerSetupPage() {
  const { session, setSession } = useSessionActions();
  const [status, setStatus] = useState<OwnerSetupStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [code, setCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completedMessage, setCompletedMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/owner-setup", { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? "تعذّر تحميل حالة إعداد حساب المالك.");
      }
      setStatus(payload as OwnerSetupStatusPayload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذّر تحميل حالة إعداد حساب المالك.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!completedMessage) {
      void load();
    }
  }, [load, completedMessage]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submittedCode = code.trim();
    if (busy || !submittedCode) return;
    setBusy(true);
    setError(null);
    setCode("");
    try {
      const response = await fetch("/api/settings/owner-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: submittedCode }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setError(payload?.message ?? "تعذّر إتمام إعداد حساب المالك.");
        return;
      }
      setCompletedMessage(
        payload?.message ??
          "تم ربط حسابك الحالي بصفته «المالك» بنجاح دون إنشاء حساب مكرر أو تغيير كلمة المرور. سجّل الدخول من جديد لتفعيل صفة «المالك».",
      );
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyTarget() {
    const descriptor = status?.ownerIdentity.enrollmentTarget?.descriptor;
    if (!descriptor || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(descriptor);
      setCopiedTarget(true);
      setTimeout(() => setCopiedTarget(false), 2500);
    } catch {
      // Clipboard may be restricted; descriptor remains selectable.
    }
  }

  return (
    <main
      className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6"
      dir="rtl"
      data-testid="owner-setup-page"
    >
      <Link
        href="/settings"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowRight className="h-4 w-4" />
        العودة إلى الإعدادات
      </Link>

      <PageHeader
        title="إعداد حساب المالك"
        subtitle="ربط الحساب المحدّد بملكية النظام عبر خدمة إثبات هوية المالك المستقلة وإدارة ربط المالك بملفه السريري كطبيب."
      />

      {completedMessage ? (
        <section
          className="space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-6"
          role="status"
          data-testid="owner-setup-completed"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" />
            <div className="space-y-2">
              <h2 className="text-base font-black text-emerald-950">اكتمل ربط حساب المالك</h2>
              <p className="text-sm leading-relaxed text-emerald-900">{completedMessage}</p>
              <p className="text-xs text-emerald-800">
                لم يُنشأ أي حساب جديد، ولم تتغيّر كلمة المرور، ولم يتغيّر أي رقم مريض أو سجل
                تاريخي قائم.
              </p>
            </div>
          </div>
          <a
            href="/login"
            onClick={() => setSession(null)}
            className="inline-flex min-h-11 items-center rounded-xl bg-navy-900 px-5 py-2.5 text-sm font-bold text-white hover:bg-navy-800"
          >
            تسجيل الدخول من جديد
          </a>
        </section>
      ) : null}

      {!completedMessage && error ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      ) : null}

      {!completedMessage && loading ? (
        <section
          aria-busy="true"
          className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500"
        >
          جارٍ التحقق من حالة ربط المالك…
        </section>
      ) : null}

      {!completedMessage && !loading && status ? (
        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <p className="text-xs font-bold text-slate-500">الحساب الحالي</p>
                <p className="mt-1 text-base font-black text-navy-950">
                  {status.ownerIdentity.account.displayName || session?.displayName || session?.username || "—"}
                  <span dir="ltr" className="mr-2 font-mono text-xs font-semibold text-slate-500">
                    @{status.ownerIdentity.account.username}
                  </span>
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-black ${
                  status.currentUserIsOwner
                    ? "bg-amber-100 text-amber-900"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                {status.currentUserIsOwner ? "المالك الموثّق" : "غير مربوط بالملكية"}
              </span>
            </div>

            <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="font-bold text-slate-500">البيئة المستهدفة</dt>
                <dd
                  dir="ltr"
                  className="mt-1 break-all font-mono text-[11px] font-semibold text-slate-800"
                >
                  {status.environmentLabel}
                </dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="font-bold text-slate-500">حالة ربط المالك</dt>
                <dd className="mt-1 font-bold text-slate-900">
                  {status.currentUserIsOwner
                    ? "هذا الحساب هو المالك الموثّق"
                    : status.ownerIdentity.state === "credential_rotated_self"
                      ? "تحتاج إعادة ربط بعد تحديث بيانات الدخول"
                      : status.ownerBound
                        ? "مربوط بحساب مالك آخر"
                        : !status.ownerIdentity.proofServiceConfigured
                          ? "خدمة إثبات الملكية غير مهيأة"
                          : !status.ownerIdentity.proofServiceReachable
                            ? "خدمة إثبات الملكية غير متاحة حاليًا"
                            : "غير مربوط بعد"}
                </dd>
              </div>
            </dl>
          </section>

          {status.currentUserIsOwner ? (
            <>
              <section className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5">
                <div className="flex items-center gap-2 text-emerald-950">
                  <ShieldCheck className="h-5 w-5 text-emerald-700" />
                  <h2 className="text-sm font-black">حسابك مربوط بصفته «المالك» بالفعل</h2>
                </div>
                <p className="text-xs leading-relaxed text-emerald-900">
                  يمكنك الآن إدارة ترقيم ملفات المرضى وصلاحيات الطاقم وربط حسابك بهويتك السريرية
                  كطبيب معالج مباشرة من أدناه.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Link
                    href="/settings/patient-numbering"
                    className="inline-flex min-h-10 items-center rounded-xl bg-navy-900 px-4 py-2 text-xs font-bold text-white hover:bg-navy-800"
                  >
                    ترقيم ملفات المرضى
                  </Link>
                  <Link
                    href="/settings/users"
                    className="inline-flex min-h-10 items-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    المستخدمون والصلاحيات
                  </Link>
                  <Link
                    href="/hr"
                    className="inline-flex min-h-10 items-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    الموارد البشرية
                  </Link>
                </div>
              </section>

              <OwnerSelfClinicianBindingCard />
            </>
          ) : status.ownerIdentity.state === "credential_rotated_self" ? (
            <section
              className="space-y-2 rounded-2xl border border-rose-200 bg-rose-50 p-5"
              role="note"
            >
              <div className="flex items-center gap-2 text-rose-950">
                <ShieldAlert className="h-5 w-5 text-rose-700" />
                <h2 className="text-sm font-black">
                  أُوقف ربط الملكية تلقائيًا بعد تغيير بيانات الدخول
                </h2>
              </div>
              <p className="text-xs leading-relaxed text-rose-900">
                شغّل أمر <code dir="ltr">revoke</code> من أداة الإصدار المستقلة لإغلاق الربط
                السابق، ثم أصدر رمزًا جديدًا لهدف حسابك المحدّث وأعد الربط.
              </p>
            </section>
          ) : status.ownerBound ? (
            <section
              className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-5"
              role="note"
            >
              <div className="flex items-center gap-2 text-amber-950">
                <ShieldAlert className="h-5 w-5 text-amber-700" />
                <h2 className="text-sm font-black">لا يمكن ربط هذا الحساب بالملكية</h2>
              </div>
              <p className="text-xs leading-relaxed text-amber-900">
                يوجد مالك موثّق مسبقًا لهذه البيئة
                {status.ownerSummary?.username ? ` (@${status.ownerSummary.username})` : ""}. لا
                يستطيع أي مستخدم آخر منح نفسه صفة المالك أو سحبها من المالك القائم.
              </p>
            </section>
          ) : status.currentUserEligible ? (
            <form
              onSubmit={handleSubmit}
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
                <KeyRound className="h-5 w-5 text-brand-blue" />
                <h2 className="text-sm font-black text-navy-950">
                  تفعيل ربط المالك لهذا الحساب
                </h2>
              </div>

              <p className="text-xs leading-relaxed text-slate-600">
                أدخل رمز ربط هوية المالك القصير الصلاحية (64 خانة سداسية عشرية لمرة واحدة) الصادر
                لهذا الحساب وهذه البيئة فقط. لن يتم تغيير كلمة مرورك أو إنشاء حساب مكرر.
              </p>

              {status.ownerIdentity.enrollmentTarget ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-xs font-bold text-navy-950">
                    ١) معرّف هدف الربط لأداة الإصدار المستقلة
                  </p>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <code
                      dir="ltr"
                      data-testid="owner-setup-enrollment-target"
                      className="min-w-0 flex-1 break-all rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[11px] text-slate-800"
                    >
                      {status.ownerIdentity.enrollmentTarget.descriptor}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyTarget()}
                      className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      {copiedTarget ? "تم النسخ ✓" : "نسخ المعرّف"}
                    </button>
                  </div>
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="owner-setup-token"
                  className="block text-xs font-bold text-slate-700"
                >
                  ٢) رمز ربط المالك لمرة واحدة (64 خانة سداسية عشرية)
                </label>
                <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                  <input
                    id="owner-setup-token"
                    data-testid="owner-setup-code-input"
                    type={showCode ? "text" : "password"}
                    autoComplete="one-time-code"
                    spellCheck={false}
                    dir="ltr"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={busy}
                    required
                    minLength={64}
                    maxLength={128}
                    placeholder="64 hex chars"
                    className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2.5 font-mono text-sm outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCode((current) => !current)}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    {showCode ? "إخفاء" : "إظهار"}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-[11px] text-slate-500">
                  يُستهلك الرمز فور نجاح الربط ويُلزم إعادة تسجيل الدخول.
                </span>
                <button
                  type="submit"
                  data-testid="owner-setup-submit"
                  disabled={busy || code.trim().length < 64}
                  className="min-h-11 rounded-xl bg-navy-900 px-5 py-2 text-xs font-black text-white transition hover:bg-navy-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? "جارٍ الاعتماد والربط…" : "اعتماد وربط هذا الحساب كمالك"}
                </button>
              </div>
            </form>
          ) : (
            <section className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <h2 className="text-sm font-black text-navy-950">
                خدمة إثبات هوية المالك غير متاحة للربط حاليًا
              </h2>
              <p className="text-xs leading-relaxed text-slate-600">
                لا يتأثر تسجيل الدخول أو العمل اليومي للطاقم؛ وتبقى الصلاحيات الحصرية للمالك مقفلة
                حتى تهيئة خدمة الإثبات المستقلة وإتاحتها.
              </p>
            </section>
          )}
        </div>
      ) : null}
    </main>
  );
}
