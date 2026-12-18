"use client";

import type { Language } from "../types/ortho";

export const caseReportSections = [
  { id: "cover", ar: "بيانات الحالة", en: "Case details" },
  { id: "case_history", ar: "التاريخ الطبي", en: "Case history" },
  { id: "initial_montage", ar: "مجمع الصور الأولية المختارة (T0)", en: "Selected initial photos (T0)" },
  { id: "photo_results", ar: "البروفايل والابتسامة", en: "Profile and smile" },
  { id: "proportions", ar: "الأخماس والأثلاث الأمامية", en: "Facial fifths and thirds" },
  { id: "clinical_exam", ar: "الفحص السريري", en: "Clinical exam" },
  { id: "opg", ar: "البانوراما ومخطط الأسنان FDI", en: "Panorama and FDI chart" },
  { id: "ceph_trace", ar: "الأشعة ورسم السيفالو", en: "Lateral radiograph and tracing" },
  { id: "ceph_results", ar: "جداول السيفالو", en: "Cephalometric tables" },
  { id: "model_results", ar: "قياسات النماذج", en: "Model measurements" },
  { id: "problem_diagnosis", ar: "المشكلات والتشخيص", en: "Problems and diagnosis" },
  { id: "objectives", ar: "الأهداف والإجراءات", en: "Objectives and procedures" },
  { id: "treatment_plan", ar: "خطة العلاج ومصفوفة الخيارات", en: "Treatment plan and options" },
  { id: "mechanics", ar: "الميكانيكا والمراحل", en: "Mechanics and phases" },
  { id: "sessions_timeline", ar: "سجل الجلسات", en: "Session history" },
  { id: "retention_plan", ar: "التثبيت", en: "Retention" },
] as const;

interface ReportRequest {
  patientId: number;
  orthoCaseId: number;
  lang: Language;
  selectedMediaIds: string[];
  selectedSlideIds: string[];
  anonymize?: boolean;
  educationalOnly?: true;
  reviewDrafts?: boolean;
  detailedPptx?: boolean;
  expectedRevision?: number;
}

export async function requestCaseReport(options: ReportRequest, format: "pptx" | "pdf", signal: AbortSignal) {
  const { patientId, anonymize = false, ...body } = options;
  const response = await fetch(`/api/ortho/presentation/${patientId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, format, anonymize }),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message || "تعذّر إعداد عرض الحالة.");
  }
  return response;
}

export function downloadCaseReport(blob: Blob, caseId: number, teaching = false, detailed = false) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = teaching ? "Ortho-Teaching.pptx" : `AQLAN-Ortho-Case-${caseId}${detailed ? "-Full" : ""}.pptx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
