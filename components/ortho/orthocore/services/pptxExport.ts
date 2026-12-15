"use client";

import type { Language } from "../types/ortho";

export const caseReportSections = [
  { id: "cover", ar: "بيانات الحالة", en: "Case details" },
  { id: "case_history", ar: "التاريخ الطبي", en: "Case history" },
  { id: "clinical_exam", ar: "الفحص السريري", en: "Clinical exam" },
  { id: "problem_diagnosis", ar: "المشكلات والتشخيص", en: "Problems and diagnosis" },
  { id: "treatment_plan", ar: "خطة العلاج", en: "Treatment plan" },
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

export function downloadCaseReport(blob: Blob, caseId: number) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `AQLAN-Ortho-Case-${caseId}.pptx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
