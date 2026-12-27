"use client";

import { Layers } from "lucide-react";
import { CEPH_NORM_BANDS } from "@/lib/orthocore/orthoMath";
import { compileMiniCephTrace } from "@/lib/mini-ortho-ceph-trace";
import { CEPH_STAGE_COMPARE_KEYS } from "./constants";
import type { SuperCandidate } from "./types";

type CephStageCompareTableProps = {
  stageTraces: [string, SuperCandidate][];
};

export function CephStageCompareTable({ stageTraces }: CephStageCompareTableProps) {
  if (stageTraces.length < 2) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
      <h4 className="text-xs font-bold text-slate-800 inline-flex items-center gap-1.5">
        <Layers className="w-3.5 h-3.5 text-teal-700" />
        <span>مقارنة القياسات السيفالومترية عبر المراحل ({stageTraces.map(([st]) => st).join(" ↔ ")})</span>
      </h4>
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse bg-white rounded-lg overflow-hidden">
          <thead>
            <tr className="bg-slate-100 text-slate-700">
              <th className="p-2 text-right font-semibold">المعيار</th>
              <th className="p-2 text-center font-semibold">الطبيعي</th>
              {stageTraces.map(([st]) => (
                <th key={st} className="p-2 text-center font-semibold">
                  {st}
                </th>
              ))}
              <th className="p-2 text-center font-semibold">التغيّر (Δ)</th>
            </tr>
          </thead>
          <tbody>
            {CEPH_STAGE_COMPARE_KEYS.map((key) => {
              const rowVals = stageTraces.map(([, item]) => {
                const comp = compileMiniCephTrace(
                  { patientId: item.doc.patientId, caseId: item.doc.caseId },
                  item.doc,
                  {
                    documentId: item.doc.documentId,
                    stage: item.doc.stage,
                    system: "all",
                    landmarks: item.trace.landmarks,
                    calibration: item.trace.calibration,
                  },
                );
                if (!comp.ok) return null;
                return comp.metrics.find((m) => m.key === key)?.value ?? null;
              });
              if (!rowVals.some((v) => v !== null)) return null;
              const firstVal = rowVals[0];
              const lastVal = rowVals[rowVals.length - 1];
              const delta =
                firstVal !== null && lastVal !== null ? Math.round((lastVal - firstVal) * 10) / 10 : null;
              const band = CEPH_NORM_BANDS[key];
              return (
                <tr key={key} className="border-t border-slate-100">
                  <td className="p-2 font-mono font-semibold text-slate-800">{key}</td>
                  <td className="p-2 text-center text-slate-500 font-mono" dir="ltr">
                    {band ? `${band.min}..${band.max}` : "—"}
                  </td>
                  {rowVals.map((val, idx) => (
                    <td key={idx} className="p-2 text-center font-mono font-semibold" dir="ltr">
                      {val ?? "—"}
                    </td>
                  ))}
                  <td className="p-2 text-center font-mono font-bold text-teal-700" dir="ltr">
                    {delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
