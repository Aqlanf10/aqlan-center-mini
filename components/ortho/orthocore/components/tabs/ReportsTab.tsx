"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Download, FileJson, FileText, Presentation, Printer, RotateCcw, Save } from "lucide-react";
import type { PresentationDeck } from "@/lib/ortho-case-presentation";
import { STAGE_LABELS, tr } from "../../i18n/translations";
import { PHASE_LABEL } from "@/lib/ortho";
import { caseReportSections, downloadCaseReport, requestCaseReport } from "../../services/pptxExport";
import type { Language, MediaRecord, PatientCase, RecordStage } from "../../types/ortho";
import { PrintView, type ReportPhoto } from "../PrintView";

type ReportType = "initial" | "diagnosis_plan" | "progress" | "referral" | "completion_retention";

const REPORT_TEMPLATES: Array<{ id: ReportType; ar: string; en: string }> = [
  { id: "initial", ar: "تقرير الزيارة الأولى", en: "Initial Consultation" },
  { id: "diagnosis_plan", ar: "التشخيص وخطة العلاج", en: "Diagnosis & Treatment Plan" },
  { id: "progress", ar: "تقرير تقدم العلاج", en: "Treatment Progress" },
  { id: "referral", ar: "خطاب إحالة تخصصية", en: "Specialist Referral" },
  { id: "completion_retention", ar: "إنهاء العلاج والتثبيت", en: "Completion & Retention" },
];

const STAGE_ORDER: RecordStage[] = ["T0", "T1", "T2", "T3"];
const STAGE_GROUP_LABEL: Record<RecordStage, { ar: string; en: string }> = {
  T0: { ar: "T0 · قبل العلاج", en: "T0 · Initial" },
  T1: { ar: "T1 · أثناء العلاج", en: "T1 · Progress" },
  T2: { ar: "T2 · بعد إزالة الجهاز", en: "T2 · Debond" },
  T3: { ar: "T3 · التثبيت", en: "T3 · Retention" },
};

function buildReportText(patient: PatientCase, type: ReportType, lang: Language, anonymize: boolean): string {
  const clinic = tr(lang, "عيادة د. عقلان لتقويم الأسنان", "Dr. Aqlan Orthodontic Clinic");
  const pName = anonymize ? `[${patient.caseNumber || patient.id}]` : `${patient.fullName} (${patient.caseNumber || patient.id})`;
  const stageMeta = STAGE_LABELS[patient.stage];
  const stage = stageMeta ? (lang === "ar" ? stageMeta.ar : stageMeta.en) : patient.stage;

  if (type === "initial") {
    return (
      `${clinic}\n${tr(lang, "تقرير الزيارة الأولى والاستبيان", "Initial Consultation Report")}\n` +
      `${tr(lang, "المريض:", "Patient:")} ${pName} · ${tr(lang, "الطبيب:", "Clinician:")} ${patient.assignedDoctor}\n\n` +
      `${tr(lang, "الشكوى الرئيسية:", "Chief Complaint:")}\n${patient.chiefComplaintPatientWords || "—"}\n\n` +
      `${tr(lang, "توقعات المريض:", "Expectations:")}\n${patient.patientExpectations || "—"}\n\n` +
      `${tr(lang, "التاريخ الطبي:", "Medical History:")} ${patient.questionnaire.medicalHistory.value || patient.questionnaire.medicalHistory.status}\n` +
      `${tr(lang, "الحساسية:", "Allergies:")} ${patient.questionnaire.allergies.value || patient.questionnaire.allergies.status}\n` +
      `${tr(lang, "ملاحظات الفحص الأولي:", "Initial Exam Summary:")} ${patient.clinicalExam.extraoral.profile.value || "—"} · Overjet: ${patient.clinicalExam.intraoral.overjetMm.value || "—"}`
    );
  }
  if (type === "diagnosis_plan") {
    const goals = patient.treatmentPlan.goals.map((g, i) => `${i + 1}. ${[g.title, g.plannedProcedure, g.executionStage].filter(Boolean).join(" · ")}`);
    const approved = patient.diagnosis.approvedAt && patient.diagnosis.approvedBy &&
      patient.treatmentPlan.approvedAt && patient.treatmentPlan.approvedBy;
    const problemLines =
      patient.problems.length > 0
        ? patient.problems.map((p, i) => `${i + 1}. ${p.title} (${p.priority})`).join("\n")
        : tr(lang, "لا توجد مشكلات مسجلة بعد.", "No problems recorded yet.");
    return (
      `${clinic}\n${tr(lang, "تقرير التشخيص وخطة العلاج", "Diagnosis & Treatment Plan Report")}\n` +
      `${approved ? tr(lang, "التشخيص والخطة معتمدان", "Diagnosis and plan approved") : tr(lang, "مسودة للمراجعة", "Draft for review")}\n` +
      `${tr(lang, "المريض:", "Patient:")} ${pName} · ${tr(lang, "المرحلة:", "Stage:")} ${stage}\n\n` +
      `${tr(lang, "الموجودات الموضوعية:", "Objective Findings:")}\n${patient.diagnosis.objectiveFindingsSummary || "—"}\n\n` +
      `${tr(lang, "التشخيص السريري:", "Clinical Interpretation:")}\n${patient.diagnosis.clinicalInterpretation || "—"}\n\n` +
      `${tr(lang, "قائمة المشكلات:", "Problem List:")}\n${problemLines}\n\n` +
      (goals.length ? `${tr(lang, "الأهداف والإجراءات", "Objectives and procedures")}\n${goals.join("\n")}\n\n` : "") +
      `${tr(lang, "المدة التقديرية للعلاج:", "Estimated Duration:")} ${patient.treatmentPlan.estimatedDurationMonths ?? "—"} ${tr(lang, "شهرًا", "months")}\n` +
      `${tr(lang, "الميكانيكا العلاجية:", "Mechanotherapy:")} ${patient.treatmentPlan.mechanotherapy.bracketSlot || "—"}`
    );
  }
  if (type === "progress") {
    const sessionLines =
      patient.sessions.length > 0
        ? patient.sessions
            .map((s) => {
              const phase = s.orthoPhase && (lang === "ar" ? PHASE_LABEL[s.orthoPhase] : s.orthoPhase);
              return [`#${s.visitNumber} (${s.date})`, phase, s.proceduresDone, `U:${s.archwireUpper || "—"} L:${s.archwireLower || "—"}`].filter(Boolean).join(" · ");
            })
            .join("\n")
        : tr(lang, "لا توجد جلسات شدّ مسجلة بعد.", "No tightening sessions recorded yet.");
    return (
      `${clinic}\n${tr(lang, "تقرير تقدم العلاج وجلسات الشدّ", "Treatment Progress Report")}\n` +
      `${tr(lang, "المريض:", "Patient:")} ${pName} · ${tr(lang, "عدد الجلسات:", "Total Visits:")} ${patient.sessions.length}\n\n` +
      sessionLines
    );
  }
  if (type === "referral") {
    return (
      `${clinic}\n${tr(lang, "خطاب إحالة تخصصية", "Specialist Referral Letter")}\n` +
      `${tr(lang, "المريض:", "Patient:")} ${pName}\n` +
      `${tr(lang, "سبب الإحالة / التخصص المطلوب:", "Referral Reason / Requested Consult:")}\n` +
      `${patient.treatmentPlan.referrals.join(" · ") || tr(lang, "تقييم تخصصي مشترك", "Interdisciplinary consultation")}\n\n` +
      `${tr(lang, "ملخص الحالة السريرية:", "Clinical Summary:")}\n${patient.diagnosis.objectiveFindingsSummary || patient.diagnosis.clinicalInterpretation || "—"}`
    );
  }
  return (
    `${clinic}\n${tr(lang, "تقرير إنهاء العلاج والتثبيت", "Completion & Retention Report")}\n` +
    `${tr(lang, "المريض:", "Patient:")} ${pName}\n` +
    `${tr(lang, "تاريخ إزالة الأجهزة:", "Debond Date:")} ${patient.retention.debondDate || "—"}\n` +
    `${tr(lang, "النتائج النهائية:", "Final Outcomes:")}\n${patient.retention.finalOutcomeVsGoals || "—"}\n` +
    `${tr(lang, "المثبت العلوي:", "Upper Retainer:")} ${patient.retention.upperRetainerType || "—"}\n` +
    `${tr(lang, "المثبت السفلي:", "Lower Retainer:")} ${patient.retention.lowerRetainerType || "—"}\n` +
    `${tr(lang, "تعليمات الارتداء:", "Wear Protocol:")} ${patient.retention.wearProtocol || "—"}`
  );
}

type SlideOption = { id: string; ar: string; en: string; enabled: boolean };

export function ReportsTab({
  patientId,
  orthoCaseId,
  media,
  lang,
  canPrint,
  canExport,
  patient,
  actorName,
  canEdit = false,
  saveConfirmed,
  revision,
  onChange,
}: {
  patientId: number;
  orthoCaseId: number | null;
  media: MediaRecord[];
  lang: Language;
  canPrint: boolean;
  canExport: boolean;
  patient?: PatientCase;
  actorName?: string;
  canEdit?: boolean;
  saveConfirmed?: boolean;
  revision?: number;
  onChange?: (next: PatientCase, timelineMsg?: { ar: string; en: string }) => void;
}) {
  const [reportType, setReportType] = useState<ReportType>("diagnosis_plan");
  const [anonymize, setAnonymize] = useState(false);
  const [includeNarrativeInPrint, setIncludeNarrativeInPrint] = useState(true);
  const [reportText, setReportText] = useState(() =>
    patient ? buildReportText(patient, "diagnosis_plan", lang, false) : "",
  );
  const [reportEdited, setReportEdited] = useState(false);
  const [reportSavedMsg, setReportSavedMsg] = useState("");

  const [explicitSelection, setSelection] = useState<string[] | null>(null);
  const [reviewDrafts, setReviewDrafts] = useState(false);
  const [detailedPptx, setDetailedPptx] = useState(false);
  const [slideConfig, setSlideConfig] = useState<SlideOption[]>(() =>
    caseReportSections.map((section) => ({ ...section, enabled: true })),
  );
  const [reportLanguage, setReportLanguage] = useState<Language>(lang);
  const [preview, setPreview] = useState<{
    deck: PresentationDeck;
    photos: ReportPhoto[];
    narrativeOnly: boolean;
    slidesOnly: boolean;
    narrativeTitle?: string;
    narrativeBody?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const photos = useMemo(
    () =>
      media.flatMap((item): Array<ReportPhoto & { stage: RecordStage }> => {
        const match = /^\/api\/documents\/([1-9]\d*)$/.exec(item.originalUrl);
        return match && !item.isHiddenDocument && item.orthoCaseId === orthoCaseId && (item.mediaKind === "photo" || item.mediaKind === "radiograph")
          ? [{ id: `doc-${match[1]}`, title: item.title, url: item.originalUrl, stage: item.stage }]
          : [];
      }),
    [media, orthoCaseId],
  );

  // Never choose edited sources, standalone copies or hidden material implicitly.
  const selection = explicitSelection ?? media.filter(item => !item.appearanceRevision && !item.derivedUrl &&
    !item.parentMediaId && !item.isDerivedCopy && !item.isHiddenDocument &&
    item.orthoCaseId === orthoCaseId).map(item => item.id);
  const selected = photos.filter((photo) => selection.includes(photo.id));
  const enabledSlideIds = slideConfig.filter((s) => s.enabled).map((s) => s.id);

  function regenerateTemplate(nextType: ReportType, nextAnonymize: boolean) {
    if (!patient) return;
    setReportEdited(false);
    setReportText(buildReportText(patient, nextType, reportLanguage, nextAnonymize));
    setReportSavedMsg("");
  }

  function moveSlide(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= slideConfig.length) return;
    setSlideConfig((prev) => {
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
  }

  function saveCustomReportSnapshot() {
    if (!patient || !onChange || !canEdit || !reportText.trim()) return;
    const templateMeta = REPORT_TEMPLATES.find((t) => t.id === reportType);
    const title = templateMeta ? (lang === "ar" ? templateMeta.ar : templateMeta.en) : reportType;
    const entry = {
      id: `rep-${Date.now()}`,
      reportType,
      title,
      body: reportText.trim(),
      createdAt: new Date().toISOString(),
      createdBy: actorName || patient.assignedDoctor || "الطبيب",
    };
    onChange(
      {
        ...patient,
        customReports: [entry, ...(patient.customReports ?? [])],
      },
      { ar: `حفظ تقرير سريري: ${title}`, en: `Saved clinical report: ${title}` },
    );
    setReportSavedMsg(tr(lang, "تم حفظ نسخة التقرير في سجل التقارير السريرية للحالة.", "Saved report snapshot to case report history."));
  }

  function exportCaseJson() {
    if (!patient || orthoCaseId === null) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      orthoCaseId,
      patient: anonymize
        ? { caseNumber: patient.caseNumber, stage: patient.stage, assignedDoctor: patient.assignedDoctor }
        : { id: patient.id, fullName: patient.fullName, caseNumber: patient.caseNumber, stage: patient.stage, assignedDoctor: patient.assignedDoctor },
      chiefComplaint: patient.chiefComplaintPatientWords,
      diagnosis: patient.diagnosis,
      problems: patient.problems,
      treatmentPlan: patient.treatmentPlan,
      sessionsCount: patient.sessions.length,
      retention: patient.retention,
      customReports: patient.customReports ?? [],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `AQLAN-Ortho-Case-${orthoCaseId}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function generate(format: "pptx" | "pdf", narrativeOnly = false, slidesOnly = false, teaching = false) {
    if (orthoCaseId === null || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await requestCaseReport(
        {
          patientId,
          orthoCaseId,
          lang: reportLanguage,
          expectedRevision: revision,
          reviewDrafts: !narrativeOnly && reviewDrafts,
          selectedMediaIds: narrativeOnly ? [] : selected.map((photo) => photo.id),
          selectedSlideIds: narrativeOnly ? ["cover"] : [...enabledSlideIds, ...(selected.length ? ["selected_photos"] : [])],
          anonymize: teaching || anonymize,
          ...(teaching ? { educationalOnly: true as const } : {}),
          ...(format === "pptx" && !teaching ? { detailedPptx } : {}),
        },
        format,
        controller.signal,
      );
      if (format === "pptx") {
        const blob = await response.blob();
        if (!controller.signal.aborted) downloadCaseReport(blob, orthoCaseId, teaching, detailedPptx);
      } else {
        const data = (await response.json()) as {
          deck: PresentationDeck;
          selectedPhotoDocumentIds?: number[];
          selectedPhotos?: { documentId: number; displayDocumentId: number }[];
        };
        if (!data.deck || !Array.isArray(data.deck.slides)) {
          throw new Error(tr(lang, "تعذّر التحقق من العرض.", "The presentation could not be verified."));
        }
        const verified = new Set(data.selectedPhotoDocumentIds ?? []);
        const mappings = new Map(
          (data.selectedPhotos ?? [])
            .filter(
              (row) =>
                verified.has(row.documentId) &&
                Number.isSafeInteger(row.displayDocumentId) &&
                row.displayDocumentId > 0,
            )
            .map((row) => [`doc-${row.documentId}`, row.displayDocumentId]),
        );
        const printable = selected.flatMap((photo) => {
          const displayDocumentId = mappings.get(photo.id);
          return displayDocumentId ? [{ ...photo, url: `/api/documents/${displayDocumentId}` }] : [];
        });
        if (slidesOnly && printable.some(p => !data.deck.slides.some(slide =>
          slide.photoIds?.some(id => p.id === `doc-${id}`)))) {
          throw new Error(tr(lang, "تعذّر تضمين كل الصور. اختر صور PNG أو JPEG للشرائح أو اطبع الملف الشامل.",
            "Some images could not be included. Select PNG or JPEG for slides or print the full dossier."));
        }
        const templateMeta = REPORT_TEMPLATES.find((t) => t.id === reportType);
        if (!controller.signal.aborted) {
          setPreview({
            deck: data.deck,
            narrativeOnly,
            slidesOnly,
            photos: narrativeOnly ? [] : printable,
            narrativeTitle:
              (narrativeOnly || (!slidesOnly && includeNarrativeInPrint)) && reportText.trim()
                ? templateMeta
                  ? reportLanguage === "ar"
                    ? templateMeta.ar
                    : templateMeta.en
                  : undefined
                : undefined,
            narrativeBody: (narrativeOnly || (!slidesOnly && includeNarrativeInPrint)) && reportText.trim() ? reportText.trim() : undefined,
          });
        }
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(
          cause instanceof Error
            ? cause.message
            : tr(lang, "تعذّر إعداد عرض الحالة.", "Could not prepare the case presentation."),
        );
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }

  if (orthoCaseId === null) {
    return (
      <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
        {tr(lang, "اختر حالة تقويم لإعداد التقارير وعرض الحالة.", "Select an orthodontic case to prepare reports and presentations.")}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {/* Section 1: Classic Clinical Report Templates & Editor */}
      {patient && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="قوالب التقارير السريرية">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-bold text-slate-900 inline-flex items-center gap-2">
                <FileText className="size-4 text-teal-700" />
                <span>{tr(lang, "مولّد التقارير السريرية القابلة للتحرير (5 قوالب)", "Editable Clinical Report Generator (5 Templates)")}</span>
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                {tr(
                  lang,
                  "اختر نوع التقرير، عدّل النص بحرية، احفظ نسخة موثّقة بسجل الحالة، أو ضمّنه مباشرة في الطباعة / PDF.",
                  "Choose a clinical template, edit freely, save a snapshot to case history, or include directly in Print / PDF.",
                )}
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={anonymize}
                onChange={(e) => {
                  setAnonymize(e.target.checked);
                  regenerateTemplate(reportType, e.target.checked);
                }}
              />
              <span>{tr(lang, "إخفاء اسم المريض (تعريف بالرمز فقط)", "Anonymize patient name (ID only)")}</span>
            </label>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {REPORT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                aria-pressed={reportType === tpl.id}
                onClick={() => {
                  setReportType(tpl.id);
                  regenerateTemplate(tpl.id, anonymize);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  reportType === tpl.id
                    ? "bg-navy-900 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {lang === "ar" ? tpl.ar : tpl.en}
              </button>
            ))}
          </div>

          <textarea
            rows={8}
            value={reportText}
            onChange={(e) => {
              setReportEdited(true);
              setReportText(e.target.value);
              setReportSavedMsg("");
            }}
            aria-label={tr(lang, "نص التقرير السريري", "Clinical report text")}
            className="w-full rounded-xl border border-slate-300 bg-slate-50/40 p-3 text-sm leading-relaxed text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => regenerateTemplate(reportType, anonymize)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="size-3.5" />
                <span>{tr(lang, "إعادة توليد من بيانات الحالة", "Regenerate from Case Data")}</span>
              </button>
              {canPrint && (
                <button
                  type="button"
                  disabled={busy || anonymize || !reportText.trim()}
                  onClick={() => void generate("pdf", true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
                >
                  <Printer className="size-3.5" />
                  {tr(lang, "معاينة التقرير فقط", "Preview report only")}
                </button>
              )}
              {canEdit && onChange && (
                <button
                  type="button"
                  disabled={!reportText.trim()}
                  onClick={saveCustomReportSnapshot}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-40"
                >
                  <Save className="size-3.5" />
                  <span>{tr(lang, "حفظ نسخة التقرير بالسجل", "Save Report Snapshot")}</span>
                </button>
              )}
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={includeNarrativeInPrint}
                onChange={(e) => setIncludeNarrativeInPrint(e.target.checked)}
              />
              <span>{tr(lang, "تضمين هذا التقرير في معاينة الطباعة", "Include this narrative in Print preview")}</span>
            </label>
          </div>

          {saveConfirmed && reportSavedMsg && (
            <p role="status" className="text-xs font-semibold text-emerald-800">
              {reportSavedMsg}
            </p>
          )}

          {Array.isArray(patient.customReports) && patient.customReports.length > 0 && (
            <div className="border-t border-slate-200 pt-3 space-y-2">
              <h4 className="text-xs font-bold text-slate-800">
                {tr(lang, `سجل التقارير المحفوظة (${patient.customReports.length})`, `Saved Reports History (${patient.customReports.length})`)}
              </h4>
              <div className="flex flex-wrap gap-2">
                {patient.customReports.map((rep) => (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => {
                      setReportEdited(true);
                      setReportType(rep.reportType);
                      setReportText(rep.body);
                      setReportSavedMsg("");
                    }}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 hover:bg-slate-100"
                  >
                    {rep.title} · <span className="font-mono text-[11px] text-slate-500">{rep.createdAt.slice(0, 10)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Section 2: Audited Case Presentation Builder, Reordering, Stage-Grouped Photos, Print & PPTX */}
      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-slate-900 inline-flex items-center gap-2">
            <Presentation className="size-4 text-teal-700" />
            <span>
              {tr(lang, "عرض حالة التقويم والطباعة والتصدير", "Orthodontic Case Presentation & Export")} #{orthoCaseId}
            </span>
          </h3>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            {tr(lang, "لغة العرض", "Presentation language")}
            <select
              value={reportLanguage}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.value as Language;
                setReportLanguage(next);
                if (patient && !reportEdited) setReportText(buildReportText(patient, reportType, next, anonymize));
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
            >
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>

        {anonymize && (
          <p className="text-xs text-amber-900">{tr(lang, "إخفاء الاسم يخص نص القالب فقط. ألغِ الخيار للطباعة أو تصدير العرض.", "Name masking applies to template text only. Turn it off to print or export slides.")}</p>
        )}
        <fieldset disabled={busy} className="space-y-4">
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1.5 text-xs font-bold text-slate-800">
              {tr(lang, "شرائح العرض وترتيبها", "Presentation Slides & Ordering")}
            </legend>
            <p className="text-xs text-slate-600">
              {tr(lang, "حدّد الصور قبل التصدير. ترتبط الرسومات بالأصل المختار ومرحلته فقط. تُستبعد مسودات القياسات والخطة والتشخيص من الشرائح افتراضيًا.", "Check selected images. Tracings require the original and matching stage. Slides exclude draft measurements, plans and diagnoses by default.")}
            </p>
            {canExport && <div className="rounded-lg border border-slate-200 p-3">
              <label className="flex gap-2 text-sm font-semibold text-slate-900">
                <input type="checkbox" checked={detailedPptx} onChange={event=>setDetailedPptx(event.target.checked)} />
                {tr(lang,"عرض PowerPoint تفصيلي مع الملاحق","Detailed PowerPoint with appendices")}
              </label>
              <p className="mt-1 text-xs text-slate-600">
                {tr(lang,"العرض الموجز يجمع الصور ويعرض أهم القياسات ومسار العلاج. اختر التفصيلي لجميع الجداول والتفاصيل المخوّلة ضمن الأقسام المختارة. يبقى القسم المنفرد كاملًا.","The brief groups photos and summarizes measurements and treatment. Select detailed for all authorized tables in the chosen sections. A single selected section stays complete.")}
              </p>
            </div>}
            <label className="flex gap-2 text-sm font-semibold text-amber-900">
              <input type="checkbox" checked={reviewDrafts} onChange={e => setReviewDrafts(e.target.checked)} />
              {tr(lang, "نسخة مراجعة تشمل المسودات المحفوظة", "Review copy including saved drafts")}
            </label>
            <div className="flex gap-3 text-xs font-semibold text-teal-800">
              <button type="button" aria-label={slideConfig.every(row => row.enabled) ? undefined : tr(lang, "تحديد كل الشرائح", "Select all slides")} onClick={() => setSlideConfig(prev => {
                const enable = prev.some(row => !row.enabled);
                return prev.map(row => ({ ...row, enabled: enable }));
              })}>
                {slideConfig.every(row => row.enabled) ? tr(lang, "إلغاء الكل", "Deselect all") : tr(lang, "تحديد الكل", "Select all")}
              </button>
              <button type="button" onClick={() => setSlideConfig(caseReportSections.map(section => ({ ...section, enabled: true })))}>
                {tr(lang, "الترتيب القياسي", "Restore defaults")}
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {slideConfig.map((section, idx) => (
                <div
                  key={section.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs"
                >
                  <label className="flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label={section[lang]}
                      checked={section.enabled}
                      onChange={(e) =>
                        setSlideConfig((prev) =>
                          prev.map((row) => (row.id === section.id ? { ...row, enabled: e.target.checked } : row)),
                        )
                      }
                    />
                    <span>
                      {idx + 1}. {section[lang]}
                    </span>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveSlide(idx, -1)}
                      aria-label={tr(lang, `رفع شريحة ${section.ar}`, `Move ${section.en} up`)}
                      className="rounded border border-slate-300 bg-white p-1 text-slate-700 hover:bg-slate-100 disabled:opacity-30"
                    >
                      <ArrowUp className="size-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === slideConfig.length - 1}
                      onClick={() => moveSlide(idx, 1)}
                      aria-label={tr(lang, `خفض شريحة ${section.ar}`, `Move ${section.en} down`)}
                      className="rounded border border-slate-300 bg-white p-1 text-slate-700 hover:bg-slate-100 disabled:opacity-30"
                    >
                      <ArrowDown className="size-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </fieldset>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-800">
                {tr(lang, `صور وأشعة الحالة المضمّنة في العرض (${selected.length}/${photos.length})`, `Included Case Photos & Radiographs (${selected.length}/${photos.length})`)}
              </h4>
              <button
                type="button"
                disabled={!photos.length}
                className="text-xs font-semibold text-teal-700 underline disabled:opacity-40"
                onClick={() => setSelection(selected.length === photos.length ? [] : photos.map((photo) => photo.id))}
              >
                {selected.length ? tr(lang, "تحديد/إلغاء الكل", "Toggle all") : tr(lang, "تحديد الكل", "Select all")}
              </button>
            </div>

            {photos.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-3 text-xs text-slate-500">
                {tr(lang, "لا توجد صور أو أشعة مرتبطة بهذه الحالة بعد.", "No photos or radiographs linked to this case yet.")}
              </p>
            ) : (
              <div className="space-y-3">
                {STAGE_ORDER.map((stg) => {
                  const stagePhotos = photos.filter((p) => p.stage === stg);
                  if (stagePhotos.length === 0) return null;
                  return (
                    <div key={stg} className="space-y-1.5">
                      <p className="text-[11px] font-bold text-slate-600">{STAGE_GROUP_LABEL[stg][lang]}</p>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {stagePhotos.map((photo) => (
                          <button
                            key={photo.id}
                            type="button"
                            aria-pressed={selection.includes(photo.id)}
                            onClick={() =>
                              setSelection(
                                selection.includes(photo.id)
                                  ? selection.filter((id) => id !== photo.id)
                                  : [...selection, photo.id],
                              )
                            }
                            className="rounded-xl border border-slate-200 p-2 text-xs text-start transition-colors aria-pressed:border-teal-700 aria-pressed:bg-teal-50"
                          >
                            <img src={photo.url} alt={photo.title} className="h-20 w-full rounded object-cover bg-slate-900" />
                            <span className="mt-1 block truncate font-medium text-slate-800">{photo.title}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200">
            {canPrint && (
              <button
                type="button"
                disabled={anonymize || (!enabledSlideIds.length && !selected.length)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-40"
                onClick={() => void generate("pdf")}
              >
                <Printer className="size-3.5" />
                <span>{tr(lang, "معاينة الطباعة / PDF", "Print preview / PDF")}</span>
              </button>
            )}
            {canPrint && (
              <button type="button" disabled={anonymize || (!enabledSlideIds.length && !selected.length)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-40"
                onClick={() => void generate("pdf", false, true)}>
                {tr(lang, "معاينة الشرائح / PDF", "Preview slides / PDF")}
              </button>
            )}
            {canExport && (
              <button
                type="button"
                disabled={anonymize || (!enabledSlideIds.length && !selected.length)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                onClick={() => void generate("pptx")}
              >
                <Download className="size-3.5" />
                <span>{tr(lang, "تصدير عرض حالة (.pptx)", "Export PowerPoint (.pptx)")}</span>
              </button>
            )}
            {canExport && (
              <div className="max-w-sm space-y-1">
                <button type="button" disabled={!enabledSlideIds.length}
                  onClick={() => void generate("pptx", false, false, true)}
                  className="rounded-lg border border-teal-700 px-3 py-2 text-xs font-semibold text-teal-900 disabled:opacity-40">
                  {tr(lang, "عرض تعليمي بلا هوية (.pptx)", "De-identified teaching slides (.pptx)")}
                </button>
                <p className="text-xs text-slate-600">{tr(lang,
                  "القياسات الرقمية المدعومة فقط من الأقسام المختارة، دون أسماء أو صور أو نصوص حرة. يسري خيار المسودات.",
                  "Supported numeric measurements from selected sections only. No names, images or free text. Draft selection applies.")}</p>
              </div>
            )}
            {canExport && patient && (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                onClick={exportCaseJson}
              >
                <FileJson className="size-3.5" />
                <span>{tr(lang, "تصدير ملف الحالة (.json)", "Export Case JSON")}</span>
              </button>
            )}
          </div>
        </fieldset>

        {busy && <p role="status" className="text-xs text-slate-600">{tr(lang, "جارٍ إعداد العرض…", "Preparing presentation…")}</p>}
        {error && <p role="alert" className="text-xs font-semibold text-red-800">{error}</p>}
        {preview && canPrint && (
          <PrintView
            deck={preview.deck}
            photos={preview.photos}
            lang={reportLanguage}
            narrativeOnly={preview.narrativeOnly}
            slidesOnly={preview.slidesOnly}
            patient={preview.narrativeOnly || preview.slidesOnly ? undefined : patient}
            anonymize={anonymize}
            customNarrativeTitle={preview.narrativeTitle}
            customNarrativeBody={preview.narrativeBody}
            onClose={() => setPreview(null)}
          />
        )}
      </section>
    </div>
  );
}
