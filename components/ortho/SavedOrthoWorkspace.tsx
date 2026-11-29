"use client";

import { useEffect, useState } from "react";
import type { OrthoWorkspaceRecord } from "@/lib/ortho-workspace-types";

interface SavedScope {
  orthoCaseId: number | null;
  startDate: string | null;
}

interface SavedRecord {
  workspace: OrthoWorkspaceRecord;
  revisions: number[];
  documents: { id: number; title: string; parentDocumentId: number | null; removedAt: string | null }[];
}

function useRead<T>(url: string) {
  const [result, setResult] = useState<{ url: string; data?: T; error?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: T = await response.json();
        if (!controller.signal.aborted) setResult({ url, data });
      } catch {
        if (!controller.signal.aborted) setResult({ url, error: "تعذّر عرض السجل. تحقّق من صلاحية الوصول وأعد المحاولة." });
      }
    }
    void load();
    return () => controller.abort();
  }, [url]);
  return result?.url === url ? result : null;
}

function RecordContents({ data }: { data: SavedRecord }) {
  const record = data.workspace;
  const media = Array.isArray(record.orthoCoreCase?.media) ? record.orthoCoreCase.media : [];
  return <>
    {record.questionnaire.chiefComplaint && <div><strong>الشكوى الرئيسية</strong><p>{record.questionnaire.chiefComplaint}</p></div>}
    {record.diagnosisSummary.finalDiagnosisAr && <div><strong>التشخيص</strong><p>{record.diagnosisSummary.finalDiagnosisAr}</p></div>}
    {data.documents.length > 0 && <ul className="space-y-2" aria-label="صور الحالة">
      {data.documents.map(doc => {
        const url = `/api/documents/${doc.id}`;
        const editor = media.find(item => item?.originalUrl === url || item?.id === `doc-${doc.id}`)?.editorState;
        return <li key={doc.id}>
          <a href={url} target="_blank" rel="noreferrer" className="font-bold text-navy-800 underline">{doc.title}</a>
          <span className="ms-2 text-slate-600">{doc.parentDocumentId ? "نسخة مشتقة" : "صورة أصلية"}{doc.removedAt ? " · مخفية" : ""}</span>
          {typeof editor?.cropRatio === "string" && <p>نسبة القصّ <bdi>{editor.cropRatio}</bdi></p>}
          {Array.isArray(editor?.annotations) && editor.annotations.length > 0 && <ul aria-label="تعليقات الصورة">
            {editor.annotations.map((annotation: { text?: unknown; type?: unknown }, index: number) =>
              <li key={index}>{typeof annotation?.text === "string" && annotation.text
                ? annotation.text : annotation?.type === "point" ? "نقطة" : `علامة ${index + 1}`}</li>)}
          </ul>}
        </li>;
      })}
    </ul>}
    <details>
      <summary className="cursor-pointer text-navy-800">بيانات الإصدار كاملة</summary>
      <pre dir="auto" className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(record, null, 2)}</pre>
    </details>
  </>;
}

function SavedCase({ patientId, caseId }: { patientId: number; caseId: number | null }) {
  const [revision, setRevision] = useState("");
  const params = new URLSearchParams();
  if (caseId !== null) params.set("orthoCaseId", String(caseId));
  if (revision) params.set("revision", revision);
  const result = useRead<SavedRecord>(`/api/ortho/workspace/${patientId}?${params}`);
  if (!result?.data) return <p role="status">{result?.error ?? "جارٍ تحميل الإصدار…"}</p>;
  const { workspace, revisions } = result.data;
  if (workspace.patientId !== patientId || workspace.orthoCaseId !== caseId || (revision && Number(revision) !== workspace.revision)) {
    return <p role="alert">تعذّر مطابقة الإصدار بالحالة المطلوبة.</p>;
  }
  return <>
    <label className="block">الإصدار
      <select data-testid="ortho-revision-switcher" className="ms-2 rounded border px-2 py-1" value={revision}
        onChange={event => setRevision(event.target.value)}>
        <option value="">السجل الحالي</option>
        {revisions.map(number => <option key={number} value={number}>الإصدار {number}</option>)}
      </select>
    </label>
    <p className="text-slate-600">رقم الإصدار {workspace.revision}{workspace.updatedBy ? ` · ${workspace.updatedBy}` : ""}</p>
    <RecordContents data={result.data} />
  </>;
}

function SavedCases({ patientId }: { patientId: number }) {
  const result = useRead<{ cases: SavedScope[] }>(`/api/ortho/workspace/${patientId}?view=cases`);
  const [selection, setSelection] = useState("");
  if (!result?.data) return <p role="status">{result?.error ?? "جارٍ تحميل الحالات…"}</p>;
  if (!result.data.cases.length) return <p>لا يوجد سجل تقويم محفوظ.</p>;
  const scope = result.data.cases.find(row => String(row.orthoCaseId ?? "intake") === selection) ?? result.data.cases[0];
  const scopeKey = String(scope.orthoCaseId ?? "intake");
  return <div className="mt-3 space-y-3">
    <label className="block">الحالة
      <select data-testid="ortho-case-switcher" className="ms-2 rounded border px-2 py-1" value={scopeKey}
        onChange={event => setSelection(event.target.value)}>
        {result.data.cases.map(row => <option key={row.orthoCaseId ?? "intake"} value={row.orthoCaseId ?? "intake"}>
          {row.orthoCaseId === null ? "سجل الاستقبال الأولي" : `حالة #${row.orthoCaseId}${row.startDate ? ` · ${row.startDate}` : ""}`}
        </option>)}
      </select>
    </label>
    <SavedCase key={scopeKey} patientId={patientId} caseId={scope.orthoCaseId} />
  </div>;
}

export function SavedOrthoWorkspace({ patientId, initiallyOpen }: { patientId: number; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  return <section data-testid="ortho-readonly-viewer" className="mb-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">
    <button type="button" className="font-bold text-navy-800" aria-expanded={open} onClick={() => setOpen(!open)}>
      عرض سجل التقويم المحفوظ
    </button>
    {open && <SavedCases patientId={patientId} />}
  </section>;
}
