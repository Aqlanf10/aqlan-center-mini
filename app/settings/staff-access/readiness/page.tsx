"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";

type Report = {
  checkedAt: string;
  owner: "verified";
  numbering: { state: "verified" } | { state: "locked"; reason: string };
  release: "not-certified";
};

function isReport(v: unknown): v is Report {
  if (!v || typeof v !== "object") return false;
  const x = v as Partial<Report>;
  return x.owner === "verified" && x.release === "not-certified"
    && typeof x.checkedAt === "string" && Number.isFinite(Date.parse(x.checkedAt))
    && (x.numbering?.state === "verified"
        || (x.numbering?.state === "locked" && typeof x.numbering.reason === "string"));
}

export default function StaffGovernanceReadinessPage() {
  const [view, setView] = useState<{ report?: Report; error?: string }>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/staff-access/readiness", { cache: "no-store", signal: request.signal });
        const data: unknown = await response.json();
        if (request.signal.aborted) return;
        if (!response.ok) {
          const message = response.status === 401 ? "انتهت الجلسة. سجّل الدخول من جديد."
            : response.status === 403 ? "جاهزية الحوكمة للمالك الموثّق فقط." : "تعذّر التحقق من جاهزية الحوكمة.";
          setView({ error: message });
        } else {
          setView(isReport(data) ? { report: data } : { error: "لم يرجع الخادم نتيجة قابلة للتحقق." });
        }
      } catch {
        if (!request.signal.aborted) setView({ error: "تعذّر الاتصال بالخادم." });
      }
    })();
    return () => request.abort();
  }, [revision]);

  const report = view.report;
  return <main dir="rtl" className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
    <Link href="/settings/staff-access" className="text-sm font-bold text-brand-blue">الطاقم والصلاحيات</Link>
    <header className="rounded-2xl border bg-white p-5">
      <h1 className="text-xl font-black">جاهزية الحوكمة</h1>
      <p className="mt-1 text-sm text-slate-600">فحص للقراءة فقط. لا يغيّر الصلاحيات أو الترقيم.</p>
    </header>
    {!report && !view.error && <p role="status">جارٍ التحقق…</p>}
    {view.error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4">{view.error}</p>}
    {report && <section aria-label="نتائج الفحص" className="space-y-3">
      <article className="rounded-xl border bg-white p-4"><h2 className="font-bold">هوية المالك</h2><p className="text-sm">تم التحقق من هوية المالك في الجلسة الحالية.</p></article>
      <article className="rounded-xl border bg-white p-4"><h2 className="font-bold">سلطة ترقيم الملفات</h2><p className="text-sm">{report.numbering.state === "verified" ? "اجتازت متطلبات القراءة. هذا الفحص لا يغيّر السلسلة أو يصدر رقمًا." : report.numbering.reason}</p></article>
      <article className="rounded-xl border border-amber-200 bg-amber-50 p-4"><h2 className="font-bold">اعتماد النشر</h2><p className="text-sm">غير معتمد من هذه الشاشة. قبول الاستينج وفحص الاستعادة والرجوع منفصلان.</p></article>
      <p className="text-xs text-slate-600">وقت الفحص: <time dateTime={report.checkedAt}>{new Date(report.checkedAt).toLocaleString("ar-YE", { timeZone: CLINIC_ZONE_FALLBACK })}</time></p>
    </section>}
    <button type="button" className="rounded-lg border bg-white px-4 py-2 text-sm" onClick={() => { setView({}); setRevision(r => r + 1); }}>أعد التحقق</button>
  </main>;
}
