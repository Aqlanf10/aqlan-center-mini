"use client";

import { syncAutoProblems } from "@/lib/orthocore/problemExtractor";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, FileBox, Printer, Save, Scan, ShieldAlert, Table } from "lucide-react";
import type { AssessmentCase } from "@/lib/patient-workflow-cases";
import { PatientOrtho } from "@/components/PatientOrtho";
import type { ClinicalNavigationContext } from "@/lib/patient-navigation";
import {
  createDefaultOrthoWorkspace,
  type OrthoWorkspaceRecord,
  type OrthoWorkspaceTabId,
} from "@/lib/ortho-workspace-types";
import { useOrthoPermissions } from "./useOrthoPermissions";
import { rebaseQueuedOrthoWorkspace } from "@/lib/ortho-workspace-autosave";
import { useSession } from "@/components/SessionProvider";
import { MiniCephAnalysis, type MiniCephInput, type MiniCephSavedTrace } from "./MiniCephAnalysis";
import { MiniCephArchive } from "./MiniCephArchive";
import { verifyMiniCephRaster, compileMiniCephTrace } from "@/lib/mini-ortho-ceph-trace";
import { MiniCastAnalysis } from "./MiniCastAnalysis";
import { MiniFrontalAnalysis, type FrontalInput } from "./MiniFrontalAnalysis";
import { verifyMiniFrontalRaster } from "@/lib/mini-ortho-frontal-trace";
import type { SavedMiniFrontalDraft } from "@/lib/mini-ortho-frontal-draft";
import { MiniFacialPhotoAnalysis, type FacialInput } from "./MiniFacialPhotoAnalysis";
import { isMiniFacialView, verifyMiniFacialRaster } from "@/lib/mini-ortho-facial-trace";
import { MINI_FACIAL_DRAFTS_KEY, type SavedMiniFacialDraft } from "@/lib/mini-ortho-facial-draft";
import { MiniManualCephPanel } from "./MiniManualCephPanel";
import { recordedMiniCastStage } from "@/lib/mini-ortho-cast-input";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import type { MiniCephDraft } from "@/lib/mini-ortho-ceph-draft";
import { isScannerDraft, scannerStage, scannerWidths, type ScannerDraft } from "@/lib/mini-ortho-scanner";
import { Model3DViewer, type ScannerBinding } from "./orthocore/components/Model3DViewer";
import { CbctStudio } from "./orthocore/components/CbctStudio";

// Exact OrthoCore UI & Clinical Studios (ported cleanly over AQLAN PostgreSQL & Auth)
import type { Language, PatientCase, UserRole } from "./orthocore/types/ortho";
import { STAGE_LABELS, tr } from "./orthocore/i18n/translations";
import { getCaseCompleteness } from "./orthocore/utils/orthoMath";
import { getPatientCurrentWires, inferOrthoPhase, ORTHO_PHASES } from "./orthocore/data/orthoCatalog";
import {
  applyOrthoCoreCaseToWorkspace,
  buildOrthoCorePatientCase,
  buildPreviousCasesMedia,
  buildUnlinkedPatientMedia,
  type LiveOrthoCaseSummary,
  type LivePatientDocument,
} from "./orthocore/utils/caseAdapter";
import {
  PATIENT_DOCUMENTS_CHANGED_EVENT,
  notifyPatientDocumentsChanged,
} from "@/lib/patient-documents-events";
import { OverviewTab } from "./orthocore/components/tabs/OverviewTab";
import { QuestionnaireTab } from "./orthocore/components/tabs/QuestionnaireTab";
import { ExamTab } from "./orthocore/components/tabs/ExamTab";
import { MediaTab } from "./orthocore/components/tabs/MediaTab";
import { DiagnosisTab } from "./orthocore/components/tabs/DiagnosisTab";
import { PlanTab } from "./orthocore/components/tabs/PlanTab";
import { RetentionTab } from "./orthocore/components/tabs/RetentionTab";
import { ReportsTab } from "./orthocore/components/tabs/ReportsTab";

import { canLeaveMiniOrthoPane, MINI_ORTHO_TABS } from "@/lib/mini-unified-ortho-navigation";
import { Ortho0097GovernanceBar } from "./Ortho0097GovernanceBar";

const clinicalTabs = MINI_ORTHO_TABS;

export interface AdvancedOrthoWorkspaceProps {
  patientId: number;
  patientName: string;
  patientGender: PatientCase["gender"];
  patientCode: string;
  hasActiveOrthoCase: boolean;
  initialTab?: OrthoWorkspaceTabId;
  pendingAssessments?: readonly AssessmentCase[];
  context?: ClinicalNavigationContext;
  onContextChange?: (context: ClinicalNavigationContext) => boolean | Promise<boolean>;
  onClinicalChange?: () => void;
  onNavigationGuardChange?: (guard: () => boolean) => () => void;
  onOpenTreatmentEntry?: () => void;
  onOpenAccount?: () => void;
}

function mapRoleForOrthoCore(role: string | undefined): UserRole {
  if (role === "admin") return "admin";
  if (role === "doctor") return "doctor";
  if (role === "assistant") return "assistant";
  return "reception";
}

export function AdvancedOrthoWorkspace(props: AdvancedOrthoWorkspaceProps) {
  return <PatientWorkspace key={`${props.patientId}:${props.context?.orthoCaseId ?? "default"}`} {...props} />;
}

function PatientWorkspace({
  patientId,
  patientName,
  patientGender,
  patientCode,
  initialTab = "sessions",
  pendingAssessments,
  context,
  onContextChange,
  onClinicalChange,
  onNavigationGuardChange,
  onOpenTreatmentEntry,
  onOpenAccount,
}: AdvancedOrthoWorkspaceProps) {
  const session = useSession();
  const sessionRole = session?.role;
  const actorName = session?.displayName || session?.username || "الطبيب";
  const orthoRole = mapRoleForOrthoCore(session?.role);
  const perms = useOrthoPermissions({ enabled: true, patientId });
  const [lang, setLang] = useState<Language>("ar");

  const [activeTab, setActiveTab] = useState<OrthoWorkspaceTabId>(initialTab);
  const [analysisSection, setAnalysisSection] = useState<"all" | "ceph" | "facial" | "cast" | "models3d" | "cbct" | "compare" | "archive">("all");
  const [selected3DUrl, setSelected3DUrl] = useState<string | undefined>(undefined);
  const [selectedDicomUrl, setSelectedDicomUrl] = useState<string | undefined>(undefined);
  const nativePaneGuard = useRef<(() => boolean) | null>(null);
  const analysisPaneGuard = useRef<(() => boolean) | null>(null);
  const castPaneGuard = useRef<(() => boolean) | null>(null);
  const frontalPaneGuard = useRef<(() => boolean) | null>(null);
  const facialPaneGuard = useRef<(() => boolean) | null>(null);
  const unresolvedMeasurementSave = useRef(false);

  const [record, setRecord] = useState<OrthoWorkspaceRecord>(() =>
    createDefaultOrthoWorkspace(patientId),
  );
  const [liveDocs, setLiveDocs] = useState<LivePatientDocument[]>([]);
  const [documentsVersion, setDocumentsVersion] = useState(0);
  const [documentsUnavailable, setDocumentsUnavailable] = useState(false);
  const [liveCases, setLiveCases] = useState<LiveOrthoCaseSummary[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [workspaceReadError, setWorkspaceReadError] = useState<string | null>(null);
  const [savingState, setSavingState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRecordRef = useRef<OrthoWorkspaceRecord>(record);
  const loadTicket = useRef(0);
  const saveInFlight = useRef(false);
  const routineSaveInFlight = useRef(false);
  const dirtyWorkspace = useRef(false);
  const workspaceDisposed = useRef(false);
  const [loadedTicket, setLoadedTicket] = useState(0);
  const [sendingWorkspace, setSendingWorkspace] = useState(false);
  const [allowInputWhileSending, setAllowInputWhileSending] = useState(false);
  // Ordinary form edits can queue. Media/measurement commands still require an
  // exclusive, confirmed revision and keep their existing input lock.
  const canQueueFormEdits = ["overview", "questionnaire", "exam", "diagnosis", "plan", "retention"].includes(activeTab);

  const invalidateWorkspaceRead = useCallback(() => { loadTicket.current++; }, []);

  const requestedCaseId = selectedCaseId ?? context?.orthoCaseId ?? null;
  const liveCase: LiveOrthoCaseSummary | null = useMemo(() => {
    if (requestedCaseId === 0) return null;
    if (requestedCaseId !== null) return liveCases.find(c => c.id === requestedCaseId) ?? null;
    return liveCases.find(c => c.status === "active") ?? liveCases[0] ?? null;
  }, [liveCases, requestedCaseId]);
  const workspaceMatchesCase = record.patientId === patientId && record.orthoCaseId === (liveCase?.id ?? null);

  const needsExtendedWorkspace = activeTab !== "sessions";
  const canReadWorkspace = perms.moduleVisible && perms.can("records.read");
  const permissionsLoading = perms.loading;
  const canViewPhotos = sessionRole !== "reception" && perms.can("photos.view") && perms.canField("previousPhotos");

  const loadWorkspaceAndLiveContext = useCallback(async () => {
    // Never invalidate the active draft or overwrite it with a read while it
    // has unconfirmed edits (including after a network or revision error).
    if (dirtyWorkspace.current || autosaveTimer.current || saveInFlight.current) return;
    const ticket = ++loadTicket.current;
    if (!needsExtendedWorkspace || permissionsLoading) return;
    if (!canReadWorkspace) {
      setLoadingWorkspace(false);
      return;
    }
    setLoadingWorkspace(true);
    setWorkspaceReadError(null);
    try {
      const orthoRes = await fetch(`/api/ortho?patientId=${patientId}`, { cache: "no-store" });
      if (loadTicket.current !== ticket) return;
      if (!orthoRes.ok) throw new Error("تعذّر تحميل حالات التقويم.");
      const orthoData = await orthoRes.json() as { cases?: LiveOrthoCaseSummary[] };
      const cases = Array.isArray(orthoData.cases) ? orthoData.cases : [];
      const selected = requestedCaseId === null
        ? cases.find(c => c.status === "active") ?? cases[0]
        : cases.find(c => c.id === requestedCaseId);
      if (requestedCaseId !== null && requestedCaseId !== 0 && !selected) throw new Error("حالة التقويم المطلوبة غير متاحة.");
      const scopedCaseId = selected?.id ?? null;
      const search = scopedCaseId === null ? "" : `?orthoCaseId=${scopedCaseId}`;
      const wsRes = await fetch(`/api/ortho/workspace/${patientId}${search}`, { cache: "no-store" });
      if (!wsRes.ok) throw new Error("تعذّر تحميل مساحة عمل هذه الحالة.");
      const wsData = await wsRes.json() as { workspace?: OrthoWorkspaceRecord };
      const ws = wsData.workspace;
      if (!ws || ws.patientId !== patientId || ws.orthoCaseId !== scopedCaseId) throw new Error("بيانات مساحة العمل لا تطابق الحالة المختارة.");
      if (loadTicket.current !== ticket) return;
      setLiveCases(cases);
      setLoadedTicket(ticket);
      setRecord(ws);
      latestRecordRef.current = ws;
      setSavingState("idle");
      setSaveError(null);
    } catch (error) {
      if (loadTicket.current === ticket) setWorkspaceReadError(error instanceof Error ? error.message : "تعذّر تحميل بيانات التقويم.");
    } finally {
      if (loadTicket.current === ticket) setLoadingWorkspace(false);
    }
  }, [needsExtendedWorkspace, patientId, permissionsLoading, canReadWorkspace, requestedCaseId]);

  useEffect(() => {
    void loadWorkspaceAndLiveContext();
    return invalidateWorkspaceRead;
  }, [loadWorkspaceAndLiveContext, invalidateWorkspaceRead]);

  useEffect(() => {
    const controller = new AbortController();
    setLiveDocs([]);
    setDocumentsUnavailable(false);
    if (needsExtendedWorkspace && canReadWorkspace && canViewPhotos && loadedTicket === loadTicket.current) {
      const readDocuments = async () => {
        try {
          const res = await fetch(`/api/patients/${patientId}/documents`, { cache: "no-store", signal: controller.signal });
          if (!res.ok) throw new Error();
          const data = await res.json() as { documents?: LivePatientDocument[] } | LivePatientDocument[];
          const docs = Array.isArray(data) ? data : data?.documents;
          if (!Array.isArray(docs)) throw new Error();
          if (!controller.signal.aborted && loadedTicket === loadTicket.current) setLiveDocs(docs);
        } catch {
          if (!controller.signal.aborted && loadedTicket === loadTicket.current) setDocumentsUnavailable(true);
        }
      };
      void readDocuments();
    }
    return () => controller.abort();
  }, [patientId, canReadWorkspace, canViewPhotos, loadedTicket, needsExtendedWorkspace, documentsVersion]);

  useEffect(() => {
    if (!canViewPhotos || typeof window === "undefined") return;
    const onDocsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ patientId?: number }>).detail;
      if (!detail?.patientId || detail.patientId === patientId) {
        setDocumentsVersion((v) => v + 1);
      }
    };
    window.addEventListener(PATIENT_DOCUMENTS_CHANGED_EVENT, onDocsChanged);
    return () => window.removeEventListener(PATIENT_DOCUMENTS_CHANGED_EVENT, onDocsChanged);
  }, [patientId, canViewPhotos]);

  const persistWorkspace = useCallback(async function persist(
    next: OrthoWorkspaceRecord,
    allowQueuedEdits = false,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    if (workspaceDisposed.current || saveInFlight.current || next.patientId !== patientId ||
        next.orthoCaseId !== latestRecordRef.current.orthoCaseId || next.revision !== latestRecordRef.current.revision) {
      return { ok: false, message: "يوجد حفظ قيد التنفيذ حاليًا؛ انتظر لحظة ثم أعد المحاولة." };
    }
    if (autosaveTimer.current) { clearTimeout(autosaveTimer.current); autosaveTimer.current = null; }
    const draftAtStart = latestRecordRef.current;
    saveInFlight.current = true;
    routineSaveInFlight.current = allowQueuedEdits;
    setSendingWorkspace(true);
    setAllowInputWhileSending(allowQueuedEdits);
    setSavingState("saving");
    setSaveError(null);
    const scope = next.orthoCaseId;
    const search = scope === null ? "" : `?orthoCaseId=${scope}`;
    let followUp = false;
    try {
      // Scanner versions are owned by the append operation. Echoing a growing
      // history on every routine edit would consume the whole-form body limit.
      const analyses = next.orthoCoreCase?.analyses;
      const workspace = Array.isArray(analyses) && analyses.some(isScannerDraft)
        ? { ...next, orthoCoreCase: { ...next.orthoCoreCase, analyses: analyses.filter(a => !isScannerDraft(a)) } }
        : next;
      const res = await fetch(`/api/ortho/workspace/${patientId}${search}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspace, expectedRevision: next.revision }),
      });
      const data = await res.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord; message?: string } | null;
      if (!res.ok) throw new Error(data?.message ?? "تعذّر حفظ بيانات وحدة التقويم.");
      if (!data?.workspace || data.workspace.patientId !== patientId || data.workspace.orthoCaseId !== scope ||
          data.workspace.revision !== next.revision + 1) {
        throw new Error("لا تتطابق نتيجة الحفظ مع إصدار الحالة المختارة.");
      }
      if (workspaceDisposed.current) return { ok: false, message: "تغيّرت الحالة المفتوحة أثناء الحفظ." };
      const queued = latestRecordRef.current;
      if (queued.patientId !== patientId || queued.orthoCaseId !== scope) {
        throw new Error("تغيّرت الحالة المفتوحة أثناء الحفظ.");
      }
      if (allowQueuedEdits && queued !== draftAtStart) {
        // Only rebase changes made during this request onto its *confirmed*
        // response. Never advance an arbitrary stale snapshot's revision.
        const rebased = rebaseQueuedOrthoWorkspace(next, queued, data.workspace);
        if (!rebased) {
          throw new Error("تعارضت تعديلاتك الجديدة مع نتيجة الحفظ. لم تُكتب فوق السجل المعتمد.");
        }
        latestRecordRef.current = rebased;
        setRecord(rebased);
        followUp = rebased !== data.workspace;
        if (!followUp) {
          dirtyWorkspace.current = false;
          setSavingState("saved");
        }
      } else {
        latestRecordRef.current = data.workspace;
        setRecord(data.workspace);
        dirtyWorkspace.current = false;
        setSavingState("saved");
      }
      return { ok: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذّر الاتصال بالخادم لحفظ ملف التقويم.";
      if (!workspaceDisposed.current) {
        setSavingState("error");
        setSaveError(dirtyWorkspace.current
          ? `${msg} تعديلاتك غير المحفوظة باقية في هذه الصفحة؛ لا تغلقها قبل التحقق من الحفظ.`
          : msg);
      }
      return { ok: false, message: msg };
    } finally {
      routineSaveInFlight.current = false;
      saveInFlight.current = false;
      if (!workspaceDisposed.current) {
        setSendingWorkspace(false);
        setAllowInputWhileSending(false);
        if (followUp) {
          // Keep the dirty state and navigation guard set across requests, and
          // debounce further edits against the newly confirmed revision.
          autosaveTimer.current = setTimeout(() => {
            autosaveTimer.current = null;
            void persist(latestRecordRef.current, true);
          }, 750);
        }
      }
    }
  }, [patientId]);

  useEffect(() => {
    workspaceDisposed.current = false;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyWorkspace.current || saveInFlight.current || autosaveTimer.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      workspaceDisposed.current = true;
      if (autosaveTimer.current) {
        clearTimeout(autosaveTimer.current);
        autosaveTimer.current = null;
      }
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);

  const canLeavePane = useCallback(() => canLeaveMiniOrthoPane(
    activeTab === "sessions" ? nativePaneGuard.current : activeTab === "analysis"
      ? () => (analysisPaneGuard.current?.() ?? true) && (castPaneGuard.current?.() ?? true) && (frontalPaneGuard.current?.() ?? true) && (facialPaneGuard.current?.() ?? true) : null,
    dirtyWorkspace.current || !!autosaveTimer.current, saveInFlight.current, savingState === "error",
  ), [activeTab, savingState]);
  useEffect(() => onNavigationGuardChange?.(canLeavePane), [onNavigationGuardChange, canLeavePane]);
  const registerNativePaneGuard = useCallback((guard: () => boolean) => {
    nativePaneGuard.current = guard;
    return () => { if (nativePaneGuard.current === guard) nativePaneGuard.current = null; };
  }, []);


  const registerAnalysisPaneGuard = useCallback((guard: () => boolean) => {
    analysisPaneGuard.current = guard;
    return () => { if (analysisPaneGuard.current === guard) analysisPaneGuard.current = null; };
  }, []);

  const cephDocuments = useMemo(() => liveCase === null || !canViewPhotos ? [] : liveDocs.flatMap(doc => {
    if (doc.removedAt !== null) return [];
    const raster = verifyMiniCephRaster({ patientId, caseId: liveCase.id }, {
      ...doc, patientId, orthoCaseId: doc.orthoCaseId ?? null, removedAt: doc.removedAt,
      mimeType: doc.mimeType ?? "", width: doc.width ?? null, height: doc.height ?? null,
    });
    return raster ? [{ ...raster, title: doc.title }] : [];
  }), [liveCase, canViewPhotos, liveDocs, patientId]);

  const cephDrafts = useMemo((): MiniCephSavedTrace[] => {
    const entries = record.orthoCoreCase?.analyses;
    if (!Array.isArray(entries) || !workspaceMatchesCase) return [];
    return entries.flatMap((entry: Partial<MiniCephDraft> | null): MiniCephSavedTrace[] => {
      if (!entry || typeof entry.id !== "string" || !entry.id.startsWith("mini-ceph-") ||
        !["draft", "approved"].includes(entry.approvalStatus ?? "") ||
        entry.analysisType !== "cephalometric" || typeof entry.version !== "number") return [];
      const doc = cephDocuments.find(candidate => entry.linkedMediaId === `doc-${candidate.documentId}` &&
        entry.stage === candidate.stage && entry.rasterWidth === candidate.width && entry.rasterHeight === candidate.height);
      if (!doc) return [];
      const parsed = compileMiniCephTrace({ patientId, caseId: doc.caseId }, doc, {
        documentId: doc.documentId, stage: doc.stage, system: entry.analysisSystem,
        landmarks: entry.landmarks, calibration: entry.calibrationPoints,
      });
      return parsed.ok ? [{ id: entry.id, version: entry.version, documentId: doc.documentId, stage: doc.stage,
        system: parsed.system, landmarks: parsed.landmarks, calibration: parsed.calibration, approvedBy: entry.approvedBy, secondaryApprovedBy: entry.secondaryApprovedBy }] : [];
    });
  }, [record.orthoCoreCase?.analyses, cephDocuments, patientId, workspaceMatchesCase]);

  const saveCephDraft = useCallback(async (trace: MiniCephInput) => {
    const current = latestRecordRef.current;
    if (unresolvedMeasurementSave.current) throw new Error("أعد فتح الحالة للتأكد من نتيجة الحفظ السابق قبل محاولة أخرى.");
    if (loadTicket.current !== loadedTicket || current.patientId !== patientId || current.orthoCaseId === null ||
      !cephDocuments.some(doc => doc.caseId === current.orthoCaseId && doc.documentId === trace.documentId && doc.stage === trace.stage) ||
      !perms.can("measurements.perform") || saveInFlight.current || autosaveTimer.current || dirtyWorkspace.current) {
      throw new Error("الحالة غير جاهزة للحفظ. راجع الحالة والصلاحيات.");
    }
    saveInFlight.current = true;
    const endpoint = `/api/ortho/workspace/${patientId}?orthoCaseId=${current.orthoCaseId}`;
    let accepted = false;
    try {
      // If the write has no response the app must reconcile before submitting another append.
      unresolvedMeasurementSave.current = true;
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "append-ceph-draft", trace, expectedRevision: current.revision }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status < 500 && response.status !== 409) unresolvedMeasurementSave.current = false;
        throw new Error(payload?.message ?? "تعذّر حفظ مسودة الرسم.");
      }
      accepted = true;
      if (response.status !== 201 || typeof payload?.draftId !== "string" || payload.revision !== current.revision + 1) {
        throw new Error("تعذّر التحقق من وصل حفظ المسودة.");
      }
      const read = await fetch(endpoint, { cache: "no-store" });
      const data = await read.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord } | null;
      const persisted = data?.workspace;
      const entries = persisted?.orthoCoreCase?.analyses;
      if (!read.ok || loadTicket.current !== loadedTicket || !persisted || persisted.patientId !== patientId ||
        persisted.orthoCaseId !== current.orthoCaseId || persisted.revision < payload.revision ||
        !Array.isArray(entries) || !entries.some(row => row && row.id === payload.draftId)) {
        throw new Error("تعذّر التحقق من إعادة فتح المسودة.");
      }
      latestRecordRef.current = persisted;
      setRecord(persisted);
      unresolvedMeasurementSave.current = false;
    } catch (failure) {
      if (accepted || unresolvedMeasurementSave.current) throw new Error(accepted
        ? "استلم الخادم الحفظ، لكن لم نتحقق من فتح المسودة. حدّث الصفحة قبل محاولة جديدة."
        : "نتيجة الحفظ غير مؤكدة أو تغيّر السجل. انسخ ملاحظاتك ثم حدّث الصفحة قبل محاولة جديدة.");
      throw failure;
    } finally {
      saveInFlight.current = false;
    }
  }, [cephDocuments, patientId, perms, loadedTicket]);

  const reviewCephTrace = useCallback(async (trace: MiniCephSavedTrace, review: "first" | "second") => {
    const current = latestRecordRef.current;
    if (unresolvedMeasurementSave.current || loadTicket.current !== loadedTicket || current.patientId !== patientId ||
      current.orthoCaseId === null || !perms.can("ceph.approve") || saveInFlight.current || autosaveTimer.current || dirtyWorkspace.current ||
      !cephDrafts.some(row => row.id === trace.id && row.version === trace.version)) {
      throw new Error("حدّث الحالة قبل اعتماد الرسم المحفوظ.");
    }
    saveInFlight.current = true;
    unresolvedMeasurementSave.current = true;
    const endpoint = `/api/ortho/workspace/${patientId}?orthoCaseId=${current.orthoCaseId}`;
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "review-ceph-trace", expectedRevision: current.revision,
          review: { id: trace.id, version: trace.version, review } }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status < 500 && response.status !== 409) unresolvedMeasurementSave.current = false;
        throw new Error(payload?.message ?? "تعذّر اعتماد الرسم.");
      }
      if (response.status !== 201 || payload?.draftId !== trace.id || payload.revision !== current.revision + 1) {
        throw new Error("تعذّر التحقق من وصل الاعتماد؛ حدّث الحالة.");
      }
      const read = await fetch(endpoint, { cache: "no-store" });
      const data = await read.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord } | null;
      const persisted = data?.workspace;
      const rows = persisted?.orthoCoreCase?.analyses;
      if (!read.ok || loadTicket.current !== loadedTicket || !persisted || persisted.patientId !== patientId ||
        persisted.orthoCaseId !== current.orthoCaseId || persisted.revision < payload.revision ||
        !Array.isArray(rows) || !rows.some(row => row?.id === trace.id && row.version === trace.version &&
        row.approvalStatus === "approved" && (review === "first" ? row.approvedBy : row.secondaryApprovedBy))) {
        throw new Error("لم يتم التحقق من الاعتماد؛ حدّث الحالة قبل المحاولة.");
      }
      latestRecordRef.current = persisted;
      setRecord(persisted);
      unresolvedMeasurementSave.current = false;
    } finally { saveInFlight.current = false; }
  }, [cephDrafts, patientId, perms, loadedTicket]);

  const registerCastPaneGuard = useCallback((guard: () => boolean) => {
    castPaneGuard.current = guard;
    return () => { if (castPaneGuard.current === guard) castPaneGuard.current = null; };
  }, []);
  const castStage = recordedMiniCastStage(record.orthoCoreCase);
  const castDrafts = useMemo(() => {
    const entries = workspaceMatchesCase ? record.orthoCoreCase?.miniCastDrafts : null;
    return Array.isArray(entries) ? entries.filter((x): x is SavedMiniCastDraft =>
      x?.status === "draft" && typeof x.id === "string" && x.id.startsWith("mini-cast-") &&
      typeof x.createdAt === "string" && (x.input?.stage === "permanent" || x.input?.stage === "mixed") &&
      x.input.measurements && x.computed) : [];
  }, [record.orthoCoreCase, workspaceMatchesCase]);

  const saveCastDraft = useCallback(async (cast: unknown) => {
    const current = latestRecordRef.current;
    if (unresolvedMeasurementSave.current) throw new Error("حدّث الصفحة للتحقق من الحفظ السابق قبل محاولة أخرى.");
    if (loadTicket.current !== loadedTicket || current.patientId !== patientId || current.orthoCaseId === null ||
        !perms.can("cast_drafts.edit") || !perms.canSection("cast_drafts") || saveInFlight.current || autosaveTimer.current || dirtyWorkspace.current) {
      throw new Error("الحالة غير جاهزة للحفظ. راجع الحالة والصلاحيات.");
    }
    saveInFlight.current = true;
    unresolvedMeasurementSave.current = true;
    const endpoint = `/api/ortho/workspace/${patientId}?orthoCaseId=${current.orthoCaseId}`;
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "append-cast-draft", cast, expectedRevision: current.revision }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status < 500 && response.status !== 409) unresolvedMeasurementSave.current = false;
        throw new Error(payload?.message ?? "تعذّر حفظ مسودة القالب.");
      }
      if (response.status !== 201 || typeof payload?.draftId !== "string" || payload.revision !== current.revision + 1) {
        throw new Error("تعذّر التحقق من وصل الحفظ.");
      }
      const read = await fetch(endpoint, { cache: "no-store" });
      const data = await read.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord } | null;
      const persisted = data?.workspace;
      const entries = persisted?.orthoCoreCase?.miniCastDrafts;
      if (!read.ok || loadTicket.current !== loadedTicket || !persisted || persisted.patientId !== patientId ||
        persisted.orthoCaseId !== current.orthoCaseId || persisted.revision < payload.revision ||
        !Array.isArray(entries) || !entries.some(entry => entry?.id === payload.draftId)) {
        throw new Error("تعذّر التأكد من إعادة فتح المسودة.");
      }
      latestRecordRef.current = persisted;
      setRecord(persisted);
      unresolvedMeasurementSave.current = false;
    } catch (error) {
      if (unresolvedMeasurementSave.current) {
        throw new Error("نتيجة الحفظ غير مؤكدة أو تغيّر السجل. احتفظ بقياساتك وحدّث الصفحة قبل محاولة جديدة.");
      }
      throw error;
    } finally {
      saveInFlight.current = false;
    }
  }, [patientId, perms, loadedTicket]);

  const registerFrontalPaneGuard = useCallback((guard: () => boolean) => {
    frontalPaneGuard.current = guard;
    return () => { if (frontalPaneGuard.current === guard) frontalPaneGuard.current = null; };
  }, []);
  const frontalPhotos = useMemo(() => liveCase === null || !canViewPhotos ? [] : liveDocs.flatMap(doc => {
    if (doc.removedAt !== null || doc.parentDocumentId != null) return [];
    const raster = verifyMiniFrontalRaster({ patientId, caseId: liveCase.id }, {
      ...doc, patientId, orthoCaseId: doc.orthoCaseId ?? null, removedAt: doc.removedAt,
      mimeType: doc.mimeType ?? "", width: doc.width ?? null, height: doc.height ?? null,
    });
    return raster ? [{ ...raster, title: doc.title }] : [];
  }), [liveCase, canViewPhotos, liveDocs, patientId]);
  const frontalDrafts = useMemo(() => {
    const entries = workspaceMatchesCase ? record.orthoCoreCase?.miniFrontalDrafts : null;
    if (!Array.isArray(entries)) return [];
    return entries.filter((row): row is SavedMiniFrontalDraft =>
      row?.status === "draft" && typeof row.id === "string" && row.id.startsWith("mini-frontal-") &&
      row.landmarks && Array.isArray(row.metrics) && frontalPhotos.some(photo => row.documentId === photo.documentId &&
        row.stage === photo.stage && row.imageWidth === photo.width && row.imageHeight === photo.height));
  }, [frontalPhotos, record.orthoCoreCase, workspaceMatchesCase]);

  const saveFrontalDraft = useCallback(async (frontal: FrontalInput) => {
    const current = latestRecordRef.current;
    if (unresolvedMeasurementSave.current) throw new Error("حدّث الصفحة للتحقق من الحفظ السابق قبل محاولة أخرى.");
    if (loadTicket.current !== loadedTicket || current.patientId !== patientId || current.orthoCaseId === null ||
        !frontalPhotos.some(photo => photo.caseId === current.orthoCaseId && photo.documentId === frontal.documentId
          && photo.stage === frontal.stage) || !perms.can("records.edit") || !perms.can("photos.view") ||
        !perms.can("measurements.perform") || !perms.canField("previousPhotos") || !perms.canSection("frontal_drafts") ||
        saveInFlight.current || autosaveTimer.current || dirtyWorkspace.current) {
      throw new Error("الحالة غير جاهزة للحفظ. راجع الحالة والصلاحيات.");
    }
    saveInFlight.current = true;
    unresolvedMeasurementSave.current = true;
    const endpoint = `/api/ortho/workspace/${patientId}?orthoCaseId=${current.orthoCaseId}`;
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "append-frontal-draft", frontal, expectedRevision: current.revision }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status < 500 && response.status !== 409) unresolvedMeasurementSave.current = false;
        throw new Error(payload?.message ?? "تعذّر حفظ مسودة صورة الوجه.");
      }
      if (response.status !== 201 || typeof payload?.draftId !== "string" || payload.revision !== current.revision + 1) {
        throw new Error("تعذّر التحقق من وصل الحفظ.");
      }
      const read = await fetch(endpoint, { cache: "no-store" });
      const data = await read.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord } | null;
      const persisted = data?.workspace;
      const entries = persisted?.orthoCoreCase?.miniFrontalDrafts;
      if (!read.ok || loadTicket.current !== loadedTicket || !persisted || persisted.patientId !== patientId ||
        persisted.orthoCaseId !== current.orthoCaseId || persisted.revision < payload.revision ||
        !Array.isArray(entries) || !entries.some(entry => entry?.id === payload.draftId &&
          entry.documentId === frontal.documentId && entry.stage === frontal.stage)) {
        throw new Error("تعذّر التأكد من إعادة فتح المسودة.");
      }
      latestRecordRef.current = persisted;
      setRecord(persisted);
      unresolvedMeasurementSave.current = false;
    } catch (error) {
      if (unresolvedMeasurementSave.current) {
        throw new Error("نتيجة الحفظ غير مؤكدة أو تغيّر السجل. حدّث الصفحة للتحقق قبل محاولة جديدة.");
      }
      throw error;
    } finally {
      saveInFlight.current = false;
    }
  }, [frontalPhotos, patientId, perms, loadedTicket]);

  const registerFacialPaneGuard = useCallback((guard: () => boolean) => {
    facialPaneGuard.current = guard;
    return () => { if (facialPaneGuard.current === guard) facialPaneGuard.current = null; };
  }, []);
  const facialPhotos = useMemo(() => liveCase === null || !canViewPhotos ? [] : liveDocs.flatMap(doc => {
    if (doc.removedAt !== null || doc.parentDocumentId != null) return [];
    const docRow = {
      ...doc, patientId, orthoCaseId: doc.orthoCaseId ?? null, removedAt: doc.removedAt,
      mimeType: doc.mimeType ?? "", width: doc.width ?? null, height: doc.height ?? null,
    };
    const raster = verifyMiniFacialRaster({ patientId, caseId: liveCase.id }, docRow)
      ?? verifyMiniFacialRaster({ patientId, caseId: liveCase.id }, docRow, "extraoral_profile");
    return raster ? [{ ...raster, title: doc.title }] : [];
  }), [liveCase, canViewPhotos, liveDocs, patientId]);
  const facialDrafts = useMemo(() => {
    const entries = workspaceMatchesCase ? record.orthoCoreCase?.[MINI_FACIAL_DRAFTS_KEY] : null;
    if (!Array.isArray(entries)) return [];
    return entries.filter((row): row is SavedMiniFacialDraft =>
      row?.status === "draft" && typeof row.id === "string" && row.id.startsWith("mini-facial-") &&
      isMiniFacialView(row.view) && row.landmarks && Array.isArray(row.metrics) && facialPhotos.some(photo =>
        row.documentId === photo.documentId && row.stage === photo.stage && row.imageWidth === photo.width && row.imageHeight === photo.height));
  }, [facialPhotos, record.orthoCoreCase, workspaceMatchesCase]);

  const saveFacialDraft = useCallback(async (facial: FacialInput) => {
    const current = latestRecordRef.current;
    if (unresolvedMeasurementSave.current) throw new Error("حدّث الصفحة للتحقق من الحفظ السابق قبل محاولة أخرى.");
    if (loadTicket.current !== loadedTicket || current.patientId !== patientId || current.orthoCaseId === null ||
        !isMiniFacialView(facial.view) ||
        !facialPhotos.some(photo => photo.caseId === current.orthoCaseId && photo.documentId === facial.documentId
          && photo.stage === facial.stage) || !perms.can("records.edit") || !perms.can("photos.view") ||
        !perms.can("measurements.perform") || !perms.canField("previousPhotos") || !perms.canSection("frontal_drafts") ||
        saveInFlight.current || autosaveTimer.current || dirtyWorkspace.current) {
      throw new Error("الحالة غير جاهزة للحفظ. راجع الحالة والصلاحيات.");
    }
    saveInFlight.current = true;
    unresolvedMeasurementSave.current = true;
    const endpoint = `/api/ortho/workspace/${patientId}?orthoCaseId=${current.orthoCaseId}`;
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "append-facial-draft", facial, expectedRevision: current.revision }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status < 500 && response.status !== 409) unresolvedMeasurementSave.current = false;
        throw new Error(payload?.message ?? "تعذّر حفظ مسودة البروفايل/الابتسامة.");
      }
      if (response.status !== 201 || typeof payload?.draftId !== "string" || payload.revision !== current.revision + 1) {
        throw new Error("تعذّر التحقق من وصل الحفظ.");
      }
      const read = await fetch(endpoint, { cache: "no-store" });
      const data = await read.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord } | null;
      const persisted = data?.workspace;
      const entries = persisted?.orthoCoreCase?.[MINI_FACIAL_DRAFTS_KEY];
      if (!read.ok || loadTicket.current !== loadedTicket || !persisted || persisted.patientId !== patientId ||
        persisted.orthoCaseId !== current.orthoCaseId || persisted.revision < payload.revision ||
        !Array.isArray(entries) || !entries.some(entry => entry?.id === payload.draftId &&
          entry.documentId === facial.documentId && entry.stage === facial.stage && entry.view === facial.view)) {
        throw new Error("تعذّر التأكد من إعادة فتح المسودة.");
      }
      latestRecordRef.current = persisted;
      setRecord(persisted);
      unresolvedMeasurementSave.current = false;
    } catch (error) {
      if (unresolvedMeasurementSave.current) {
        throw new Error("نتيجة الحفظ غير مؤكدة أو تغيّر السجل. حدّث الصفحة للتحقق قبل محاولة جديدة.");
      }
      throw error;
    } finally {
      saveInFlight.current = false;
    }
  }, [facialPhotos, patientId, perms, loadedTicket]);

  const orthoCoreDraft: PatientCase = useMemo(
    () =>
      buildOrthoCorePatientCase({
        patientId,
        patientName,
        patientGender,
        patientCode,
        record,
        liveDocs,
        liveCase,
        canViewPhotos,
      }),
    [patientId, patientName, patientGender, patientCode, record, liveDocs, liveCase, canViewPhotos],
  );

  const models = orthoCoreDraft.media.filter(m => m.mediaKind === "model3d" && !m.isHiddenDocument && !m.isDerivedCopy);
  const activeModel = models.find(m => m.originalUrl === selected3DUrl) ?? models[0];
  const dicoms = orthoCoreDraft.media.filter(m => m.mediaKind === "dicom" && !m.isHiddenDocument);
  const activeDicom = dicoms.find(m => m.originalUrl === selectedDicomUrl) ?? dicoms[0];
  function scannerFor(url?: string): ScannerBinding | undefined {
    if (!url || !liveCase || !workspaceMatchesCase || !canViewPhotos || !perms.can("measurements.perform") ||
      !perms.canSection("media") || !perms.can("records.read")) return;
    const model = models.find(m => m.originalUrl === url);
    const doc = liveDocs.find(d => model?.id === `doc-${d.id}` && d.orthoCaseId === liveCase.id && !d.removedAt &&
      !d.parentDocumentId && (d.mimeType === "model/obj" || d.mimeType === "model/stl"));
    const stage = scannerStage(doc?.photoStage);
    if (!model || !doc || !stage) return;
    const matches = (row: unknown): row is ScannerDraft => isScannerDraft(row) &&
      row.linkedMediaId === model.id && row.stage === stage;
    const drafts = (orthoCoreDraft.analyses as unknown[]).filter(matches).sort((a, b) => b.version - a.version);
    if (!perms.can("records.edit")) return { drafts };
    return { drafts, save: async entry => {
      const current = latestRecordRef.current;
      if (loadTicket.current !== loadedTicket || current.patientId !== patientId || current.orthoCaseId !== doc.orthoCaseId ||
        unresolvedMeasurementSave.current || saveInFlight.current || autosaveTimer.current || dirtyWorkspace.current || savingState === "error") {
        throw new Error("تحقق من الحالة واكتمال الحفظ السابق قبل إضافة إصدار.");
      }
      saveInFlight.current = true;
      const endpoint = `/api/ortho/workspace/${patientId}?orthoCaseId=${current.orthoCaseId}`;
      try {
        unresolvedMeasurementSave.current = true;
        const response = await fetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "append-scanner-draft", expectedRevision: current.revision,
            scanner: { documentId: doc.id, stage, entry } }),
        });
        const receipt = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status < 500 && response.status !== 409) unresolvedMeasurementSave.current = false;
          throw new Error(receipt?.message ?? "تعذّر حفظ قياس النموذج.");
        }
        const read = await fetch(endpoint, { cache: "no-store" });
        const data = await read.json() as { workspace?: OrthoWorkspaceRecord };
        const saved = data.workspace;
        const analyses = saved?.orthoCoreCase?.analyses;
        const draft = Array.isArray(analyses) && analyses.find(d => d.id === receipt?.draftId);
        if (!read.ok || loadTicket.current !== loadedTicket || !saved || saved.patientId !== patientId ||
          saved.orthoCaseId !== current.orthoCaseId || receipt?.revision !== current.revision + 1 ||
          saved.revision < receipt.revision || !matches(draft)) throw new Error("تعذّر التحقق من إصدار النموذج.");
        latestRecordRef.current = saved;
        setRecord(saved);
        unresolvedMeasurementSave.current = false;
        return draft;
      } catch (err) {
        if (unresolvedMeasurementSave.current) throw new Error("نتيجة الحفظ غير مؤكدة أو تغيّرت الحالة. أعد فتح السجل قبل محاولة جديدة.");
        throw err;
      } finally { saveInFlight.current = false; }
    } };
  }

  const activeScanner = scannerFor(activeModel?.originalUrl);
  const scannerToothWidths = scannerWidths(activeScanner?.drafts[0]);

  const previousCasesMedia = useMemo(
    () =>
      buildPreviousCasesMedia({
        liveDocs,
        liveCases,
        activeCaseId: liveCase?.id ?? null,
        canViewPhotos,
      }),
    [liveDocs, liveCases, liveCase?.id, canViewPhotos],
  );

  const unlinkedPatientDocs = useMemo(
    () =>
      buildUnlinkedPatientMedia({
        liveDocs,
        canViewPhotos,
      }),
    [liveDocs, canViewPhotos],
  );

  const handleOrthoCoreUpdate = useCallback(
    (nextCase: PatientCase, timelineMsg?: { ar: string; en: string }) => {
      if (loadingWorkspace || workspaceReadError || !workspaceMatchesCase || loadedTicket !== loadTicket.current ||
          (saveInFlight.current && !(routineSaveInFlight.current && canQueueFormEdits))) return;
      if (!perms.can("records.edit") && !perms.can("records.create")) return;

      // Synchronize only the clinical sources the doctor has just edited. A
      // draft measurement or a hidden analysis must not change other problems.
      if (perms.can("records.read") && perms.canSection("diagnosis") && perms.canSection("exam") &&
          (nextCase.clinicalExam !== orthoCoreDraft.clinicalExam || nextCase.diagnosis !== orthoCoreDraft.diagnosis)) {
        const clinical = (id: string) => /^auto-(exam|fdi|diag)-/.test(id);
        const source: PatientCase = { ...nextCase, analyses: [], problems: nextCase.problems.filter(p => !p.id.startsWith("auto-") || clinical(p.id)) };
        const result = syncAutoProblems(source as Parameters<typeof syncAutoProblems>[0], lang);
        if (result.changed) {
          const other = nextCase.problems.filter(p => p.id.startsWith("auto-") && !clinical(p.id));
          nextCase = { ...nextCase, problems: [...result.nextProblems, ...other] as PatientCase["problems"] };
        }
      }
      const enriched: PatientCase = timelineMsg
        ? {
            ...nextCase,
            timeline: [
              {
                id: `tl-${Date.now()}`,
                timestamp: new Date().toISOString(),
                actor: actorName,
                actorRole: orthoRole,
                category:
                  activeTab === "questionnaire"
                    ? "intake"
                    : activeTab === "media"
                      ? "media"
                      : activeTab === "analysis"
                        ? "analysis"
                        : activeTab === "diagnosis"
                          ? "diagnosis"
                          : activeTab === "plan"
                            ? "plan"
                            : activeTab === "sessions"
                              ? "session"
                              : activeTab === "retention"
                                ? "retention"
                                : activeTab === "reports"
                                  ? "report"
                                  : "exam",
                summaryAr: timelineMsg.ar,
                summaryEn: timelineMsg.en,
              },
              ...(nextCase.timeline ?? []),
            ],
          }
        : nextCase;

      const previous = latestRecordRef.current;
      const updatedRecord = applyOrthoCoreCaseToWorkspace(previous, enriched, orthoCoreDraft);
      if (nextCase.media !== orthoCoreDraft.media) {
        setDocumentsVersion(version => version + 1);
      }
      setRecord(updatedRecord);
      latestRecordRef.current = updatedRecord;

      dirtyWorkspace.current = true;
      // A failed write may have reached the server. Keep the visible draft,
      // require an explicit retry, and never autosave using an unverified revision.
      if (savingState === "error") return;
      setSavingState("saving");
      if (saveInFlight.current) return; // the confirmed response schedules the queued draft
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
      autosaveTimer.current = setTimeout(() => {
        autosaveTimer.current = null;
        void persistWorkspace(latestRecordRef.current, canQueueFormEdits);
      }, 750);
    },
    [perms, actorName, orthoRole, lang, activeTab, persistWorkspace, loadingWorkspace, workspaceReadError, workspaceMatchesCase, loadedTicket, orthoCoreDraft, canQueueFormEdits, savingState],
  );

  const handleSelectDentitionStage = useCallback(
    async (option: { valueAr: string; status: "normal" | "finding" }) => {
      if (loadingWorkspace || workspaceReadError || !workspaceMatchesCase || loadedTicket !== loadTicket.current || saveInFlight.current || dirtyWorkspace.current) {
        throw new Error("انتظر اكتمال تحميل أو حفظ الحالة قبل تحديث مرحلة الأسنان.");
      }
      if (!perms.can("records.edit") && !perms.can("records.create") && !perms.can("cast_drafts.edit")) {
        throw new Error("لا تملك صلاحية تعديل مرحلة الأسنان في الفحص.");
      }
      const nextCase: PatientCase = {
        ...orthoCoreDraft,
        clinicalExam: {
          ...orthoCoreDraft.clinicalExam,
          intraoral: {
            ...orthoCoreDraft.clinicalExam.intraoral,
            dentitionStage: { status: option.status, value: option.valueAr },
          },
        },
      };
      const previous = latestRecordRef.current;
      const updatedRecord = applyOrthoCoreCaseToWorkspace(previous, nextCase, orthoCoreDraft);
      // Do NOT mutate local record optimistically; wait for authoritative server PUT confirmation.
      const res = await persistWorkspace(updatedRecord);
      if (!res.ok) {
        throw new Error(res.message);
      }
    },
    [loadingWorkspace, workspaceReadError, workspaceMatchesCase, loadedTicket, perms, orthoCoreDraft, persistWorkspace],
  );

  const visibleTabs = useMemo(() => {
    if (perms.loading) {
      return clinicalTabs.filter((t) => t.id === "sessions");
    }
    if (!perms.moduleVisible) return [];
    if (!perms.can("records.read") && perms.can("records.blind_create")) {
      return clinicalTabs.filter((t) => t.id === "sessions");
    }
    return clinicalTabs.filter(
      (t) => t.id === "analysis"
        ? perms.can("records.read") && (perms.canSection("cast_drafts") ||
          (perms.canSection("ceph") && perms.can("photos.view") && perms.canField("previousPhotos")))
        : perms.canSection(t.sectionKey) || (t.id === "sessions" && perms.can("records.read")),
    );
  }, [perms]);

  useEffect(() => {
    if (!perms.loading && visibleTabs.length > 0 && !visibleTabs.some((t) => t.id === activeTab)) {
      setActiveTab(visibleTabs[0].id);
    }
  }, [perms.loading, visibleTabs, activeTab]);

  if (perms.loading && activeTab !== "sessions") {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
        جارٍ التحقق من صلاحيات وحدة التقويم…
      </div>
    );
  }

  if (!perms.loading && !perms.moduleVisible) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-xs text-amber-900 flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>وحدة تقويم الأسنان مخفية لحسابك وفق إعدادات الخصوصية والصلاحيات المعتمدة من المالك.</span>
      </div>
    );
  }

  const completeness = getCaseCompleteness(orthoCoreDraft);
  const liveWires = {
    upper: liveCase?.upperWire || getPatientCurrentWires(orthoCoreDraft).upper,
    lower: liveCase?.lowerWire || getPatientCurrentWires(orthoCoreDraft).lower,
  };
  const livePhase = ORTHO_PHASES.find((p) => p.id === (liveCase?.phase || inferOrthoPhase(orthoCoreDraft)));
  const isBlindOnly = !perms.can("records.read") && perms.can("records.blind_create");
  const governanceCaseId = liveCase?.id ?? (requestedCaseId !== null && requestedCaseId > 0 ? requestedCaseId : null);
  const canEdit = perms.can("records.edit") || perms.can("records.create");
  const readOnlyForm = activeTab === "plan" ? !perms.can("plan.approve")
    : !canEdit && ["overview", "questionnaire", "exam", "diagnosis", "retention"].includes(activeTab);

  return (
    <div className="space-y-5">
      <div className="space-y-5">
        {/* Exact OrthoCore Unified Patient Header */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 md:p-5 space-y-4 no-print">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">{patientName}</h2>
                {patientCode ? (
                  <span className="text-xs font-mono tabular-nums text-slate-500">· {patientCode}</span>
                ) : null}
                {isBlindOnly ? (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold text-[11px]">
                    وضع الإدخال دون استعراض السجل السابق
                  </span>
                ) : null}
              </div>

              {!isBlindOnly ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-navy-600 mt-1">
                  <span className="font-semibold text-brand-blue">
                    {lang === "ar" ? STAGE_LABELS[orthoCoreDraft.stage].ar : STAGE_LABELS[orthoCoreDraft.stage].en}
                  </span>
                  {livePhase ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="px-2 py-0.5 rounded bg-navy-100 text-navy-800 font-semibold text-[11px]">
                        {lang === "ar" ? livePhase.ar : livePhase.en}
                      </span>
                    </>
                  ) : null}
                  {(liveWires.upper || liveWires.lower) && perms.canSection("sessions") ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        className="font-mono px-2 py-0.5 rounded bg-accent-50 border border-accent-200 text-accent-900 text-[11px]"
                        dir="ltr"
                      >
                        U: {liveWires.upper || "—"} / L: {liveWires.lower || "—"}
                      </span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <span>{orthoCoreDraft.assignedDoctor}</span>
                  {completeness.missingCount > 0 && perms.canSection("exam") ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-amber-800 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                        <span>
                          {completeness.missingCount} {tr(lang, "سجلات ناقصة", "missing items")}
                        </span>
                      </span>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Exact OrthoCore Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {needsExtendedWorkspace && !isBlindOnly && liveCases.length > 0 ? (
                <label className="inline-flex items-center gap-1.5 text-xs text-navy-700">
                  <span className="font-semibold">{tr(lang, "الحالة:", "Case:")}</span>
                  <select
                    data-testid="ortho-case-switcher"
                    value={liveCase?.id ?? 0}
                    disabled={loadingWorkspace || savingState === "saving" || savingState === "error"}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isInteger(v) && v >= 0 && canLeavePane()) {
                        invalidateWorkspaceRead();
                        setLoadingWorkspace(true);
                        setSelected3DUrl(undefined);
                        setSelectedDicomUrl(undefined);
                        setSelectedCaseId(v);
                      }
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-navy-900"
                  >
                    <option value={0}>{tr(lang, "ملف التقويم غير المرتبط بحالة", "Unassigned orthodontic intake")}</option>
                    {liveCases.map((c) => (
                      <option key={c.id} value={c.id}>
                        #{c.id} · {c.status === "active" ? tr(lang, "نشطة", "Active") : tr(lang, "سابقة", "Previous")}
                        {c.startDate ? ` (${c.startDate})` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {!isBlindOnly ? (
                <span className="text-xs text-navy-500 font-mono">
                  {savingState === "saving"
                    ? tr(lang, "جاري الحفظ التلقائي...", "Autosaving...")
                    : savingState === "saved"
                      ? tr(lang, "تم الحفظ", "Saved")
                      : savingState === "error"
                        ? tr(lang, "تعذر الحفظ", "Save error")
                        : ""}
                </span>
              ) : null}

              <button
                type="button"
                onClick={() => setLang((prev) => (prev === "ar" ? "en" : "ar"))}
                className="px-2.5 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-navy-800 rounded-lg"
                title="تبديل لغة واجهة وحدة التقويم"
              >
                {lang === "ar" ? "EN" : "عربي"}
              </button>

              {!isBlindOnly && perms.can("reports.print") && perms.canSection("reports") && activeTab !== "reports" ? (
                <button
                  type="button"
                  onClick={() => { if (canLeavePane()) setActiveTab("reports"); }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 text-navy-900 rounded-lg whitespace-nowrap shrink-0"
                >
                  <Printer className="w-3.5 h-3.5 text-teal-700" />
                  <span>{tr(lang, "التقارير والطباعة", "Reports & Print")}</span>
                </button>
              ) : null}

              {needsExtendedWorkspace && activeTab !== "analysis" && !isBlindOnly && canEdit && !readOnlyForm ? (
                <button
                  type="button"
                  disabled={loadingWorkspace || Boolean(workspaceReadError) || !workspaceMatchesCase || sendingWorkspace}
                  onClick={() => void persistWorkspace(latestRecordRef.current, canQueueFormEdits)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-brand-orange hover:bg-accent-600 text-white rounded-lg whitespace-nowrap shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{tr(lang, "حفظ الآن", "Save Now")}</span>
                </button>
              ) : null}
            </div>
          </div>

          {saveError ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
              {saveError}
            </div>
          ) : null}

          {/* Exact OrthoCore 10 Interconnected Tabs */}
          <nav
            aria-label="أقسام وحدة تقويم الأسنان"
            className="flex flex-wrap items-center gap-1 pb-1 border-t border-navy-100 pt-3"
          >
            {visibleTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={activeTab === t.id}
                disabled={t.id !== activeTab && (savingState === "saving" || savingState === "error")}
                onClick={() => { if (t.id !== activeTab && canLeavePane()) setActiveTab(t.id); }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === t.id
                    ? "bg-navy-900 text-white"
                    : "text-navy-600 hover:bg-navy-50 hover:text-navy-900"
                }`}
              >
                {lang === "ar" ? t.ar : t.en}
              </button>
            ))}
          </nav>
        </div>

        {governanceCaseId !== null && !isBlindOnly ? (
          <Ortho0097GovernanceBar
            key={`ortho-0097-${governanceCaseId}`}
            caseId={governanceCaseId}
            hideCephReview={cephDrafts.length > 0}
          />
        ) : null}

        {/* Active Tab Content */}
        {workspaceReadError && activeTab !== "sessions" ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm">
            {workspaceReadError}{" "}
            <button type="button" className="underline" onClick={() => void loadWorkspaceAndLiveContext()}>إعادة المحاولة</button>
          </div>
        ) : (loadingWorkspace || !workspaceMatchesCase) && activeTab !== "sessions" ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
            جارٍ تحميل مساحة عمل التقويم…
          </div>
        ) : (
          <fieldset key={activeTab === "sessions" ? "sessions" : liveCase?.id ?? "intake"} disabled={readOnlyForm || (sendingWorkspace && !allowInputWhileSending && activeTab !== "sessions")} className="min-w-0">
            {activeTab === "overview" && perms.canSection("overview") && (
              <OverviewTab
                nativeCase={Boolean(liveCase)}
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {activeTab === "questionnaire" && perms.canSection("medical_history") && (
              <QuestionnaireTab
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                actorName={actorName}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {activeTab === "exam" && perms.canSection("exam") && (
              <ExamTab
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                actorName={actorName}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {documentsUnavailable && (activeTab === "media" || activeTab === "reports" || activeTab === "analysis") && (
              <div role="status" className="mb-2 text-xs text-slate-700">
                {tr(lang, "تعذّر تحميل مستندات المريض.", "Patient documents could not be loaded.")}{" "}
                <button type="button" className="underline" onClick={() => setDocumentsVersion(version => version + 1)}>
                  {tr(lang, "إعادة المحاولة", "Retry")}
                </button>
              </div>
            )}
            {activeTab === "media" && perms.canSection("media") && (
              <MediaTab
                key={liveCase?.id ?? "intake"}
                patientId={patientId}
                canUploadPhotos={perms.can("photos.upload")}
                canEditPhotos={perms.can("photos.edit")}
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                activeCaseId={liveCase?.id ?? null}
                previousCasesMedia={previousCasesMedia}
                unlinkedPatientDocs={unlinkedPatientDocs}
                scannerFor={scannerFor}
                onChange={handleOrthoCoreUpdate}
                onAppearanceSaved={() => setDocumentsVersion(version => version + 1)}
                onDocumentLinked={() => {
                  setDocumentsVersion(version => version + 1);
                  notifyPatientDocumentsChanged({ patientId, reason: "classify" });
                }}
              />
            )}

            {activeTab === "analysis" && (
              <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-2 text-xs shadow-sm" role="navigation" aria-label="أقسام القياسات والتحليلات">
                {(
                  [
                    ["all", "الكل", "All Studios"],
                    ["cast", "القياسات اليدوية والنماذج (دائم / مختلط)", "Manual Model, Bolton & Casts"],
                    ["ceph", "رسم السيفالومتري", "Ceph Tracing Studio"],
                    ["facial", "تحليل الصور (8 مناظر)", "Photo Analysis (8 Views)"],
                    ["models3d", "النماذج 3D (STL/OBJ)", "3D Models (STL/OBJ)"],
                    ["cbct", "الأشعة المقطعية CBCT", "CBCT / DICOM"],
                    ["compare", "مقارنة المراحل والسجل", "Compare & Studies Log"],
                    ["archive", "أرشيف الدراسات", "Studies Archive"],
                  ] as const
                ).map(([secId, ar, en]) => (
                  <button
                    key={secId}
                    type="button"
                    aria-pressed={analysisSection === secId}
                    onClick={() => { if (secId !== analysisSection && canLeavePane()) setAnalysisSection(secId); }}
                    className={`rounded-lg px-2.5 py-1.5 font-semibold transition-colors ${
                      analysisSection === secId
                        ? "bg-navy-900 text-white shadow-sm"
                        : "bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {lang === "ar" ? ar : en}
                  </button>
                ))}
              </div>
            )}

            {activeTab === "analysis" && (analysisSection === "all" || analysisSection === "ceph") && perms.canSection("ceph") && canViewPhotos && !documentsUnavailable && (
              <div className="mb-4 space-y-4">
                <MiniCephAnalysis key={`ceph-editor:${patientId}:${liveCase?.id ?? "intake"}`} documents={cephDocuments} traces={cephDrafts}
                  canDraw={perms.can("measurements.perform") && perms.can("records.edit")}
                  onSave={saveCephDraft} onReview={perms.can("ceph.approve") ? reviewCephTrace : undefined} registerGuard={registerAnalysisPaneGuard} />
              </div>
            )}

            {activeTab === "analysis" && analysisSection === "compare" && (
              <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 space-y-4 shadow-sm" aria-label="لوحة مقارنة التحليلات والمراحل">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                    <Table className="w-4 h-4 text-teal-700" />
                    <span>{tr(lang, "مقارنة التحليلات المحفوظة عبر المراحل وسجل الدراسات التشخيصية", "Longitudinal Analyses Comparison & Diagnostic Studies Log")}</span>
                  </h3>
                  <span className="text-xs font-mono text-slate-500">
                    {tr(
                      lang,
                      `إجمالي المسودات: ${cephDrafts.length + frontalDrafts.length + facialDrafts.length + castDrafts.length}`,
                      `Total saved drafts: ${cephDrafts.length + frontalDrafts.length + facialDrafts.length + castDrafts.length}`,
                    )}
                  </span>
                </div>

                {cephDrafts.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-bold text-slate-800">{tr(lang, "مقارنة السيفالومتري عبر المراحل والإصدارات", "Cephalometric Measurements Across Stages & Versions")}</h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-collapse border border-slate-200 rounded-lg overflow-hidden">
                        <thead>
                          <tr className="bg-slate-100 text-slate-700">
                            <th className="p-2 text-start border border-slate-200">{tr(lang, "المعيار", "Metric")}</th>
                            {cephDrafts.slice(0, 6).map((d) => (
                              <th key={d.id} className="p-2 text-center font-mono border border-slate-200">
                                {d.stage} (v{d.version})
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {(["SNA", "SNB", "ANB", "FMA", "SN_GOGN", "U1_SN", "IMPA", "INTERINCISAL", "WITS_MM"] as const).map((metricKey) => {
                            const vals = cephDrafts.slice(0, 6).map((d) => {
                              const doc = cephDocuments.find((c) => c.documentId === d.documentId && c.stage === d.stage);
                              if (!doc) return null;
                              const res = compileMiniCephTrace({ patientId, caseId: doc.caseId }, doc, {
                                documentId: doc.documentId, stage: doc.stage, system: "all", landmarks: d.landmarks, calibration: d.calibration,
                              });
                              return res.ok ? res.metrics.find((m) => m.key === metricKey)?.value ?? null : null;
                            });
                            if (!vals.some((v) => v !== null)) return null;
                            return (
                              <tr key={metricKey}>
                                <td className="p-2 font-mono font-semibold border border-slate-200">{metricKey}</td>
                                {vals.map((val, idx) => (
                                  <td key={idx} className="p-2 text-center font-mono border border-slate-200" dir="ltr">
                                    {val ?? "—"}
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-800">{tr(lang, "سجل جميع الدراسات التشخيصية المحفوظة لهذه الحالة", "All Saved Diagnostic Studies for This Case")}</h4>
                  {cephDrafts.length + frontalDrafts.length + facialDrafts.length + castDrafts.length === 0 ? (
                    <p className="text-xs text-slate-500 rounded-lg border border-dashed border-slate-200 p-3">
                      {tr(lang, "لا توجد دراسات محفوظة لهذه الحالة بعد. ابدأ من السيفالو أو تحليل الصور أو قياسات القوالب.", "No saved studies for this case yet.")}
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                      {cephDrafts.map((d) => (
                        <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-xs">
                          <div>
                            <span className="font-bold text-slate-900">{tr(lang, "تحليل سيفالومتري", "Cephalometric Trace")}</span>{" "}
                            <span className="rounded bg-sky-100 px-1.5 py-0.5 font-mono text-[11px] text-sky-900">{d.stage} · v{d.version}</span>{" "}
                            <span className="text-slate-500">({Object.keys(d.landmarks).length} {tr(lang, "معلم", "landmarks")})</span>
                          </div>
                          <button type="button" onClick={() => setAnalysisSection("ceph")} className="rounded border border-slate-300 px-2 py-1 font-semibold hover:bg-slate-50">
                            {tr(lang, "فتح في السيفالو", "Open in Ceph")}
                          </button>
                        </div>
                      ))}
                      {frontalDrafts.map((d, idx) => (
                        <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-xs">
                          <div>
                            <span className="font-bold text-slate-900">{tr(lang, "تحليل الوجه الأمامي", "Frontal Photo Analysis")}</span>{" "}
                            <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[11px] text-indigo-900">{d.stage} · #{frontalDrafts.length - idx}</span>{" "}
                            <span className="text-slate-500">{d.createdAt.slice(0, 10)}</span>
                          </div>
                          <button type="button" onClick={() => setAnalysisSection("facial")} className="rounded border border-slate-300 px-2 py-1 font-semibold hover:bg-slate-50">
                            {tr(lang, "فتح في تحليل الصور", "Open in Photos")}
                          </button>
                        </div>
                      ))}
                      {facialDrafts.map((d) => (
                        <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-xs">
                          <div>
                            <span className="font-bold text-slate-900">{tr(lang, "تحليل صور خارج/داخل الفم", "Extra/Intraoral Photo Analysis")}</span>{" "}
                            <span className="rounded bg-teal-100 px-1.5 py-0.5 font-mono text-[11px] text-teal-900">{d.view} · {d.stage} · v{d.version}</span>{" "}
                            <span className="text-slate-500">{d.createdAt.slice(0, 10)}</span>
                          </div>
                          <button type="button" onClick={() => setAnalysisSection("facial")} className="rounded border border-slate-300 px-2 py-1 font-semibold hover:bg-slate-50">
                            {tr(lang, "فتح في تحليل الصور", "Open in Photos")}
                          </button>
                        </div>
                      ))}
                      {castDrafts.map((d) => (
                        <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-xs">
                          <div>
                            <span className="font-bold text-slate-900">{tr(lang, "تحليل القوالب وبولتون والمسافة", "Cast, Bolton & Space Analysis")}</span>{" "}
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">{d.input.stage}</span>{" "}
                            <span className="text-slate-500">{d.createdAt.slice(0, 10)}</span>
                          </div>
                          <button type="button" onClick={() => setAnalysisSection("cast")} className="rounded border border-slate-300 px-2 py-1 font-semibold hover:bg-slate-50">
                            {tr(lang, "فتح في القوالب", "Open in Casts")}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === "analysis" && (analysisSection === "all" || analysisSection === "archive") && perms.canSection("ceph") && canViewPhotos && (
              <div className="mb-4 space-y-3">
                {workspaceMatchesCase && (cephDrafts.length > 0 || frontalDrafts.length > 0 || facialDrafts.length > 0 || castDrafts.length > 0) && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs space-y-2" aria-label="ملخص أرشيف مسودات الحالة">
                    <p className="font-bold text-slate-900">
                      {tr(lang, "أرشيف دراسات ومسودات الحالة الحالية", "Current Case Saved Studies Summary")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
                        {tr(lang, `سيفالو: ${cephDrafts.length}`, `Ceph: ${cephDrafts.length}`)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
                        {tr(lang, `وجه أمامي: ${frontalDrafts.length}`, `Frontal: ${frontalDrafts.length}`)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
                        {tr(lang, `صور خارج وداخل الفم: ${facialDrafts.length}`, `Extra/Intraoral Photos: ${facialDrafts.length}`)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
                        {tr(lang, `المسافة وبولتون: ${castDrafts.length}`, `Cast/Bolton: ${castDrafts.length}`)}
                      </span>
                    </div>
                  </div>
                )}
                <MiniCephArchive key={`ceph-archive:${patientId}:${liveCase?.id ?? "intake"}`} patientId={patientId}
                  caseId={liveCase?.id ?? null} />
              </div>
            )}

            {activeTab === "analysis" && (analysisSection === "all" || analysisSection === "cast") && liveCase && perms.can("records.read") && perms.canSection("cast_drafts") && (
              <div className="mb-4 space-y-4">
                <MiniCastAnalysis key={`cast-measurements:${patientId}:${liveCase.id}`} stage={castStage}
                  recordedStageLabel={orthoCoreDraft.clinicalExam.intraoral.dentitionStage.value}
                  drafts={castDrafts} canEdit={perms.can("cast_drafts.edit")} onSave={saveCastDraft}
                  registerGuard={registerCastPaneGuard} scannerToothWidths={scannerToothWidths}
                  scannerSource={activeModel && activeScanner?.drafts[0]
                    ? `${activeModel.title} · ${activeModel.id} · ${activeScanner.drafts[0].stage} · v${activeScanner.drafts[0].version}`
                    : undefined}
                  onSelectStage={handleSelectDentitionStage} />
                <MiniManualCephPanel
                  key={`manual-ceph:${patientId}:${liveCase.id}`}
                  lang={lang}
                  canEdit={perms.can("measurements.perform") && perms.can("records.edit")}
                  initialMetrics={
                    Array.isArray(record.orthoCoreCase?.analyses)
                      ? (record.orthoCoreCase.analyses.find((a) => a?.analysisType === "cephalometric")?.metrics ?? [])
                      : []
                  }
                  onSaveSummary={(summaryBlock) => {
                    const prev = orthoCoreDraft.diagnosis.objectiveFindingsSummary?.trim() || "";
                    handleOrthoCoreUpdate(
                      {
                        ...orthoCoreDraft,
                        diagnosis: {
                          ...orthoCoreDraft.diagnosis,
                          objectiveFindingsSummary: prev ? `${prev}\n\n${summaryBlock}` : summaryBlock,
                        },
                      },
                      { ar: "حفظ قيم السيفالومتري اليدوية ضمن الموجودات الموضوعية للتشخيص", en: "Saved manual cephalometric summary to objective findings" },
                    );
                  }}
                />
              </div>
            )}

            {activeTab === "analysis" && (analysisSection === "all" || analysisSection === "facial") && liveCase && workspaceMatchesCase && canViewPhotos &&
              perms.canSection("frontal_drafts") && !documentsUnavailable && (
              <div className="mb-4 space-y-4">
                <MiniFrontalAnalysis key={`frontal-measurements:${patientId}:${liveCase.id}`} photos={frontalPhotos} drafts={frontalDrafts}
                  canEdit={perms.can("measurements.perform") && perms.can("records.edit")} onSave={saveFrontalDraft}
                  registerGuard={registerFrontalPaneGuard} />
                <MiniFacialPhotoAnalysis key={`facial-measurements:${patientId}:${liveCase.id}`} photos={facialPhotos} drafts={facialDrafts}
                  canEdit={perms.can("measurements.perform") && perms.can("records.edit")} onSave={saveFacialDraft}
                  registerGuard={registerFacialPaneGuard} />
              </div>
            )}

            {activeTab === "analysis" && (analysisSection === "all" || analysisSection === "models3d") && perms.canSection("media") && canViewPhotos && (
              <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 space-y-3 shadow-sm">
                {(() => {
                  const stlDocs = models;
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-sm text-slate-900 inline-flex items-center gap-2">
                          <FileBox className="w-4 h-4 text-teal-700" />
                          {tr(lang, "استوديو النماذج ثلاثية الأبعاد (STL / OBJ) والقياس الرقمي", "3D Dental Models (STL / OBJ) & Digital Caliper Studio")}
                        </span>
                        {stlDocs.length > 0 && (
                          <select
                            value={activeModel?.originalUrl}
                            onChange={(e) => setSelected3DUrl(e.target.value)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                          >
                            {stlDocs.map((d) => (
                              <option key={d.id} value={d.originalUrl}>{d.title}</option>
                            ))}
                          </select>
                        )}
                      </div>
                      {activeScanner && activeModel && orthoCoreDraft.diagnosis.objectiveFindingsSummary?.split("\n")
                        .filter(line => line.startsWith("[3D " + activeModel.id + " · "))
                        .map((line, i) => <p key={i} dir="auto" className="text-xs" data-testid="scanner-summary">{line}</p>)}
                      <Model3DViewer
                        key={`embedded-3d:${liveCase?.id ?? "intake"}:${activeModel?.originalUrl ?? "local"}`}
                        open
                        embedded
                        lang={lang}
                        initialUrl={activeModel?.originalUrl}
                        title={activeModel?.title}
                        scanner={activeScanner}
                      />
                    </>
                  );
                })()}
              </div>
            )}

            {activeTab === "analysis" && (analysisSection === "all" || analysisSection === "cbct") && perms.canSection("media") && canViewPhotos && (
              <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 space-y-3 shadow-sm">
                {(() => {
                  const dcmDocs = dicoms;
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-sm text-slate-900 inline-flex items-center gap-2">
                          <Scan className="w-4 h-4 text-teal-700" />
                          {tr(lang, "استوديو الأشعة المقطعية ثلاثية الأبعاد (CBCT / DICOM MPR)", "CBCT / DICOM 3-Plane MPR & MIP Studio")}
                        </span>
                        {dcmDocs.length > 0 && (
                          <select
                            value={activeDicom?.originalUrl}
                            onChange={(e) => setSelectedDicomUrl(e.target.value)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                          >
                            {dcmDocs.map((d) => (
                              <option key={d.id} value={d.originalUrl}>{d.title}</option>
                            ))}
                          </select>
                        )}
                      </div>
                      <CbctStudio
                        key={`embedded-cbct:${liveCase?.id ?? "intake"}:${activeDicom?.originalUrl ?? "local"}`}
                        patient={orthoCoreDraft}
                        lang={lang}
                        role={orthoRole}
                        actorName={actorName}
                        stage={liveDocs.some(d => activeDicom?.id === `doc-${d.id}` && d.photoStage) ? activeDicom?.stage : undefined}
                        initialUrl={activeDicom?.originalUrl}
                        onChange={handleOrthoCoreUpdate}
                      />
                    </>
                  );
                })()}
              </div>
            )}

            {activeTab === "diagnosis" && perms.canSection("diagnosis") && (
              <DiagnosisTab
                approvalAllowed={perms.can("diagnosis.approve")}
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                actorName={actorName}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {activeTab === "plan" && perms.canSection("plan") && (
              <PlanTab
                approvalAllowed={perms.can("plan.approve")}
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                actorName={actorName}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {/* Tab 8: Native AQLAN Daily Tightening Workflow + Package 2 Live Camera + Follow-up Doctor */}
            {activeTab === "sessions" && (perms.loading || perms.canSection("sessions") || perms.can("records.read") || isBlindOnly) && (
              <PatientOrtho
                patientId={patientId}
                pendingAssessments={pendingAssessments}
                context={liveCase && (requestedCaseId !== null || context?.pillar === "diagnostics") ? { ...context, orthoCaseId: liveCase.id } : context}
                onContextChange={onContextChange}
                onClinicalChange={() => {
                  onClinicalChange?.();
                  if (needsExtendedWorkspace) void loadWorkspaceAndLiveContext();
                }}
                onNavigationGuardChange={registerNativePaneGuard}
                onOpenTreatmentEntry={onOpenTreatmentEntry}
                onOpenAccount={onOpenAccount}
              />
            )}

            {activeTab === "retention" && perms.canSection("retention") && (
              <RetentionTab
                patient={orthoCoreDraft}
                lang={lang}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {activeTab === "reports" && perms.canSection("reports") && (
              <ReportsTab
                revision={record.revision}
                saveConfirmed={savingState === "saved"}
                key={liveCase?.id ?? "intake"}
                patientId={patientId}
                orthoCaseId={liveCase?.id ?? null}
                media={orthoCoreDraft.media}
                lang={lang}
                canPrint={perms.can("reports.print")}
                canExport={perms.can("reports.export")}
                patient={orthoCoreDraft}
                actorName={actorName}
                canEdit={canEdit}
                onChange={handleOrthoCoreUpdate}
              />
            )}
          </fieldset>
        )}
      </div>

    </div>
  );
}
