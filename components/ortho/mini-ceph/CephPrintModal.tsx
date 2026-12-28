"use client";

import { createPortal } from "react-dom";
import type { CephSystemId, Point2D } from "@/lib/orthocore/orthoMath";
import { CEPH_SCHOOLS, CEPH_STAGE_AR } from "./constants";
import { CephTracingSvg } from "./CephTracingSvg";
import type { Calibration, CephCompiledResult, MiniCephDocument } from "./types";

type CephPrintModalProps = {
  doc: MiniCephDocument;
  system: CephSystemId;
  calibration: Calibration | null;
  computed: CephCompiledResult;
  brightness: number;
  contrast: number;
  invertGray: boolean;
  reviewedLandmarks: Record<string, Point2D>;
  showSuperimpose: boolean;
  alignedSuper: Record<string, Point2D> | null;
  showTracing: boolean;
  showTeethAndSoft: boolean;
  showLabels: boolean;
  first: Point2D | null;
  second: Point2D | null;
  tool: string;
  suggestedKeys: ReadonlySet<string>;
  canAct: boolean;
  panMode: boolean;
  onClose: () => void;
};

export function CephPrintModal({
  doc,
  system,
  calibration,
  computed,
  brightness,
  contrast,
  invertGray,
  reviewedLandmarks,
  showSuperimpose,
  alignedSuper,
  showTracing,
  showTeethAndSoft,
  showLabels,
  first,
  second,
  tool,
  suggestedKeys,
  canAct,
  panMode,
  onClose,
}: CephPrintModalProps) {
  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      id="ortho-ceph-print"
      role="dialog"
      aria-modal="true"
      aria-label="معاينة طباعة التحليل السيفالومتري"
      dir="rtl"
      className="fixed inset-0 z-50 overflow-auto bg-white p-6 text-slate-900"
    >
      <style>{`@media print {
              body > :not(#ortho-ceph-print) { display: none !important; }
              #ortho-ceph-print { position: static !important; overflow: visible !important; padding: 0; }
            }`}</style>
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex items-center justify-between border-b pb-3 print:hidden">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
            >
              طباعة / حفظ PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold"
            >
              إغلاق
            </button>
          </div>
          <span className="text-xs text-slate-500">
            {doc.title} · {CEPH_STAGE_AR[doc.stage]} · {CEPH_SCHOOLS[system]}
          </span>
        </div>

        <header className="border-b-2 border-slate-900 pb-2">
          <h1 className="text-xl font-bold">تقرير التحليل السيفالومتري الرقمي (مسودة للمراجعة السريرية)</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            الصورة: {doc.title} ({doc.width}×{doc.height}) · المرحلة: {CEPH_STAGE_AR[doc.stage]} · النظام: {CEPH_SCHOOLS[system]} ·{" "}
            {calibration
              ? `المعايرة: ${calibration.mm} مم (${computed.ok && computed.pixelsPerMm ? computed.pixelsPerMm.toFixed(2) : "—"} px/mm)`
              : "بدون معايرة خطية (زوايا فقط)"}
          </p>
        </header>

        <div className="grid gap-4 md:grid-cols-2 items-start">
          <div
            dir="ltr"
            className="relative w-full overflow-hidden rounded-lg border border-slate-300 bg-black"
            style={{ aspectRatio: `${doc.width} / ${doc.height}` }}
          >
            <img
              src={`/api/documents/${doc.documentId}`}
              alt={doc.title}
              className="size-full block"
              style={{ filter: `brightness(${brightness}%) contrast(${contrast}%) ${invertGray ? "invert(1)" : ""}` }}
            />
            <CephTracingSvg
              width={doc.width}
              height={doc.height}
              landmarks={reviewedLandmarks}
              isLoupeCopy={true}
              showSuperimpose={showSuperimpose}
              alignedSuper={alignedSuper}
              showTracing={showTracing}
              showTeethAndSoft={showTeethAndSoft}
              showLabels={showLabels}
              first={first}
              second={second}
              tool={tool}
              suggestedKeys={suggestedKeys}
              canAct={canAct}
              panMode={panMode}
            />
          </div>

          <div>
            <table className="w-full text-xs border-collapse border border-slate-200">
              <thead>
                <tr className="bg-slate-100">
                  <th className="border border-slate-200 p-1.5 text-right">المعيار</th>
                  <th className="border border-slate-200 p-1.5 text-center">القيمة</th>
                  <th className="border border-slate-200 p-1.5 text-center">الطبيعي</th>
                  <th className="border border-slate-200 p-1.5 text-right">التفسير</th>
                </tr>
              </thead>
              <tbody>
                {(computed.ok ? computed.metrics : []).map((m) => (
                  <tr key={m.key}>
                    <td className="border border-slate-200 p-1.5 font-semibold">{m.labelAr}</td>
                    <td className="border border-slate-200 p-1.5 text-center font-mono" dir="ltr">
                      {m.value === null ? "—" : `${m.value}${m.unit === "deg" ? "°" : ` ${m.unit}`}`}
                    </td>
                    <td className="border border-slate-200 p-1.5 text-center font-mono text-slate-600" dir="ltr">
                      {m.normRange || "—"}
                    </td>
                    <td className="border border-slate-200 p-1.5 text-slate-700">{m.interpretation ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
