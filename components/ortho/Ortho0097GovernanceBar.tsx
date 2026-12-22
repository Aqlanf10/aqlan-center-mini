"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import type { PatientCase } from "@/lib/orthocore/types";

export interface Ortho0097GovernanceState {
  educationalPhotoConsent: boolean;
  diagnosisApproved: boolean;
  diagnosisApprovedBy: string | null;
  diagnosisApprovedAt: string | null;
  planApproved: boolean;
  planApprovedBy: string | null;
  planApprovedAt: string | null;
  cephClinicianApproved: boolean;
  cephApprovedBy: string | null;
  cephApprovedByUserId: number | null;
  cephSecondApprovedBy: string | null;
  cephSecondApprovedByUserId: number | null;
}

export interface Ortho0097WorkspaceGetResponse {
  caseId: number;
  patientId: number;
  version: number;
  governance: Ortho0097GovernanceState;
  workspace: PatientCase;
  permissions?: Record<string, boolean>;
  isOwner?: boolean;
  canManagePrivacy?: boolean;
  blindEntryMode?: boolean;
  message?: string;
}

interface Ortho0097WorkspacePutResponse {
  ok?: boolean;
  version?: number;
  currentVersion?: number;
  code?: string;
  message?: string;
  idempotentReplay?: boolean;
  governance?: Ortho0097GovernanceState;
  workspace?: PatientCase;
}

export type LocalOrthoAiAction =
  | "completeness_audit"
  | "data_conflict_check"
  | "report_draft_helper"
  | "templates"
  | "scientific_library"
  | "navigation_helper"
  | "patient_search"
  | "admin_tasks";

interface LocalOrthoAiResponse {
  assistantName?: string;
  mode?: string;
  providerId?: string;
  draftOnly?: boolean;
  autoApproved?: boolean;
  externalAiEnabled?: boolean;
  action?: LocalOrthoAiAction;
  code?: string;
  message?: string;
  report?: {
    scorePct: number;
    missingItemsAr: string[];
    approvedSummaryAr: string[];
  };
  conflictAudit?: {
    caseId: number;
    version: number;
    hasConflicts: boolean;
    conflicts: Array<{
      field: string;
      authoritativeSource: string;
      workspaceValue: string;
      authoritativeValue: string;
    }>;
  };
  reportOutline?: {
    titleAr: string;
    bodyAr: string;
  };
  templates?: Array<{
    id: string;
    titleAr: string;
    bodyAr: string;
  }>;
  references?: Array<{
    id: string;
    titleAr: string;
    authors: string;
    year: number;
    summaryAr: string;
  }>;
  navigationTarget?: {
    labelAr: string;
    href: string;
  };
  searchResults?: Array<{
    caseId: number;
    caseNumber: string;
    fullName: string;
    phase: string;
    status: string;
    href: string;
  }>;
  summary?: {
    todayDate: string;
    todayVisitsTotal: number;
    waitingCount: number;
    inChairCount: number;
    doneCount: number;
    pendingDiagnosisApprovals: number;
    pendingPlanApprovals: number;
    pendingDraftSessions: number;
  };
}

export const LOCAL_AI_PRIVACY_NOTICE_AR =
  "يعمل محليًا داخل الخادم دون إرسال أي صور أو بيانات مرضى لأي مزوّد خارجي. جميع المخرجات مسودات إرشادية غير معتمدة سريريًا.";

export const LOCAL_AI_ACTION_OPTIONS: ReadonlyArray<{
  value: LocalOrthoAiAction;
  labelAr: string;
  needsQuery?: boolean;
  queryPlaceholderAr?: string;
}> = [
  { value: "completeness_audit", labelAr: "تدقيق اكتمال ملف الحالة (T0 / الاعتمادات)" },
  { value: "data_conflict_check", labelAr: "فحص تعارض البيانات مع سجل المركز" },
  { value: "report_draft_helper", labelAr: "توليد مسودة ملخص التقرير وعرض الحالة" },
  { value: "templates", labelAr: "القوالب والبروتوكولات السريرية المحلية" },
  {
    value: "scientific_library",
    labelAr: "المكتبة العلمية المرجعية (Steiner / Bolton / Proffit)",
    needsQuery: true,
    queryPlaceholderAr: "ابحث بكلمة مفتاحية (مثال: Steiner أو Bolton أو التثبيت)…",
  },
  {
    value: "navigation_helper",
    labelAr: "مساعد التنقل السريع داخل المركز",
    needsQuery: true,
    queryPlaceholderAr: "اكتب الوجهة (مثال: المواعيد أو الخصوصية أو الحالات)…",
  },
  {
    value: "patient_search",
    labelAr: "البحث المصرّح به في حالات التقويم",
    needsQuery: true,
    queryPlaceholderAr: "اكتب اسم المريض أو رقم الملف (حرفان على الأقل)…",
  },
  { value: "admin_tasks", labelAr: "ملخص المهام الإدارية واعتمادات اليوم" },
];

export interface Ortho0097GovernanceBarProps {
  caseId: number;
}

const DEFAULT_GOVERNANCE: Ortho0097GovernanceState = {
  educationalPhotoConsent: false,
  diagnosisApproved: false,
  diagnosisApprovedBy: null,
  diagnosisApprovedAt: null,
  planApproved: false,
  planApprovedBy: null,
  planApprovedAt: null,
  cephClinicianApproved: false,
  cephApprovedBy: null,
  cephApprovedByUserId: null,
  cephSecondApprovedBy: null,
  cephSecondApprovedByUserId: null,
};

function createIdempotencyKey(command: string, caseId: number, version: number): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `ortho-0097-${caseId}-v${version}-${command}-${suffix}`;
}

function formatArabicError(status: number, code?: string, message?: string): string {
  if (code === "version_conflict" || code === "workspace_version_conflict") {
    return (
      message ||
      "تعارض في إصدار مساحة العمل السريرية. يرجى إعادة تحميل الحالة قبل تنفيذ الإجراء."
    );
  }
  if (code === "self_second_review_forbidden" || code === "dual_approval_same_clinician") {
    return (
      message ||
      "يتطلب الاعتماد النهائي للتحليل السيفالومتري توقيع طبيبين مستقلين مختلفين؛ لا يجوز لنفس الطبيب توقيع المراجعة الأولية والثانية."
    );
  }
  if (status === 403) {
    return message || "لا تملك الصلاحية المطلوبة لتنفيذ هذا الإجراء السريري.";
  }
  if (status === 409) {
    return message || "تعذّر حفظ الإجراء بسبب تعارض في حالة السجل. أعد التحميل وحاول مجددًا.";
  }
  if (status === 429) {
    return message || "تم تجاوز الحد الساعي لاستخدام المساعد المحلي.";
  }
  return message || "تعذّر إتمام الطلب. يرجى إعادة المحاولة.";
}

function deriveGovernanceAfterPut(
  prev: Ortho0097GovernanceState,
  data: Ortho0097WorkspacePutResponse,
  explicitConsent?: boolean,
): Ortho0097GovernanceState {
  if (data.governance) return data.governance;
  const ws = data.workspace;
  if (!ws) {
    return typeof explicitConsent === "boolean"
      ? { ...prev, educationalPhotoConsent: explicitConsent }
      : prev;
  }

  const cephAnalyses = Array.isArray(ws.analyses)
    ? ws.analyses.filter((a) => a.analysisType === "cephalometric" && !a.id.startsWith("webceph-"))
    : [];
  const latestCeph = cephAnalyses.length > 0 ? cephAnalyses[cephAnalyses.length - 1] : undefined;

  const cephApprovedBy = latestCeph ? (latestCeph.approvedBy ?? null) : prev.cephApprovedBy;
  const cephSecondApprovedBy = latestCeph ? (latestCeph.secondaryApprovedBy ?? null) : prev.cephSecondApprovedBy;
  const cephClinicianApproved = latestCeph
    ? Boolean(
        latestCeph.approvedBy &&
          latestCeph.secondaryApprovedBy &&
          (latestCeph.approvalStatus === "approved" ||
            latestCeph.approvedBy.trim().toLowerCase() !== latestCeph.secondaryApprovedBy.trim().toLowerCase()),
      )
    : prev.cephClinicianApproved;

  return {
    educationalPhotoConsent:
      typeof ws.consents?.photoEducationalConsent === "boolean"
        ? ws.consents.photoEducationalConsent
        : typeof explicitConsent === "boolean"
          ? explicitConsent
          : prev.educationalPhotoConsent,
    diagnosisApproved: Boolean(ws.diagnosis?.approvedBy) || prev.diagnosisApproved,
    diagnosisApprovedBy: ws.diagnosis?.approvedBy ?? prev.diagnosisApprovedBy,
    diagnosisApprovedAt: ws.diagnosis?.approvedAt ?? prev.diagnosisApprovedAt,
    planApproved: Boolean(ws.treatmentPlan?.approvedBy) || prev.planApproved,
    planApprovedBy: ws.treatmentPlan?.approvedBy ?? prev.planApprovedBy,
    planApprovedAt: ws.treatmentPlan?.approvedAt ?? prev.planApprovedAt,
    cephClinicianApproved,
    cephApprovedBy,
    cephApprovedByUserId:
      latestCeph?.approvedByUserId && /^\d+$/.test(latestCeph.approvedByUserId)
        ? Number(latestCeph.approvedByUserId)
        : prev.cephApprovedByUserId,
    cephSecondApprovedBy,
    cephSecondApprovedByUserId:
      latestCeph?.secondaryApprovedByUserId && /^\d+$/.test(latestCeph.secondaryApprovedByUserId)
        ? Number(latestCeph.secondaryApprovedByUserId)
        : prev.cephSecondApprovedByUserId,
  };
}

function formatShortTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toISOString().slice(0, 16).replace("T", " ");
}

export function Ortho0097GovernanceBar({ caseId }: Ortho0097GovernanceBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [version, setVersion] = useState<number>(1);
  const [governance, setGovernance] = useState<Ortho0097GovernanceState>(DEFAULT_GOVERNANCE);
  const [workspace, setWorkspace] = useState<PatientCase | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<{
    message: string;
    needsReload: boolean;
    code?: string;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Local Deterministic AI state
  const [aiAction, setAiAction] = useState<LocalOrthoAiAction>("completeness_audit");
  const [aiQuery, setAiQuery] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<LocalOrthoAiResponse | null>(null);

  const loadSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const fetchGovernance = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setLoading(true);
    setErrorBanner(null);

    try {
      const res = await fetch(`/api/ortho/${caseId}/workspace`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => null)) as Ortho0097WorkspaceGetResponse | null;
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;

      if (!res.ok || !data) {
        setErrorBanner({
          message: formatArabicError(res.status, undefined, data?.message),
          needsReload: true,
        });
        return;
      }

      setVersion(typeof data.version === "number" ? data.version : 1);
      setGovernance({
        ...DEFAULT_GOVERNANCE,
        ...(data.governance ?? {}),
      });
      setWorkspace(data.workspace ?? null);
      setLoadedOnce(true);
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setErrorBanner({
        message: "تعذّر الاتصال بالخادم لتحميل حالة حوكمة التقويم (0097).",
        needsReload: true,
      });
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [caseId]);

  const handleToggleExpand = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !loadedOnce && !loading) {
      void fetchGovernance();
    }
  };

  const runGovernanceCommand = async (
    command: "approve_diagnosis" | "approve_plan" | "approve_ceph" | "update_consent",
    options?: {
      educationalPhotoConsent?: boolean;
      actionKey?: string;
      successMessageAr?: string;
    },
  ) => {
    if (busyAction || loading) return;
    if (command !== "update_consent" && !workspace) {
      setErrorBanner({
        message: "يجب تحميل بيانات مساحة العمل أولًا قبل الاعتماد. أعد التحميل ثم حاول مجددًا.",
        needsReload: true,
      });
      return;
    }

    const actionKey = options?.actionKey ?? command;
    const idempotencyKey = createIdempotencyKey(actionKey, caseId, version);

    setBusyAction(actionKey);
    setErrorBanner(null);
    setStatusNotice(null);

    try {
      const payload: Record<string, unknown> = {
        command,
        expectedVersion: version,
        clientRequestId: idempotencyKey,
        idempotencyKey,
      };
      if (command === "update_consent") {
        payload.educationalPhotoConsent = Boolean(options?.educationalPhotoConsent);
      } else {
        payload.workspace = workspace;
      }

      const res = await fetch(`/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => null)) as Ortho0097WorkspacePutResponse | null;
      if (!res.ok || !data?.ok) {
        const errCode = data?.code;
        const isConflict =
          res.status === 409 ||
          errCode === "version_conflict" ||
          errCode === "workspace_version_conflict";
        setErrorBanner({
          message: formatArabicError(res.status, errCode, data?.message),
          needsReload: isConflict || res.status >= 500,
          code: errCode,
        });
        return;
      }

      const nextVersion = typeof data.version === "number" ? data.version : version + 1;
      setVersion(nextVersion);
      if (data.workspace) {
        setWorkspace(data.workspace);
      }
      setGovernance((prev) => deriveGovernanceAfterPut(prev, data, options?.educationalPhotoConsent));
      setStatusNotice(options?.successMessageAr ?? "تم تحديث حوكمة الحالة السريرية بنجاح.");
    } catch {
      setErrorBanner({
        message: "تعذّر الاتصال بالخادم أثناء حفظ إجراء الحوكمة. أعد التحميل للتحقق من الحالة.",
        needsReload: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateLocalDraft = async () => {
    if (aiLoading) return;
    setAiLoading(true);
    setAiError(null);

    try {
      const res = await fetch("/api/ai/aqlan-ortho", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "local_deterministic",
          providerId: "local",
          action: aiAction,
          caseId,
          language: "ar",
          query: aiQuery.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as LocalOrthoAiResponse | null;
      if (!res.ok || !data) {
        setAiError(formatArabicError(res.status, data?.code, data?.message));
        return;
      }
      setAiDraft(data);
    } catch {
      setAiError("تعذّر الاتصال بالخادم لتوليد المسودة المحلية.");
    } finally {
      setAiLoading(false);
    }
  };

  const selectedActionMeta =
    LOCAL_AI_ACTION_OPTIONS.find((opt) => opt.value === aiAction) ?? LOCAL_AI_ACTION_OPTIONS[0];

  const cephHasFirst = Boolean(governance.cephApprovedBy);
  const cephHasSecond = Boolean(governance.cephSecondApprovedBy);
  const cephDualComplete = governance.cephClinicianApproved || (cephHasFirst && cephHasSecond);

  return (
    <section
      dir="rtl"
      data-testid="ortho-0097-governance-bar"
      aria-label="حوكمة الحالة السريرية والمساعد المحلي (0097)"
      className="rounded-xl border border-slate-200 bg-white shadow-sm no-print overflow-hidden"
    >
      <button
        type="button"
        data-testid="ortho-0097-governance-toggle"
        aria-expanded={expanded}
        onClick={handleToggleExpand}
        className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-right bg-slate-50/80 hover:bg-slate-100/80 transition-colors"
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0" />
          <span className="text-xs sm:text-sm font-bold text-navy-900 break-words">
            حوكمة الحالة السريرية والمساعد المحلي (0097)
          </span>
        </span>
        <span className="inline-flex items-center gap-2 shrink-0">
          {loadedOnce ? (
            <span
              data-testid="ortho-0097-version-badge"
              className="px-2 py-0.5 rounded-full bg-navy-100 text-navy-800 text-[11px] font-mono font-semibold"
              dir="ltr"
            >
              الإصدار #v{version}
            </span>
          ) : null}
          <span className="px-2 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-[11px] font-semibold">
            محلي 100%
          </span>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-slate-600" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-600" />
          )}
        </span>
      </button>

      {expanded ? (
        <div className="border-t border-slate-200 p-4 space-y-4">
          {/* Header status & refresh */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="font-semibold text-navy-900">الحالة #{caseId}</span>
              <span aria-hidden="true">·</span>
              <span
                className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-navy-800 font-semibold"
                dir="ltr"
              >
                الإصدار #v{version}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void fetchGovernance()}
              disabled={loading || Boolean(busyAction)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-navy-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>تحديث الحالة</span>
            </button>
          </div>

          {errorBanner ? (
            <div
              role="alert"
              data-testid="ortho-0097-error-alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2"
            >
              <span className="inline-flex items-start gap-2 min-w-0 flex-1 break-words font-semibold">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{errorBanner.message}</span>
              </span>
              <button
                type="button"
                onClick={() => void fetchGovernance()}
                disabled={loading}
                className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-bold text-red-800 hover:bg-red-100 shrink-0"
              >
                إعادة تحميل الحالة
              </button>
            </div>
          ) : null}

          {statusNotice ? (
            <div
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{statusNotice}</span>
            </div>
          ) : null}

          {loading && !loadedOnce ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-600">
              جارٍ تحميل بيانات الحوكمة السريرية…
            </div>
          ) : (
            <>
              {/* Governance Grid (4 Pillars) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* 1. Diagnosis Approval */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-navy-900">اعتماد التشخيص</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        governance.diagnosisApproved
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {governance.diagnosisApproved ? "معتمد" : "غير معتمد"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 break-words">
                    {governance.diagnosisApproved
                      ? `معتمد بواسطة ${governance.diagnosisApprovedBy || "الطبيب"}${
                          governance.diagnosisApprovedAt
                            ? ` (${formatShortTimestamp(governance.diagnosisApprovedAt)})`
                            : ""
                        }`
                      : "التشخيص ما يزال قيد المراجعة ولم يُعتمد سريريًا بعد."}
                  </p>
                  <button
                    type="button"
                    data-testid="ortho-0097-approve-diagnosis"
                    disabled={governance.diagnosisApproved || Boolean(busyAction) || loading}
                    onClick={() =>
                      void runGovernanceCommand("approve_diagnosis", {
                        actionKey: "approve_diagnosis",
                        successMessageAr: "تم اعتماد التشخيص السريري وتوثيقه في سجل التدقيق.",
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 text-white px-3 py-1.5 text-xs font-semibold transition-colors"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === "approve_diagnosis" ? "جارٍ الاعتماد…" : "اعتماد التشخيص"}
                    </span>
                  </button>
                </div>

                {/* 2. Treatment Plan Approval */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-navy-900">اعتماد خطة العلاج</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        governance.planApproved
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {governance.planApproved ? "معتمد" : "غير معتمد"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 break-words">
                    {governance.planApproved
                      ? `معتمدة بواسطة ${governance.planApprovedBy || "الطبيب"}${
                          governance.planApprovedAt
                            ? ` (${formatShortTimestamp(governance.planApprovedAt)})`
                            : ""
                        }`
                      : "خطة العلاج لم تُعتمد رسميًا بعد."}
                  </p>
                  <button
                    type="button"
                    data-testid="ortho-0097-approve-plan"
                    disabled={governance.planApproved || Boolean(busyAction) || loading}
                    onClick={() =>
                      void runGovernanceCommand("approve_plan", {
                        actionKey: "approve_plan",
                        successMessageAr: "تم اعتماد خطة العلاج التقويمية وتوثيقها في سجل التدقيق.",
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 text-white px-3 py-1.5 text-xs font-semibold transition-colors"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === "approve_plan" ? "جارٍ الاعتماد…" : "اعتماد خطة العلاج"}
                    </span>
                  </button>
                </div>

                {/* 3. Dual-Clinician Ceph Review */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-navy-900">مراجعة السيفالو المزدوجة</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        cephDualComplete
                          ? "bg-emerald-100 text-emerald-900"
                          : cephHasFirst
                            ? "bg-sky-100 text-sky-900"
                            : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {cephDualComplete
                        ? "معتمد بتوقيع طبيبين"
                        : cephHasFirst
                          ? "بانتظار المراجعة الثانية"
                          : "غير معتمد"}
                    </span>
                  </div>
                  <div className="space-y-1 text-[11px] text-slate-700 break-words">
                    <div>
                      <span className="font-semibold">المراجعة الأولية:</span>{" "}
                      {cephHasFirst ? `معتمدة (${governance.cephApprovedBy})` : "لم تُسجَّل بعد"}
                    </div>
                    <div>
                      <span className="font-semibold">المراجعة الثانية لطبيب مستقل:</span>{" "}
                      {cephHasSecond
                        ? `معتمدة (${governance.cephSecondApprovedBy})`
                        : "بانتظار طبيب ثانٍ مستقل"}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="ortho-0097-ceph-first-review"
                      disabled={cephHasFirst || Boolean(busyAction) || loading}
                      onClick={() =>
                        void runGovernanceCommand("approve_ceph", {
                          actionKey: "approve_ceph_first",
                          successMessageAr:
                            "تم تسجيل المراجعة الأولية لتحليل السيفالو؛ بانتظار توقيع طبيب ثانٍ مستقل.",
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white px-2.5 py-1.5 text-xs font-semibold transition-colors"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>
                        {busyAction === "approve_ceph_first"
                          ? "جارٍ التسجيل…"
                          : "تسجيل المراجعة الأولية"}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="ortho-0097-ceph-second-review"
                      disabled={!cephHasFirst || cephHasSecond || Boolean(busyAction) || loading}
                      onClick={() =>
                        void runGovernanceCommand("approve_ceph", {
                          actionKey: "approve_ceph_second",
                          successMessageAr: "تم تسجيل المراجعة الثانية المستقلة واعتماد السيفالو مزدوجًا.",
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-teal-700 bg-white hover:bg-teal-50 disabled:border-slate-300 disabled:text-slate-400 text-teal-800 px-2.5 py-1.5 text-xs font-semibold transition-colors"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>
                        {busyAction === "approve_ceph_second"
                          ? "جارٍ التسجيل…"
                          : "تسجيل المراجعة الثانية"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* 4. Educational Photo Consent */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-navy-900">
                      موافقة استخدام الصور التعليمية
                    </span>
                    <span
                      data-testid="ortho-0097-consent-status"
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        governance.educationalPhotoConsent
                          ? "bg-teal-100 text-teal-900"
                          : "bg-slate-200 text-slate-800"
                      }`}
                    >
                      {governance.educationalPhotoConsent ? "مفعّلة (موافقة صريحة)" : "مطفأة افتراضيًا"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 break-words">
                    تكون الموافقة مطفأة افتراضيًا (<span dir="ltr">false</span>) لحماية خصوصية المريض، ويُوثَّق أي
                    تحديث صريح تلقائيًا في سجل التدقيق (<span dir="ltr">ortho.consent.update</span>).
                  </p>
                  <button
                    type="button"
                    data-testid="ortho-0097-toggle-consent"
                    disabled={Boolean(busyAction) || loading}
                    onClick={() => {
                      const nextConsent = !governance.educationalPhotoConsent;
                      void runGovernanceCommand("update_consent", {
                        educationalPhotoConsent: nextConsent,
                        actionKey: "update_consent",
                        successMessageAr: nextConsent
                          ? "تم تفعيل موافقة استخدام الصور التعليمية وتسجيل ذلك في سجل التدقيق."
                          : "تم إيقاف موافقة استخدام الصور التعليمية وتسجيل ذلك في سجل التدقيق.",
                      });
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      governance.educationalPhotoConsent
                        ? "border border-slate-300 bg-white hover:bg-slate-100 text-navy-900"
                        : "bg-teal-700 hover:bg-teal-800 text-white"
                    } disabled:opacity-50`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === "update_consent"
                        ? "جارٍ التحديث…"
                        : governance.educationalPhotoConsent
                          ? "إيقاف موافقة الصور التعليمية"
                          : "تفعيل موافقة الصور التعليمية"}
                    </span>
                  </button>
                </div>
              </div>

              {/* Local Deterministic AI Assistant Section */}
              <div
                data-testid="ortho-0097-local-ai-section"
                className="rounded-xl border border-teal-200 bg-teal-50/40 p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2">
                    <Bot className="w-4 h-4 text-teal-800 shrink-0" />
                    <h3 className="text-xs sm:text-sm font-bold text-navy-900">
                      مساعد التقويم المحلي — حتمي 100%
                    </h3>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-white border border-teal-200 text-teal-900 text-[11px] font-semibold">
                    مسودة فقط · دون سحابة خارجية
                  </span>
                </div>

                <p
                  data-testid="ortho-0097-ai-privacy-notice"
                  className="rounded-lg border border-teal-200/80 bg-white px-3 py-2 text-[11px] leading-relaxed text-slate-700"
                >
                  {LOCAL_AI_PRIVACY_NOTICE_AR}
                </p>

                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <label className="flex-1 min-w-0 space-y-1">
                    <span className="block text-[11px] font-semibold text-navy-800">
                      اختر نمط المساعد المحلي:
                    </span>
                    <select
                      data-testid="ortho-0097-ai-mode-select"
                      value={aiAction}
                      onChange={(e) => setAiAction(e.target.value as LocalOrthoAiAction)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-navy-900"
                    >
                      {LOCAL_AI_ACTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.labelAr}
                        </option>
                      ))}
                    </select>
                  </label>

                  {selectedActionMeta.needsQuery ? (
                    <label className="flex-1 min-w-0 space-y-1">
                      <span className="block text-[11px] font-semibold text-navy-800">
                        عبارة البحث / الاستعلام:
                      </span>
                      <input
                        type="text"
                        value={aiQuery}
                        onChange={(e) => setAiQuery(e.target.value)}
                        placeholder={selectedActionMeta.queryPlaceholderAr}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-navy-900"
                      />
                    </label>
                  ) : null}

                  <button
                    type="button"
                    data-testid="ortho-0097-generate-draft"
                    disabled={aiLoading}
                    onClick={() => void handleGenerateLocalDraft()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{aiLoading ? "جارٍ التوليد…" : "توليد مسودة محلية"}</span>
                  </button>
                </div>

                {aiError ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800"
                  >
                    {aiError}
                  </div>
                ) : null}

                {aiDraft ? (
                  <div
                    data-testid="ortho-0097-ai-draft-output"
                    className="rounded-lg border border-amber-300 bg-white p-3 space-y-2.5 text-xs text-slate-800"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 border border-amber-300 px-2.5 py-0.5 text-[11px] font-bold text-amber-950">
                        <span>مسودة غير معتمدة</span>
                        <span className="font-mono" dir="ltr">
                          (clinicianApproved: false)
                        </span>
                      </span>
                      <span className="text-[11px] font-mono text-slate-500" dir="ltr">
                        {aiDraft.mode || "local_deterministic"} · {aiDraft.providerId || "local"}
                      </span>
                    </div>

                    {aiDraft.report ? (
                      <div className="space-y-2">
                        <div className="font-bold text-navy-900">
                          نسبة اكتمال الملف التقديرية: {aiDraft.report.scorePct}%
                        </div>
                        {aiDraft.report.approvedSummaryAr.length > 0 ? (
                          <ul className="list-disc pr-4 space-y-1 text-emerald-900">
                            {aiDraft.report.approvedSummaryAr.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        ) : null}
                        {aiDraft.report.missingItemsAr.length > 0 ? (
                          <ul className="list-disc pr-4 space-y-1 text-amber-900">
                            {aiDraft.report.missingItemsAr.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}

                    {aiDraft.conflictAudit ? (
                      <div className="space-y-1.5">
                        <div className="font-bold text-navy-900">
                          {aiDraft.conflictAudit.hasConflicts
                            ? `تم رصد ${aiDraft.conflictAudit.conflicts.length} تعارض بيانات (الإصدار #v${aiDraft.conflictAudit.version})`
                            : `لا توجد تعارضات بين مساحة العمل والسجل المرجعي (الإصدار #v${aiDraft.conflictAudit.version})`}
                        </div>
                        {aiDraft.conflictAudit.conflicts.map((c, idx) => (
                          <div
                            key={idx}
                            className="rounded border border-amber-200 bg-amber-50/70 p-2 text-[11px] break-words"
                          >
                            <span className="font-bold">{c.field}</span>: مساحة العمل ({c.workspaceValue}) مقابل
                            المصدر المرجعي ({c.authoritativeValue})
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {aiDraft.reportOutline ? (
                      <div className="space-y-1.5">
                        <div className="font-bold text-navy-900">{aiDraft.reportOutline.titleAr}</div>
                        <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 bg-slate-50 rounded p-2 border border-slate-200">
                          {aiDraft.reportOutline.bodyAr}
                        </pre>
                      </div>
                    ) : null}

                    {aiDraft.templates ? (
                      <div className="space-y-2">
                        {aiDraft.templates.map((tpl) => (
                          <div key={tpl.id} className="rounded border border-slate-200 bg-slate-50 p-2 space-y-1">
                            <div className="font-bold text-navy-900">{tpl.titleAr}</div>
                            <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-slate-700">
                              {tpl.bodyAr}
                            </pre>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {aiDraft.references ? (
                      <div className="space-y-2">
                        {aiDraft.references.length === 0 ? (
                          <p className="text-slate-600">لا توجد مراجع مطابقة لعبارة البحث.</p>
                        ) : (
                          aiDraft.references.map((ref) => (
                            <div key={ref.id} className="rounded border border-slate-200 bg-slate-50 p-2 space-y-1">
                              <div className="font-bold text-navy-900">
                                {ref.titleAr} ({ref.year})
                              </div>
                              <div className="text-[11px] text-slate-500">{ref.authors}</div>
                              <p className="text-[11px] text-slate-700">{ref.summaryAr}</p>
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}

                    {aiDraft.action === "navigation_helper" ? (
                      aiDraft.navigationTarget ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-teal-200 bg-teal-50/50 p-2">
                          <span className="font-semibold text-navy-900">
                            {aiDraft.navigationTarget.labelAr}
                          </span>
                          <a
                            href={aiDraft.navigationTarget.href}
                            className="text-teal-800 underline font-semibold"
                          >
                            فتح الصفحة
                          </a>
                        </div>
                      ) : (
                        <p className="text-slate-600">لم تُعثر على وجهة مصرّح بها مطابقة لعبارة البحث.</p>
                      )
                    ) : null}

                    {aiDraft.searchResults ? (
                      aiDraft.searchResults.length === 0 ? (
                        <p className="text-slate-600">لا توجد حالات مطابقة ضمن نطاق صلاحياتك.</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {aiDraft.searchResults.map((item) => (
                            <li
                              key={item.caseId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5"
                            >
                              <span className="font-semibold text-navy-900">
                                {item.fullName} ({item.caseNumber})
                              </span>
                              <a href={item.href} className="text-teal-800 underline text-[11px] font-semibold">
                                فتح الملف
                              </a>
                            </li>
                          ))}
                        </ul>
                      )
                    ) : null}

                    {aiDraft.summary ? (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        <div className="rounded bg-slate-50 border border-slate-200 p-2">
                          <div className="text-slate-500">زيارات اليوم</div>
                          <div className="font-bold text-navy-900">{aiDraft.summary.todayVisitsTotal}</div>
                        </div>
                        <div className="rounded bg-slate-50 border border-slate-200 p-2">
                          <div className="text-slate-500">تشخيصات بانتظار الاعتماد</div>
                          <div className="font-bold text-amber-800">
                            {aiDraft.summary.pendingDiagnosisApprovals}
                          </div>
                        </div>
                        <div className="rounded bg-slate-50 border border-slate-200 p-2">
                          <div className="text-slate-500">خطط بانتظار الاعتماد</div>
                          <div className="font-bold text-amber-800">{aiDraft.summary.pendingPlanApprovals}</div>
                        </div>
                        <div className="rounded bg-slate-50 border border-slate-200 p-2">
                          <div className="text-slate-500">جلسات مسودة</div>
                          <div className="font-bold text-navy-900">{aiDraft.summary.pendingDraftSessions}</div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
