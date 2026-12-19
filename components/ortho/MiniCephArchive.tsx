"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { CephAnalysis } from "@/components/PatientCeph";

export function MiniCephArchive({ patientId, caseId }: { patientId: number; caseId: number | null }) {
  const [expanded, setExpanded] = useState(false);
  return <div className="rounded-xl border bg-white p-3 text-sm">
    <button type="button" className="font-semibold" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      الدراسات السيفالومترية المحفوظة سابقًا
    </button>
    {expanded && <ArchiveList key={`${patientId}:${caseId ?? "intake"}`} patientId={patientId} caseId={caseId} />}
  </div>;
}

function archiveId(raw: unknown): number | null {
  // PostgreSQL bigint IDs can arrive as decimal text; never round an unsafe ID.
  const id = typeof raw === "string" && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : raw;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function ArchiveList({ patientId, caseId }: { patientId: number; caseId: number | null }) {
  const [state, setState] = useState<CephAnalysis[] | "loading" | "error">("loading");
  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/patients/${patientId}/ceph`, { cache: "no-store", signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json() as { analyses?: CephAnalysis[] };
        if (!Array.isArray(data.analyses)) throw Error();
        if (!abort.signal.aborted) setState(data.analyses.flatMap(item => {
          if (item.patientId !== patientId || (item.orthoCaseId !== null && item.orthoCaseId !== caseId)) return [];
          const id = archiveId(item.id);
          return id === null ? [] : [{ ...item, id }];
        }));
      }).catch(() => { if (!abort.signal.aborted) setState("error"); });
    return () => abort.abort();
  }, [patientId, caseId]);

  if (state === "loading") return <p role="status">جارٍ تحميل الأرشيف…</p>;
  if (state === "error") return <p role="alert">تعذّر تحميل الدراسات السابقة. أغلق الأرشيف وافتحه للمحاولة.</p>;
  if (state.length === 0) return <p className="text-slate-600">لا توجد دراسات مرتبطة بهذه الحالة أو دراسات قديمة غير مرتبطة.</p>;
  const inCase = state.filter(item => caseId !== null && item.orthoCaseId === caseId);
  const unlinked = state.filter(item => item.orthoCaseId === null);
  return <>
    {inCase.length > 0 && <ArchiveGroup title="دراسات مرتبطة بالحالة المحددة" studies={inCase} />}
    {unlinked.length > 0 && <ArchiveGroup title="دراسات قديمة في ملف المريض غير مرتبطة بحالة"
      studies={unlinked} />}
  </>;
}

function ArchiveGroup({ title, studies }: { title: string; studies: CephAnalysis[] }) {
  return <section aria-label={title} className="mt-3">
    <h4 className="font-medium text-slate-700">{title}</h4>
    <ul className="mt-2 space-y-2">
      {studies.map(study => <li key={study.id} className="flex flex-wrap items-center justify-between gap-1 border-t pt-2">
        <span>دراسة #{study.id} · <bdi>{study.xrayDate ?? study.createdAt.slice(0, 10)}</bdi> ·
          {" "}{study.status === "completed" ? "معتمدة" : study.status === "discarded" ? "مستبعدة" : "مسودة قديمة"}
        </span>
        {study.findings && <span dir="ltr">{study.findings.anb === null ? "" : `ANB: ${study.findings.anb}°`}</span>}
        {study.status !== "discarded" && <Link href={`/print/ceph/${study.id}`} target="_blank" rel="noopener noreferrer"
          className="underline">عرض التقرير والطباعة</Link>}
      </li>)}
    </ul>
  </section>;
}
