"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { HistoryVoidByNumber } from "./HistoryVoidByNumber";
import { PatientLedger } from "@/components/PatientLedger";
import { HistoricalDocuments } from "@/components/HistoricalDocuments";
import { LegacyTreatmentAgreements } from "@/components/LegacyTreatmentAgreements";
import { LegacyTreatmentForm } from "@/components/LegacyTreatmentForm";
import { LegacyBalanceArrangementPanel, type LegacyOpeningPosition, type LegacyArrangementView } from "@/components/LegacyBalanceArrangementPanel";
import { type Currency } from "@/lib/money";

interface Props {
  patientId: number; patientName: string; fileNumber: string; actor: string;
  view: boolean; ledger: boolean; record: boolean; arrange: boolean; canVoid: boolean;
  document: boolean; correct: boolean; base: Currency;
  services: { id: number; name: string; category: string | null; priceMinor: number }[];
  positions: LegacyOpeningPosition[]; arrangements: LegacyArrangementView[];
}

type ClinicalRow = { id: number; label: string; date: string };
const obj = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";

function clinicalRows(payload: unknown, collection: "agreements" | "documents"): ClinicalRow[] {
  if (!obj(payload) || !Array.isArray(payload[collection])) throw new Error("unavailable");
  return payload[collection].map((entry: unknown) => {
    if (!obj(entry) || !Number.isSafeInteger(entry.id) || typeof entry.historicalAsOf !== "string") throw new Error("unavailable");
    const label = collection === "agreements" ? entry.serviceName : Array.isArray(entry.lines)
      ? entry.lines.map((line: unknown) => obj(line) && typeof line.description === "string" ? line.description : "").filter(Boolean).join("، ")
      : null;
    if (typeof label !== "string") throw new Error("unavailable");
    return { id: Number(entry.id), label, date: entry.historicalAsOf };
  });
}

function ClinicalHistory({ patientId }: {patientId: number}) {
  const [state, setState] = useState<{ treatments: ClinicalRow[]; documents: ClinicalRow[] } | "failed" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function read(resource: string, collection: "agreements" | "documents") {
      const response = await fetch(`/api/patients/${patientId}/${resource}`, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error("unavailable");
      return clinicalRows(await response.json(), collection);
    }
    void Promise.all([read("legacy-treatments", "agreements"), read("historical-documents", "documents")])
      .then(([treatments, documents]) => { if (!controller.signal.aborted) setState({treatments, documents}); })
      .catch(() => { if (!controller.signal.aborted) setState("failed"); });
    return () => controller.abort();
  }, [patientId]);
  if (!state || state === "failed") return <p role="status">{state === "failed" ? "تعذّرت قراءة سجل العلاج المصرّح به." : "جارٍ تحميل سجل العلاج…"}</p>;
  return <div className="grid gap-3 sm:grid-cols-2">{([
    ["العلاجات السابقة", state.treatments], ["وثائق العلاج", state.documents],
  ] as const).map(([title, rows]) => <section key={title} className="rounded-xl border bg-white p-4">
    <h3 className="mb-2 font-bold">{title}</h3>
    {rows.length ? <ul className="space-y-1">{rows.map(row => <li key={row.id}>{row.label} <time className="text-sm text-slate-600">{row.date}</time></li>)}</ul> : <p>لا توجد سجلات.</p>}
  </section>)}</div>;
}

export function StaffHistoryPanel(props: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const active = useRef(false);
  const pending = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  function reload() { setRevision(r => r + 1); router.refresh(); }
  async function submitIntent(intent: string) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/patients/${props.patientId}/legacy-treatments`, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: intent,
      });
      const data: unknown = await response.json();
      if (!active.current) return;
      if (!response.ok) {
        setMessage(obj(data) && typeof data.message === "string" ? data.message : "تعذّر حفظ العلاج السابق.");
        return;
      }
      if (!obj(data) || !obj(data.agreement) || data.agreement.patientId !== props.patientId) throw new Error("unconfirmed");
      setMessage("حُفظ العلاج السابق."); setEditing(false); setUnconfirmed(null); reload();
    } catch {
      if (active.current) {
        setMessage("تعذّر تأكيد نتيجة الحفظ. راجع السجل قبل إدخال اتفاق آخر.");
        setUnconfirmed(intent);
      }
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return <section className="space-y-4" aria-label="سجل المريض المحدد">
    <h2 className="text-xl font-bold">{props.patientName} <bdi className="text-sm text-slate-600">{props.fileNumber}</bdi></h2>
    {message && <p role="status">{message}</p>}
    {props.view && !props.ledger && <ClinicalHistory key={revision} patientId={props.patientId} />}
    {props.canVoid && !props.view && <HistoryVoidByNumber patientId={props.patientId} />}
    {props.ledger && props.view && <LegacyTreatmentAgreements patientId={props.patientId} refreshKey={revision} onChanged={reload} />}
    {props.view && props.ledger && !props.correct && <HistoricalDocuments patientId={props.patientId} refreshKey={revision} />}
    {(props.document || props.correct) && <PatientLedger patientId={props.patientId} historyOnly />}
    {props.record && !editing && <button className="min-h-11 rounded-xl bg-slate-900 px-4 font-bold text-white" onClick={() => setEditing(true)}>تسجيل علاج سابق</button>}
    {unconfirmed && <button type="button" disabled={busy} className="min-h-11 rounded-xl border px-4 font-bold"
      onClick={() => void submitIntent(unconfirmed)}>تحقّق بإعادة طلب الحفظ نفسه</button>}
    {editing && props.record && <LegacyTreatmentForm patientId={props.patientId} base={props.base} services={props.services} positions={props.positions}
      busy={busy || unconfirmed !== null} onSubmit={body => submitIntent(JSON.stringify(body))} onCancel={() => { if (!busy && !unconfirmed) setEditing(false); }} />}
    {props.arrange && <LegacyBalanceArrangementPanel patientId={props.patientId} openingPositions={props.positions}
      arrangements={props.arrangements} canManage onChanged={reload} />}
  </section>;
}
