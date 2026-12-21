"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Stethoscope, Unlink2, CheckCircle2, AlertTriangle } from "lucide-react";
import type { OwnerSelfClinicianBindingStatus } from "@/lib/owner-self-clinician-binding";

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return `${prefix}:${rand}`.slice(0, 120);
}

export function OwnerSelfClinicianBindingCard() {
  const [status, setStatus] = useState<OwnerSelfClinicianBindingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gatedNotice, setGatedNotice] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [partyMode, setPartyMode] = useState<"link_existing" | "create_new">("link_existing");
  const [selectedPartyId, setSelectedPartyId] = useState<string>("");
  const [newPartyName, setNewPartyName] = useState<string>("");
  const [specialty, setSpecialty] = useState<string>("تقويم الأسنان");
  const [phone, setPhone] = useState<string>("");
  const [staffMode, setStaffMode] = useState<"skip" | "create_or_update" | "link_existing">("skip");
  const [selectedStaffId, setSelectedStaffId] = useState<string>("");
  const [staffJobTitle, setStaffJobTitle] = useState<string>("المدير الطبي / طبيب أسنان");
  const [reason, setReason] = useState<string>("");
  const [unbindReason, setUnbindReason] = useState<string>("");
  const [unlinkHrStaff, setUnlinkHrStaff] = useState<boolean>(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setGatedNotice(null);
    try {
      const res = await fetch("/api/owner/self-clinician-binding", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as
        | (OwnerSelfClinicianBindingStatus & { code?: string; message?: string })
        | null;
      if (
        res.status === 403 &&
        (data?.code === "forbidden_not_protected_owner" || data?.code === "verified_owner_required")
      ) {
        setStatus(null);
        setGatedNotice(
          "هذا الإجراء متاح فقط بعد توثيق هوية المالك للحساب الحالي عبر البطاقة أعلاه. لا يُستنتج المالك من الدور الإداري وحده.",
        );
        return;
      }
      if (
        res.status === 503 &&
        (data?.code === "owner_proof_unconfigured" || data?.code === "owner_proof_unreachable")
      ) {
        setStatus(null);
        setGatedNotice(
          data?.message ??
            "خدمة توثيق هوية المالك غير متاحة حاليًا في هذه البيئة. لا يمكن تفعيل ربط المالك كطبيب قبل توثيق الملكية.",
        );
        return;
      }
      if (!res.ok || !data || typeof data.isVerifiedOwner !== "boolean") {
        setError(data?.message ?? "تعذّر تحميل حالة ربط المالك كطبيب.");
        return;
      }
      setStatus(data);
      if (data.currentBinding.clinicianPartyId) {
        setSelectedPartyId(String(data.currentBinding.clinicianPartyId));
      } else {
        const firstSelectable = data.availableDoctorParties.find((p) => p.selectableForOwner);
        if (firstSelectable) setSelectedPartyId(String(firstSelectable.id));
        else setPartyMode("create_new");
      }
      if (data.currentBinding.specialty) setSpecialty(data.currentBinding.specialty);
      if (!newPartyName && data.ownerDisplayName) setNewPartyName(data.ownerDisplayName);
      if (data.currentBinding.hrStaffId) {
        setSelectedStaffId(String(data.currentBinding.hrStaffId));
      }
    } catch {
      setError("تعذّر الاتصال بالخادم لفحص ربط المالك كطبيب.");
    } finally {
      setLoading(false);
    }
  }, [newPartyName]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleBind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !status || !status.isVerifiedOwner) return;
    setBusy(true);
    setError(null);
    setSuccess(null);

    try {
      const partyPayload =
        partyMode === "link_existing"
          ? {
              mode: "link_existing" as const,
              clinicianPartyId: Number(selectedPartyId),
              specialty: specialty.trim() || null,
            }
          : {
              mode: "create_new" as const,
              name: newPartyName.trim(),
              specialty: specialty.trim() || null,
              phone: phone.trim() || null,
            };

      const staffPayload =
        staffMode === "skip"
          ? { mode: "skip" as const }
          : staffMode === "link_existing"
            ? {
                mode: "link_existing" as const,
                staffId: Number(selectedStaffId),
                jobTitle: staffJobTitle.trim() || null,
              }
            : {
                mode: "create_or_update" as const,
                fullName: (newPartyName.trim() || status.ownerDisplayName).slice(0, 120),
                jobTitle: staffJobTitle.trim() || "طبيب",
                department: "doctors" as const,
                phone: phone.trim() || null,
                hireDate: null,
              };

      const res = await fetch("/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          idempotencyKey: makeIdempotencyKey("owner-bind"),
          expectedRevision: status.currentRevision,
          reason: reason.trim(),
          party: partyPayload,
          staff: staffPayload,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message ?? "تعذّر حفظ ربط المالك كطبيب.");
        await load();
        return;
      }
      setReason("");
      setSuccess(data?.summaryAr ?? "تم ربط حساب المالك بملفه كطبيب بنجاح.");
      await load();
    } catch {
      setError("تعذّر الاتصال بالخادم أثناء تنفيذ الربط.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnbind() {
    if (busy || !status || !status.isVerifiedOwner) return;
    if (unbindReason.trim().length < 3) {
      setError("أدخل سببًا واضحًا لفك ربط المالك عن جهة الطبيب (3 أحرف على الأقل).");
      return;
    }
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch("/api/owner/self-clinician-binding", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "unbind",
          idempotencyKey: makeIdempotencyKey("owner-unbind"),
          expectedRevision: status.currentRevision,
          reason: unbindReason.trim(),
          unlinkHrStaff,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message ?? "تعذّر فك الربط.");
        await load();
        return;
      }
      setUnbindReason("");
      setSuccess(data?.summaryAr ?? "تم فك الربط مع حفظ السجلات التاريخية.");
      await load();
    } catch {
      setError("تعذّر الاتصال بالخادم أثناء فك الربط.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="owner-clinician-binding-title"
      data-testid="owner-clinician-binding-card"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      dir="rtl"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 rounded-xl bg-teal-50 p-2 text-teal-700">
            <Stethoscope className="h-5 w-5" />
          </div>
          <div>
            <h2 id="owner-clinician-binding-title" className="text-base font-black text-navy-950">
              ربط حساب المالك بملفه كطبيب
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
              يتيح ظهور اسم المالك وصفته السريرية في الزيارات والوصفات والتوقيع الطبي عند ممارسته كطبيب، دون إنشاء حساب ثانٍ أو تعديل السجلات التاريخية.
            </p>
          </div>
        </div>
        {status ? (
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-bold ${
              status.currentBinding.clinicianPartyId
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-slate-50 text-slate-700"
            }`}
          >
            {status.currentBinding.clinicianPartyId ? "مرتبط كطبيب" : "غير مرتبط كطبيب"}
          </span>
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {success ? (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{success}</span>
        </div>
      ) : null}

      {loading ? (
        <p className="text-xs text-slate-500">جارٍ تحميل حالة ربط المالك كطبيب…</p>
      ) : gatedNotice ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900">
          {gatedNotice}
        </div>
      ) : !status ? null : !status.isVerifiedOwner ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900">
          هذا الإجراء متاح فقط بعد توثيق هوية المالك للحساب الحالي عبر البطاقة أعلاه. لا يُستنتج المالك من الدور الإداري وحده.
        </div>
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-3">
              <dt className="font-bold text-slate-500">جهة الطبيب الحالية</dt>
              <dd className="mt-1 font-bold text-slate-900">
                {status.currentBinding.clinicianPartyId
                  ? `${status.currentBinding.clinicianPartyName ?? "طبيب"} (#${status.currentBinding.clinicianPartyId})`
                  : "غير مرتبطة"}
              </dd>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <dt className="font-bold text-slate-500">ملف الموارد البشرية</dt>
              <dd className="mt-1 font-bold text-slate-900">
                {status.currentBinding.hrStaffId
                  ? `${status.currentBinding.hrFullName ?? "موظف"} (#${status.currentBinding.hrStaffId})`
                  : "غير مرتبط"}
              </dd>
            </div>
          </dl>

          <form onSubmit={handleBind} className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setPartyMode("link_existing")}
                className={`rounded-xl border px-3 py-2 text-xs font-bold ${
                  partyMode === "link_existing"
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                ربط بجهة طبيب قائمة
              </button>
              <button
                type="button"
                onClick={() => setPartyMode("create_new")}
                className={`rounded-xl border px-3 py-2 text-xs font-bold ${
                  partyMode === "create_new"
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                إنشاء جهة طبيب جديدة للمالك
              </button>
            </div>

            {partyMode === "link_existing" ? (
              <div className="space-y-1">
                <label htmlFor="owner-doctor-party" className="block text-xs font-bold text-slate-700">
                  اختر جهة الطبيب بالمعرّف الصريح
                </label>
                <select
                  id="owner-doctor-party"
                  value={selectedPartyId}
                  onChange={(e) => setSelectedPartyId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900"
                >
                  <option value="">— اختر جهة طبيب —</option>
                  {status.availableDoctorParties.map((p) => (
                    <option key={p.id} value={String(p.id)} disabled={!p.selectableForOwner}>
                      #{p.id} — {p.name}
                      {!p.selectableForOwner ? " (مرتبطة بحساب آخر)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="owner-new-party-name" className="block text-xs font-bold text-slate-700">
                    اسم الطبيب الظاهر في الزيارات والوصفات
                  </label>
                  <input
                    id="owner-new-party-name"
                    type="text"
                    value={newPartyName}
                    onChange={(e) => setNewPartyName(e.target.value)}
                    placeholder="مثال: د. عقلان الكامل"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="owner-new-party-phone" className="block text-xs font-bold text-slate-700">
                    رقم الهاتف (اختياري)
                  </label>
                  <input
                    id="owner-new-party-phone"
                    type="text"
                    dir="ltr"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="owner-specialty" className="block text-xs font-bold text-slate-700">
                  التخصص السريري
                </label>
                <input
                  id="owner-specialty"
                  type="text"
                  value={specialty}
                  onChange={(e) => setSpecialty(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="owner-staff-mode" className="block text-xs font-bold text-slate-700">
                  ملف الموارد البشرية (اختياري)
                </label>
                <select
                  id="owner-staff-mode"
                  value={staffMode}
                  onChange={(e) =>
                    setStaffMode(e.target.value as "skip" | "create_or_update" | "link_existing")
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="skip">دون تعديل ملف الموارد البشرية</option>
                  <option value="create_or_update">إنشاء أو تحديث ملف HR للمالك</option>
                  <option value="link_existing">ربط بملف HR قائم بالمعرّف</option>
                </select>
              </div>
            </div>

            {staffMode === "link_existing" ? (
              <div className="space-y-1">
                <label htmlFor="owner-hr-staff-select" className="block text-xs font-bold text-slate-700">
                  اختر ملف الموارد البشرية
                </label>
                <select
                  id="owner-hr-staff-select"
                  value={selectedStaffId}
                  onChange={(e) => setSelectedStaffId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="">— اختر ملفًا —</option>
                  {status.availableOwnerStaffCandidates.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      #{s.id} — {s.fullName} ({s.jobTitle || s.department})
                    </option>
                  ))}
                </select>
              </div>
            ) : staffMode === "create_or_update" ? (
              <div className="space-y-1">
                <label htmlFor="owner-hr-job-title" className="block text-xs font-bold text-slate-700">
                  المسمى الوظيفي في الموارد البشرية
                </label>
                <input
                  id="owner-hr-job-title"
                  type="text"
                  value={staffJobTitle}
                  onChange={(e) => setStaffJobTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="owner-bind-reason" className="block text-xs font-bold text-slate-700">
                سبب الربط (إلزامي لسجل التدقيق)
              </label>
              <input
                id="owner-bind-reason"
                type="text"
                required
                minLength={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="مثال: ربط حساب المالك بملفه كطبيب معالج"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-navy-900 px-5 py-2.5 text-sm font-bold text-white hover:bg-navy-800 disabled:opacity-50"
            >
              {busy ? "جارٍ الحفظ…" : "حفظ ربط المالك كطبيب"}
            </button>
          </form>

          {status.currentBinding.clinicianPartyId ? (
            <div className="space-y-3 border-t border-slate-200 pt-4">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <Unlink2 className="h-4 w-4 text-rose-600" />
                <span>فك ربط المالك عن جهة الطبيب (مع حفظ كامل التاريخ والوصفات السابقة)</span>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={unbindReason}
                  onChange={(e) => setUnbindReason(e.target.value)}
                  placeholder="سبب فك الربط (إلزامي)"
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleUnbind()}
                  className="inline-flex min-h-10 items-center justify-center rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                >
                  فك الربط
                </button>
              </div>
              {status.currentBinding.hrStaffId ? (
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={unlinkHrStaff}
                    onChange={(e) => setUnlinkHrStaff(e.target.checked)}
                  />
                  <span>فك ربط ملف الموارد البشرية المربوط بحساب المالك أيضًا</span>
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
