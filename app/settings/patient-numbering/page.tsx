"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { PatientNumberingEditor } from "@/components/settings/PatientNumberingEditor";
import { readPatientNumberingView, type PatientNumberingView } from "@/lib/patient-numbering-view";

export default function PatientNumberingPage() {
  const [view, setView] = useState<PatientNumberingView>({ kind: "loading" });
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/settings/patient-numbering", {
          cache: "no-store",
          signal: request.signal,
        });
        const body: unknown = response.status === 401 || response.status === 403
          ? null
          : await response.json();
        if (!request.signal.aborted) setView(readPatientNumberingView(response.status, body));
      } catch {
        if (!request.signal.aborted) {
          setView({ kind: "error", message: "تعذّر الاتصال للتحقق من الترقيم. جرّب مرة أخرى." });
        }
      }
    }
    void load();
    return () => request.abort();
  }, [refresh]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 px-4 pb-8" dir="rtl">
      <PageHeader title="ترقيم ملفات المرضى" subtitle="إدارة سلسلة الأرقام للملفات الجديدة فقط." />
      <Link href="/settings" className="inline-block text-sm font-bold text-brand-blue">العودة إلى الإعدادات</Link>
      <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
        تغيير البادئة أو رقم البداية لا يغيّر رقم أي ملف سابق. المعاينة قبل الحفظ للرقم المطلوب،
        ويتحقق النظام من توفره عند الحفظ.
      </p>
      {view.kind === "loading" ? <p role="status">جارٍ التحقق من جاهزية الترقيم…</p> : null}
      {view.kind === "ready" ? (
        <section aria-label="سلسلة الترقيم الحالية">
          <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div>
              <dt className="text-xs text-slate-600">البادئة المعتمدة</dt>
              <dd className="mt-1 font-bold text-navy-900"><bdi>{view.snapshot.prefix}</bdi></dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600">الرقم القادم عند آخر تحديث</dt>
              <dd className="mt-1 font-bold text-navy-900"><bdi>{view.snapshot.nextNumber}</bdi></dd>
            </div>
          </dl>
          <PatientNumberingEditor initial={view.snapshot} onSaved={(snapshot) => setView({ kind: "ready", snapshot })} />
        </section>
      ) : null}
      {view.kind === "locked" || view.kind === "forbidden" || view.kind === "error" ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-black text-navy-950">{view.kind === "locked" ? "التفعيل مقفل" : view.kind === "forbidden" ? "إعدادات المالك فقط" : "تعذّر التحقق"}</h2>
          <p role="status" className="mt-1 text-sm text-slate-600">{view.message}</p>
          {view.kind !== "forbidden" ? <button type="button" className="mt-2 text-sm font-bold text-brand-blue" onClick={() => {
            setView({ kind: "loading" });
            setRefresh((value) => value + 1);
          }}>أعد التحقق</button> : null}
        </section>
      ) : null}
    </div>
  );
}
