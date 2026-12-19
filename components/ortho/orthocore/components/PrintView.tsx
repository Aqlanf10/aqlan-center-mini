"use client";

import { PHASE_LABEL } from "@/lib/ortho";

import React, { useState } from "react";
import { createPortal } from "react-dom";
import type { PresentationDeck } from "@/lib/ortho-case-presentation";
import { computeBoltonAndSpace } from "@/lib/orthocore/orthoMath";
import { STAGE_LABELS, tr } from "../i18n/translations";
import type { Language, PatientCase, ToothStatus } from "../types/ortho";

const FDI_UPPER_ROW = ["18", "17", "16", "15", "14", "13", "12", "11", "21", "22", "23", "24", "25", "26", "27", "28"];
const FDI_LOWER_ROW = ["48", "47", "46", "45", "44", "43", "42", "41", "31", "32", "33", "34", "35", "36", "37", "38"];
const TOOTH_BADGE_STYLE: Record<ToothStatus, string> = {
  present: "bg-white border-slate-300 text-slate-900",
  missing: "bg-rose-100 border-rose-300 text-rose-900 line-through",
  unerupted: "bg-slate-100 border-slate-300 text-slate-600",
  impacted: "bg-amber-100 border-amber-400 text-amber-900",
  restored: "bg-sky-100 border-sky-300 text-sky-900",
  caries: "bg-rose-50 border-rose-400 text-rose-800",
  extract_planned: "bg-orange-100 border-orange-400 text-orange-900",
  bracketed: "bg-teal-50 border-teal-400 text-teal-900",
};

export interface ReportPhoto {
  id: string;
  title: string;
  url: string;
  stage?: string;
}

export interface PrintDossierSections {
  editableNarrative: boolean;
  presentationSlides: boolean;
  demographicsAndAlerts: boolean;
  clinicalExamAndFdi: boolean;
  diagnosticAnalyses: boolean;
  diagnosisAndProblems: boolean;
  treatmentPlanAndMechanics: boolean;
  sessionsSummary: boolean;
  retentionProtocol: boolean;
  diagnosticMedia: boolean;
}

export function PrintView({
  deck,
  photos,
  lang,
  patient,
  anonymize = false,
  narrativeOnly = false,
  slidesOnly = false,
  customNarrativeTitle,
  customNarrativeBody,
  onClose,
}: {
  deck: PresentationDeck;
  photos: ReportPhoto[];
  lang: Language;
  patient?: PatientCase;
  anonymize?: boolean;
  narrativeOnly?: boolean;
  slidesOnly?: boolean;
  customNarrativeTitle?: string;
  customNarrativeBody?: string;
  onClose: () => void;
}) {
  const [sections, setSections] = useState<PrintDossierSections>({
    editableNarrative: Boolean(customNarrativeBody?.trim()),
    presentationSlides: !narrativeOnly,
    demographicsAndAlerts: Boolean(patient),
    clinicalExamAndFdi: Boolean(patient),
    diagnosticAnalyses: Boolean(patient),
    diagnosisAndProblems: Boolean(patient),
    treatmentPlanAndMechanics: Boolean(patient),
    sessionsSummary: Boolean(patient && patient.sessions.length > 0),
    retentionProtocol: Boolean(patient),
    diagnosticMedia: !slidesOnly && photos.length > 0,
  });

  const toggle = (k: keyof PrintDossierSections) =>
    setSections((prev) => ({ ...prev, [k]: !prev[k] }));

  const fdiFindings = patient
    ? Object.values(patient.clinicalExam.fdiChart ?? {}).filter((entry) => entry.status !== "present" || entry.note)
    : [];

  const eligibleAnalyses = (patient?.analyses ?? []).filter(a => {
    if (("archivedAt" in a && a.archivedAt) || ("archived" in a && a.archived) ||
        ("status" in a && a.status === "archived") || ("approvalStatus" in a && a.approvalStatus === "archived")) return false;
    if (a.analysisType !== "cephalometric" && a.analysisType !== "photo_analysis") return true;
    return photos.some(p => p.id === a.linkedMediaId && p.stage === a.stage &&
      p.url === "/api/documents/" + p.id.slice(4));
  });
  const cephAnalyses = patient
    ? eligibleAnalyses.filter((a) => a.analysisType === "cephalometric")
    : [];
  const castAnalyses = patient
    ? eligibleAnalyses.filter((a) => a.analysisType === "cast_bolton" || a.analysisType === "mixed_dentition")
    : [];
  const photoAnalyses = patient
    ? eligibleAnalyses.filter((a) => a.analysisType === "photo_analysis")
    : [];
  const scannerAnalyses = patient
    ? eligibleAnalyses.filter((a) => a.analysisType === "model3d_mesh")
    : [];
  const cbctAnalyses = patient
    ? eligibleAnalyses.filter((a) => a.analysisType === "cbct_3d")
    : [];
  const totalDiagnosticAnalyses =
    cephAnalyses.length + castAnalyses.length + photoAnalyses.length + scannerAnalyses.length + cbctAnalyses.length;

  const stageLabel = patient
    ? lang === "ar"
      ? STAGE_LABELS[patient.stage]?.ar ?? patient.stage
      : STAGE_LABELS[patient.stage]?.en ?? patient.stage
    : "";

  const remainingPhotos = photos.filter(photo => !sections.presentationSlides ||
    !deck.slides.some(slide => slide.photoIds?.length === 1 && photo.id === `doc-${slide.photoIds[0]}`));

  return createPortal(
    <div
      id="ortho-case-print"
      role="dialog"
      aria-modal="true"
      aria-label={tr(lang, "معاينة الطباعة", "Print preview")}
      dir={lang === "ar" ? "rtl" : "ltr"}
      className="fixed inset-0 z-50 overflow-auto bg-white p-6 text-slate-900"
    >
      <style>{`@media print {
        body > :not(#ortho-case-print) { display: none !important; }
        #ortho-case-print { position: static !important; overflow: visible !important; padding: 0; }
        #ortho-case-print figure, #ortho-case-print section { break-inside: avoid; }
      }`}</style>
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Interactive Print Controls Bar (Hidden in Print) */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
                onClick={() => window.print()}
              >
                {tr(lang, "طباعة / حفظ PDF", "Print / Save PDF")}
              </button>
              <button
                type="button"
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold hover:bg-slate-100"
                onClick={onClose}
              >
                {tr(lang, "إغلاق", "Close")}
              </button>
            </div>
            <span className="text-xs font-mono text-slate-500">{deck.generatedAt.slice(0, 10)}</span>
          </div>

          {patient && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-200 pt-2.5 text-xs">
              <span className="font-bold text-slate-700">{tr(lang, "أقسام ملف الطباعة:", "Dossier Sections:")}</span>
              {(
                [
                  ...(customNarrativeBody?.trim() ? [["editableNarrative", "التقرير المحرّر", "Edited Narrative"] as const] : []),
                  ["presentationSlides", "ملخص العرض", "Presentation Summary"],
                  ["demographicsAndAlerts", "البيانات والتاريخ الطبي", "Demographics & History"],
                  ["clinicalExamAndFdi", "الفحص ومخطط FDI", "Clinical Exam & FDI"],
                  ["diagnosticAnalyses", "التحليلات والقياسات الكاملة", "All Diagnostic Analyses"],
                  ["diagnosisAndProblems", "المشكلات والتشخيص", "Problems & Diagnosis"],
                  ["treatmentPlanAndMechanics", "خطة العلاج والميكانيكا", "Plan & Mechanics"],
                  ["sessionsSummary", "سجل الجلسات", "Sessions Table"],
                  ["retentionProtocol", "التثبيت", "Retention"],
                  ["diagnosticMedia", "الصور والأشعة", "Clinical Photos"],
                ] as const
              ).map(([key, ar, en]) => (
                <label key={key} className="inline-flex items-center gap-1 cursor-pointer text-slate-700">
                  <input
                    type="checkbox"
                    checked={sections[key]}
                    onChange={() => toggle(key)}
                  />
                  <span>{lang === "ar" ? ar : en}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Official Clinic Dossier Header */}
        <header className="border-b-2 border-slate-900 pb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold text-slate-950">{deck.clinicName}</h1>
            <p className="mt-1 text-sm font-semibold text-slate-700">{deck.displayPatientLabel}</p>
            {patient && (
              <p className="text-xs text-slate-600 mt-0.5">
                {tr(lang, "المرحلة:", "Stage:")} {stageLabel} · {tr(lang, "الطبيب المعالج:", "Clinician:")} {patient.assignedDoctor}
              </p>
            )}
          </div>
          <div className="text-end text-xs text-slate-600">
            <p className="font-mono">{deck.generatedAt.slice(0, 10)}</p>
            {anonymize && (
              <p className="mt-1 rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                {tr(lang, "نسخة مجهّلة الهوية", "ANONYMIZED COPY")}
              </p>
            )}
          </div>
        </header>

        {/* 1. Custom Editable Clinical Narrative */}
        {sections.editableNarrative && customNarrativeBody && customNarrativeBody.trim().length > 0 && (
          <section className="rounded-xl border border-slate-300 bg-slate-50/70 p-4 space-y-2">
            <h2 className="text-base font-bold text-slate-950">
              {customNarrativeTitle || tr(lang, "التقرير السريري المحرّر", "Edited Clinical Report")}
            </h2>
            <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
              {customNarrativeBody}
            </div>
          </section>
        )}

        {/* 2. Server-Verified Presentation Slides */}
        {sections.presentationSlides &&
          deck.slides.map((slide) => (
            <section key={slide.id} data-presentation-slide={slide.id}
              className={`border-t border-slate-200 pt-3 ${slidesOnly ? "print:break-before-page first-of-type:print:break-before-auto" : ""}`}>
              <h2 className="text-base font-bold text-slate-950">{slide.titleAr}</h2>
              {slide.subtitleAr && <p className="text-xs text-slate-600 mt-0.5">{slide.subtitleAr}</p>}
              {slide.approvalBadgeAr && <p className="text-xs font-semibold text-amber-900">{slide.approvalBadgeAr}</p>}
              {slide.photoIds && (slidesOnly || sections.diagnosticMedia) && (
                <div className={slide.photoIds.length > 1 ? "grid grid-cols-3 gap-2" : ""}>
                  {slide.photoIds.map(id => {
                    const photo = photos.find(p => p.id === `doc-${id}`);
                    if (!photo) return null;
                    return (
                      <figure key={id} className="relative mx-auto max-w-full" dir="ltr"
                        style={{ width: slide.photoAspect ? `${55 * slide.photoAspect}vh` : "fit-content" }}>
                        <img src={photo.url} alt={photo.title} className={slide.photoAspect ? "block w-full h-auto" : "block max-h-[24vh] max-w-full"} />
                        {slide.drawing && (
                          <svg data-testid="presentation-trace" className="absolute inset-0 h-full w-full" aria-hidden="true">
                            {slide.drawing.segments.map(([a,b],i) => (
                              <line key={i} x1={a.x*100+"%"} y1={a.y*100+"%"} x2={b.x*100+"%"} y2={b.y*100+"%"} stroke="#00cec0" strokeWidth={1.5} />
                            ))}
                            {slide.drawing.marks.map(mark => (
                              <g key={mark.label}>
                                <circle cx={mark.x*100+"%"} cy={mark.y*100+"%"} r={3} fill="#ffca41" stroke="#102c40" />
                                <text x={mark.x*100+"%"} y={mark.y*100+"%"} dx={mark.x > .85 ? -5 : 5}
                                  textAnchor={mark.x > .85 ? "end" : "start"} dy={3} fontSize={10} fill="white" paintOrder="stroke" stroke="#102c40" strokeWidth={2}>{mark.label}</text>
                              </g>
                            ))}
                          </svg>
                        )}
                      </figure>
                    );
                  })}
                </div>
              )}
              {slide.tables?.map((table,index) => (
                <table key={index} className="mt-2 w-full border-collapse text-xs">
                  <thead><tr>{table.headers.map((title,i) => <th key={i} className="border p-2">{title}</th>)}</tr></thead>
                  <tbody>{table.rows.map((row,i) => <tr key={i}>{row.map((cell,j) =>
                    <td key={j} className="border p-2">{cell}</td>)}</tr>)}</tbody>
                </table>
              ))}
              {!slide.tables?.length && <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-slate-800">
                {slide.bulletsAr.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>}
            </section>
          ))}

        {/* 3. Demographics, Chief Complaint & Medical Alerts */}
        {sections.demographicsAndAlerts && patient && (
          <section className="border-t border-slate-200 pt-3 space-y-2">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, "الشكوى الرئيسية والتنبيهات الطبية", "Chief Complaint & Medical Alerts")}
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <div className="rounded-lg border border-slate-200 p-2.5">
                <p className="font-bold text-slate-700">{tr(lang, "الشكوى الرئيسية", "Chief Complaint")}</p>
                <p className="mt-0.5 text-slate-800">{patient.chiefComplaintPatientWords || "—"}</p>
              </div>
              <div className="rounded-lg border border-slate-200 p-2.5">
                <p className="font-bold text-slate-700">{tr(lang, "التاريخ الطبي والحساسية والأدوية", "Medical History, Allergies & Medications")}</p>
                <p className="mt-0.5 text-slate-800">
                  {tr(lang, "التاريخ الطبي:", "Medical:")} {patient.questionnaire.medicalHistory.value || patient.questionnaire.medicalHistory.status} ·{" "}
                  {tr(lang, "الحساسية:", "Allergies:")} {patient.questionnaire.allergies.value || patient.questionnaire.allergies.status} ·{" "}
                  {tr(lang, "الأدوية:", "Meds:")} {patient.questionnaire.medications.value || patient.questionnaire.medications.status}
                </p>
              </div>
            </div>
          </section>
        )}

        {/* 4. Clinical Exam & FDI Tooth Chart Summary */}
        {sections.clinicalExamAndFdi && patient && (
          <section className="border-t border-slate-200 pt-3 space-y-2">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, "الفحص السريري ومخطط الأسنان (FDI)", "Clinical Examination & FDI Dental Chart")}
            </h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
              {[
                [tr(lang, "البروفايل", "Profile"), patient.clinicalExam.extraoral.profile.value],
                [tr(lang, "تناظر الوجه", "Symmetry"), patient.clinicalExam.extraoral.symmetry.value],
                [tr(lang, "مرحلة الأسنان", "Dentition"), patient.clinicalExam.intraoral.dentitionStage.value],
                [tr(lang, "Overjet", "Overjet"), patient.clinicalExam.intraoral.overjetMm.value],
                [tr(lang, "Overbite", "Overbite"), patient.clinicalExam.intraoral.overbiteMm.value],
                [tr(lang, "الأرحاء يمين", "Molar Right"), patient.clinicalExam.intraoral.molarRelRight.value],
                [tr(lang, "الأرحاء يسار", "Molar Left"), patient.clinicalExam.intraoral.molarRelLeft.value],
                [tr(lang, "الازدحام العلوي/السفلي", "Crowding U/L"), `${patient.clinicalExam.intraoral.crowdingUpper.value || "—"} / ${patient.clinicalExam.intraoral.crowdingLower.value || "—"}`],
              ].map(([k, v]) => (
                <div key={k} className="rounded border border-slate-200 p-2">
                  <p className="text-[11px] text-slate-500">{k}</p>
                  <p className="font-semibold text-slate-900">{v || "—"}</p>
                </div>
              ))}
            </div>
            {fdiFindings.length > 0 && (
              <div className="rounded-lg border border-slate-200 p-2.5 text-xs space-y-1.5">
                <p className="font-bold text-slate-800">{tr(lang, "مخطط الأسنان (Palmer / FDI):", "Palmer / FDI Dental Chart:")}</p>
                <div className="overflow-x-auto" dir="ltr">
                  <div className="grid gap-0.5 text-[10px] font-mono min-w-[540px]" style={{ gridTemplateColumns: "repeat(16, minmax(0, 1fr))" }}>
                    {[...FDI_UPPER_ROW, ...FDI_LOWER_ROW].map((fdi) => {
                      const entry = patient.clinicalExam.fdiChart[fdi];
                      const status: ToothStatus = entry?.status ?? "present";
                      return (
                        <div
                          key={fdi}
                          title={entry?.note || status}
                          className={`border rounded px-0.5 py-1 text-center ${TOOTH_BADGE_STYLE[status] ?? TOOTH_BADGE_STYLE.present}`}
                        >
                          <div className="font-bold">{fdi}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fdiFindings.map((entry) => (
                    <span key={entry.fdi} className="rounded bg-slate-100 px-2 py-0.5 font-mono">
                      #{entry.fdi}: {entry.status}{entry.note ? ` (${entry.note})` : ""}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* 5. All Saved Diagnostic Analyses (Ceph, Bolton/Cast/Mixed, Photos, 3D Scanner, CBCT) */}
        {sections.diagnosticAnalyses && totalDiagnosticAnalyses > 0 && (
          <section className="border-t border-slate-200 pt-3 space-y-4" data-testid="print-all-diagnostic-analyses">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, `التحليلات والقياسات التشخيصية المسجلة (${totalDiagnosticAnalyses})`, `Recorded Diagnostic Analyses (${totalDiagnosticAnalyses})`)}
            </h2>

            {(
              [
                {
                  id: "ceph",
                  titleAr: "التحليلات السيفالومترية (Cephalometrics)",
                  titleEn: "Cephalometric Analyses",
                  items: cephAnalyses,
                },
                {
                  id: "cast",
                  titleAr: "تحليل القوالب وبولتون والمسافة والأسنان المختلطة (Bolton / Cast / Mixed)",
                  titleEn: "Cast, Bolton, Space & Mixed Dentition Analyses",
                  items: castAnalyses,
                },
                {
                  id: "photo",
                  titleAr: "تحليل الصور الوجهية والابتسامة والصور الفموية (Photo Analysis)",
                  titleEn: "Facial, Smile & Intraoral Photo Analyses",
                  items: photoAnalyses,
                },
                {
                  id: "scanner",
                  titleAr: "قياسات الماسح والنماذج ثلاثية الأبعاد المعايرة (3D STL / OBJ Scanner)",
                  titleEn: "Calibrated 3D Model Scanner Suites",
                  items: scannerAnalyses,
                },
                {
                  id: "cbct",
                  titleAr: "قياسات الأشعة المقطعية ثلاثية الأبعاد (CBCT / DICOM)",
                  titleEn: "CBCT / DICOM Measurement Suites",
                  items: cbctAnalyses,
                },
              ] as const
            )
              .filter((group) => group.items.length > 0)
              .map((group) => (
                <div key={group.id} className="space-y-2" data-testid={`print-analyses-group-${group.id}`}>
                  <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-1">
                    {lang === "ar" ? group.titleAr : group.titleEn} ({group.items.length})
                  </h3>
                  {group.items.map((analysis) => {
                    const validMetrics = analysis.metrics.filter((m) => m.value !== null && Number.isFinite(m.value));
                    const isCastDraft = analysis.analysisType === "cast_bolton" || analysis.analysisType === "mixed_dentition";
                    const stageDescriptor = isCastDraft
                      ? `${analysis.analysisType === "mixed_dentition" ? tr(lang, "الأسنان المختلطة", "Mixed Dentition") : tr(lang, "الأسنان الدائمة", "Permanent Dentition")}${analysis.createdAt ? ` · ${analysis.createdAt.slice(0, 10)}` : ""}`
                      : `${analysis.stage || ""}${analysis.stage && analysis.analysisSystem ? " · " : ""}${analysis.analysisSystem || ""}`;
                    const bolton =
                      analysis.analysisType === "cast_bolton" && analysis.toothWidths && Object.keys(analysis.toothWidths).length >= 12
                        ? computeBoltonAndSpace(
                            analysis.toothWidths,
                            analysis.spaceAvailableUpper ?? null,
                            analysis.spaceAvailableLower ?? null,
                          )
                        : null;
                    return (
                      <div key={analysis.id} className="space-y-1">
                        <p className="text-xs font-semibold text-slate-700">
                          {analysis.templateName || analysis.analysisType} · {stageDescriptor} · v{analysis.version}
                          {analysis.analysisType === "model3d_mesh" && (
                            <span> · {analysis.linkedMediaId} · {analysis.examiner} · {analysis.createdAt?.slice(0, 10)}</span>
                          )}
                          {(!analysis.approvedAt || !analysis.approvedBy) && <span> · {tr(lang, "مسودة", "Draft")}</span>}
                          {analysis.calibrationValid === false ? ` · ${tr(lang, "بدون معايرة خطية", "Uncalibrated")}` : ""}
                        </p>
                        {bolton && (bolton.anteriorRatio !== null || bolton.overallRatio !== null) && (
                          <div className="rounded border border-teal-200 bg-teal-50/50 px-2.5 py-1.5 text-[11px] flex flex-wrap gap-4" data-testid="print-bolton-summary">
                            {bolton.anteriorRatio !== null && (
                              <span>
                                <strong>{tr(lang, "بولتون الأمامي (6):", "Anterior Bolton (6):")}</strong>{" "}
                                <span dir="ltr" className="font-mono">{bolton.anteriorRatio.toFixed(1)}%</span>
                                {bolton.anteriorExcess !== null && bolton.anteriorExcess !== 0 ? ` (${bolton.anteriorExcessArch === "lower" ? tr(lang, "زيادة سفلية", "Mand. excess") : tr(lang, "زيادة علوية", "Max. excess")} ${Math.abs(bolton.anteriorExcess).toFixed(1)} mm)` : ""}
                              </span>
                            )}
                            {bolton.overallRatio !== null && (
                              <span>
                                <strong>{tr(lang, "بولتون الكلي (12):", "Overall Bolton (12):")}</strong>{" "}
                                <span dir="ltr" className="font-mono">{bolton.overallRatio.toFixed(1)}%</span>
                                {bolton.overallExcess !== null && bolton.overallExcess !== 0 ? ` (${bolton.overallExcessArch === "lower" ? tr(lang, "زيادة سفلية", "Mand. excess") : tr(lang, "زيادة علوية", "Max. excess")} ${Math.abs(bolton.overallExcess).toFixed(1)} mm)` : ""}
                              </span>
                            )}
                          </div>
                        )}
                        {validMetrics.length > 0 ? (
                          <table className="w-full text-xs border-collapse border border-slate-200">
                            <thead>
                              <tr className="bg-slate-100">
                                <th className="border border-slate-200 p-1.5 text-start">{tr(lang, "المعيار", "Metric")}</th>
                                <th className="border border-slate-200 p-1.5 text-center">{tr(lang, "القيمة", "Value")}</th>
                                <th className="border border-slate-200 p-1.5 text-center">{tr(lang, "المرجع", "Norm")}</th>
                                <th className="border border-slate-200 p-1.5 text-start">{tr(lang, "التفسير", "Interpretation")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {validMetrics.map((m) => {
                                const signedMetric = (m as { signed?: boolean }).signed === true;
                                const formattedNum =
                                  signedMetric && m.value !== null && m.value > 0 ? `+${m.value}` : String(m.value);
                                return (
                                  <tr key={m.key} data-print-metric={m.key}>
                                    <td className="border border-slate-200 p-1.5 font-medium">{lang === "ar" ? m.labelAr : m.labelEn}</td>
                                    <td className="border border-slate-200 p-1.5 text-center font-mono font-bold" dir="ltr">
                                      {formattedNum}{m.unit === "deg" ? "°" : m.unit === "%" ? "%" : ` ${m.unit}`}
                                    </td>
                                    <td className="border border-slate-200 p-1.5 text-center font-mono text-slate-600" dir="ltr">{m.normRange || "—"}</td>
                                    <td className="border border-slate-200 p-1.5 text-slate-700">{m.interpretation || "—"}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        ) : (
                          <p className="text-[11px] text-slate-500">{tr(lang, "لا توجد قياسات رقمية قابلة للتقرير في هذه المسودة.", "No numeric metrics recorded in this draft.")}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
          </section>
        )}

        {/* 6. Problems & Clinical Diagnosis */}
        {sections.diagnosisAndProblems && patient && (
          <section className="border-t border-slate-200 pt-3 space-y-2">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, "المشكلات والتشخيص السريري", "Problem List & Clinical Diagnosis")}
              {(!patient.diagnosis.approvedAt || !patient.diagnosis.approvedBy) && <span> · {tr(lang, "مسودة", "Draft")}</span>}
            </h2>
            {patient.problems.length > 0 && (
              <ol className="list-inside list-decimal text-xs space-y-0.5 text-slate-800">
                {patient.problems.map((p) => (
                  <li key={p.id}>
                    <span className="font-semibold">{p.title}</span> ({p.category} · {p.priority})
                  </li>
                ))}
              </ol>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="rounded border border-slate-200 p-2.5">
                <p className="font-bold text-slate-700">{tr(lang, "الموجودات الموضوعية", "Objective Findings")}</p>
                <p className="mt-0.5 whitespace-pre-wrap text-slate-800">{patient.diagnosis.objectiveFindingsSummary || "—"}</p>
              </div>
              <div className="rounded border border-slate-200 p-2.5">
                <p className="font-bold text-slate-700">{tr(lang, "التفسير السريري", "Clinical Interpretation")}</p>
                <p className="mt-0.5 whitespace-pre-wrap text-slate-800">{patient.diagnosis.clinicalInterpretation || "—"}</p>
              </div>
            </div>
          </section>
        )}

        {/* 7. Treatment Plan & Mechanotherapy */}
        {sections.treatmentPlanAndMechanics && patient && (
          <section className="border-t border-slate-200 pt-3 space-y-2 text-xs">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, "خطة العلاج والميكانيكا", "Treatment Plan & Mechanotherapy")}
              {(!patient.treatmentPlan.approvedAt || !patient.treatmentPlan.approvedBy) && <span> · {tr(lang, "مسودة", "Draft")}</span>}
            </h2>
            <p>
              <strong>{tr(lang, "المدة التقديرية:", "Est. Duration:")}</strong>{" "}
              {patient.treatmentPlan.estimatedDurationMonths ?? "—"} {tr(lang, "شهرًا", "months")} ·{" "}
              <strong>{tr(lang, "نظام الحاصرات:", "Bracket Slot:")}</strong>{" "}
              {patient.treatmentPlan.mechanotherapy.bracketSlot || "—"} ·{" "}
              <strong>{tr(lang, "خطة الإرساء:", "Anchorage:")}</strong>{" "}
              {patient.treatmentPlan.mechanotherapy.anchoragePlan || "—"}
            </p>
            {patient.treatmentPlan.goals.length > 0 && (
              <div>
                <h3 className="font-bold">{tr(lang, "الأهداف والإجراءات", "Objectives and procedures")}</h3>
                <ol className="list-inside list-decimal">
                  {patient.treatmentPlan.goals.map(goal => (
                    <li key={goal.id}>{[goal.title, goal.plannedProcedure, goal.executionStage].filter(Boolean).join(" · ")}</li>
                  ))}
                </ol>
              </div>
            )}
            {patient.treatmentPlan.phases.length > 0 && (
              <ul className="list-inside list-disc space-y-0.5 text-slate-800">
                {patient.treatmentPlan.phases.map((st, idx) => (
                  <li key={st.id || idx}>
                    <strong>{st.name}</strong> ({st.durationMonths ?? "—"} {tr(lang, "شهر", "mo")}): {st.objectives}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* 8. Treatment Sessions Table */}
        {sections.sessionsSummary && patient && patient.sessions.length > 0 && (
          <section className="border-t border-slate-200 pt-3 space-y-2">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, `سجل جلسات الشدّ (${patient.sessions.length})`, `Treatment Sessions History (${patient.sessions.length})`)}
            </h2>
            <table className="w-full text-xs border-collapse border border-slate-200">
              <thead>
                <tr className="bg-slate-100">
                  <th className="border border-slate-200 p-1.5 text-center">#</th>
                  <th className="border border-slate-200 p-1.5 text-center">{tr(lang, "التاريخ", "Date")}</th>
                  <th className="border border-slate-200 p-1.5 text-start">{tr(lang, "المرحلة", "Phase")}</th>
                  <th className="border border-slate-200 p-1.5 text-start">{tr(lang, "الإجراء", "Procedure")}</th>
                  <th className="border border-slate-200 p-1.5 text-center">{tr(lang, "الأسلاك U/L", "Wires U/L")}</th>
                  <th className="border border-slate-200 p-1.5 text-start">{tr(lang, "المطاطات / ملاحظات", "Elastics / Notes")}</th>
                </tr>
              </thead>
              <tbody>
                {patient.sessions.map((s) => (
                  <tr key={s.id}>
                    <td className="border border-slate-200 p-1.5 text-center font-mono">{s.visitNumber}</td>
                    <td className="border border-slate-200 p-1.5 text-center font-mono">{s.date}</td>
                    <td className="border border-slate-200 p-1.5">{s.orthoPhase ? (lang === "ar" ? PHASE_LABEL[s.orthoPhase] : s.orthoPhase) : "—"}</td>
                    <td className="border border-slate-200 p-1.5">{s.proceduresDone || "—"}</td>
                    <td className="border border-slate-200 p-1.5 text-center font-mono" dir="ltr">
                      {s.archwireUpper || "—"} / {s.archwireLower || "—"}
                    </td>
                    <td className="border border-slate-200 p-1.5">{[s.elasticsInstructed, s.progressNotes].filter(Boolean).join(" · ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* 9. Retention Protocol */}
        {sections.retentionProtocol && patient && (
          <section className="border-t border-slate-200 pt-3 space-y-1 text-xs">
            <h2 className="text-base font-bold text-slate-950">
              {tr(lang, "بروتوكول التثبيت والمتابعة", "Retention & Follow-Up Protocol")}
            </h2>
            <p>
              <strong>{tr(lang, "تاريخ الفك:", "Debond:")}</strong> {patient.retention.debondDate || "—"} ·{" "}
              <strong>{tr(lang, "المثبّت العلوي:", "Upper Retainer:")}</strong> {patient.retention.upperRetainerType || "—"} ·{" "}
              <strong>{tr(lang, "المثبّت السفلي:", "Lower Retainer:")}</strong> {patient.retention.lowerRetainerType || "—"}
            </p>
            <p>
              <strong>{tr(lang, "نظام الارتداء:", "Wear Protocol:")}</strong> {patient.retention.wearProtocol || "—"}
            </p>
          </section>
        )}

        {/* 10. Verified Clinical Photos Grid */}
        {sections.diagnosticMedia && remainingPhotos.length > 0 && (
          <section className="border-t border-slate-200 pt-4">
            <h2 className="text-base font-bold text-slate-950 mb-3">
              {tr(lang, "الصور والأشعة السريرية الموثّقة", "Verified Clinical Photos & Radiographs")}
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {remainingPhotos.map((photo) => (
                <figure key={photo.id} className="rounded-lg border border-slate-200 p-2 space-y-1.5">
                  <img src={photo.url} alt={photo.title} className="max-h-72 w-full rounded object-contain bg-slate-950" />
                  <figcaption className="text-xs font-semibold text-slate-700">
                    {photo.title}
                    {photo.stage ? ` · ${photo.stage}` : ""}
                  </figcaption>
                </figure>
              ))}
            </div>
          </section>
        )}

        {/* Clinician Signature Footer */}
        <footer className="border-t border-slate-300 pt-4 mt-6 flex flex-wrap items-center justify-between text-xs text-slate-600">
          <span>{deck.clinicName}</span>
          <span>
            {tr(lang, "توقيع الطبيب المعالج:", "Clinician Signature:")} {patient?.assignedDoctor || "__________________"}
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
