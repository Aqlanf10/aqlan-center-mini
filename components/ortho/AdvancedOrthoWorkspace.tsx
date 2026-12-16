"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Save, ShieldAlert } from "lucide-react";
import type { AssessmentCase } from "@/lib/patient-workflow-cases";
import { PatientOrtho } from "@/components/PatientOrtho";
import type { ClinicalNavigationContext } from "@/lib/patient-navigation";
import {
  createDefaultOrthoWorkspace,
  type OrthoWorkspaceRecord,
  type OrthoWorkspaceTabId,
} from "@/lib/ortho-workspace-types";
import { useOrthoPermissions } from "./useOrthoPermissions";
import { useSession } from "@/components/SessionProvider";
import { MiniCephAnalysis, type MiniCephInput, type MiniCephSavedTrace } from "./MiniCephAnalysis";
import { MiniCephArchive } from "./MiniCephArchive";
import { verifyMiniCephRaster, compileMiniCephTrace } from "@/lib/mini-ortho-ceph-trace";
import { MiniCastAnalysis } from "./MiniCastAnalysis";
import { MiniFrontalAnalysis, type FrontalInput } from "./MiniFrontalAnalysis";
import { verifyMiniFrontalRaster } from "@/lib/mini-ortho-frontal-trace";
import type { SavedMiniFrontalDraft } from "@/lib/mini-ortho-frontal-draft";
import { recordedMiniCastStage } from "@/lib/mini-ortho-cast-input";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import type { MiniCephDraft } from "@/lib/mini-ortho-ceph-draft";

// Exact OrthoCore UI & Clinical Studios (ported cleanly over AQLAN PostgreSQL & Auth)
import type { Language, PatientCase, UserRole } from "./orthocore/types/ortho";
import { STAGE_LABELS, tr } from "./orthocore/i18n/translations";
import { getCaseCompleteness } from "./orthocore/utils/orthoMath";
import { getPatientCurrentWires, inferOrthoPhase, ORTHO_PHASES } from "./orthocore/data/orthoCatalog";
import {
  applyOrthoCoreCaseToWorkspace,
  buildOrthoCorePatientCase,
  buildPreviousCasesMedia,
  type LiveOrthoCaseSummary,
  type LivePatientDocument,
} from "./orthocore/utils/caseAdapter";
import { OverviewTab } from "./orthocore/components/tabs/OverviewTab";
import { QuestionnaireTab } from "./orthocore/components/tabs/QuestionnaireTab";
import { ExamTab } from "./orthocore/components/tabs/ExamTab";
import { MediaTab } from "./orthocore/components/tabs/MediaTab";
import { DiagnosisTab } from "./orthocore/components/tabs/DiagnosisTab";
import { PlanTab } from "./orthocore/components/tabs/PlanTab";
import { RetentionTab } from "./orthocore/components/tabs/RetentionTab";
import { ReportsTab } from "./orthocore/components/tabs/ReportsTab";

import { canLeaveMiniOrthoPane, MINI_ORTHO_TABS } from "@/lib/mini-unified-ortho-navigation";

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
  const nativePaneGuard = useRef<(() => boolean) | null>(null);
  const analysisPaneGuard = useRef<(() => boolean) | null>(null);
  const castPaneGuard = useRef<(() => boolean) | null>(null);
  const frontalPaneGuard = useRef<(() => boolean) | null>(null);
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
  const [loadedTicket, setLoadedTicket] = useState(0);
  const [sendingWorkspace, setSendingWorkspace] = useState(false);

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
    const ticket = ++loadTicket.current;
    if (!needsExtendedWorkspace || permissionsLoading) return;
    if (!canReadWorkspace) {
      setLoadingWorkspace(false);
      return;
    }
    if (autosaveTimer.current || saveInFlight.current) return;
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

  const persistWorkspace = useCallback(async (next: OrthoWorkspaceRecord) => {
    if (saveInFlight.current || next.patientId !== patientId) return;
    if (autosaveTimer.current) { clearTimeout(autosaveTimer.current); autosaveTimer.current = null; }
    saveInFlight.current = true;
    setSendingWorkspace(true);
    setSavingState("saving");
    setSaveError(null);
    const scope = next.orthoCaseId;
    const search = scope === null ? "" : `?orthoCaseId=${scope}`;
    try {
      const res = await fetch(`/api/ortho/workspace/${patientId}${search}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspace: next, expectedRevision: next.revision }),
      });
      const data = await res.json().catch(() => null) as { workspace?: OrthoWorkspaceRecord; message?: string } | null;
      if (!res.ok) throw new Error(data?.message ?? "تعذّر حفظ بيانات وحدة التقويم.");
      if (!data?.workspace || data.workspace.patientId !== patientId || data.workspace.orthoCaseId !== scope) {
        throw new Error("لا تتطابق نتيجة الحفظ مع الحالة المختارة.");
      }
      if (latestRecordRef.current.patientId !== patientId || latestRecordRef.current.orthoCaseId !== scope) return;
      setRecord(data.workspace);
      latestRecordRef.current = data.workspace;
      setSavingState("saved");
    } catch (error) {
      setSavingState("error");
      setSaveError(error instanceof Error ? error.message : "تعذّر الاتصال بالخادم لحفظ ملف التقويم.");
    } finally {
      saveInFlight.current = false;
      setSendingWorkspace(false);
    }
  }, [patientId]);

  useEffect(() => {
    return () => { if (autosaveTimer.current) clearTimeout(autosaveTimer.current); };
  }, []);

  const canLeavePane = useCallback(() => canLeaveMiniOrthoPane(
    activeTab === "sessions" ? nativePaneGuard.current : activeTab === "analysis"
      ? () => (analysisPaneGuard.current?.() ?? true) && (castPaneGuard.current?.() ?? true) && (frontalPaneGuard.current?.() ?? true) : null,
    !!autosaveTimer.current, saveInFlight.current, savingState === "error",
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
        entry.analysisType !== "cephalometric" || typeof entry.version !== "number") return [];
      const doc = cephDocuments.find(candidate => entry.linkedMediaId === `doc-${candidate.documentId}` &&
        entry.stage === candidate.stage && entry.rasterWidth === candidate.width && entry.rasterHeight === candidate.height);
      if (!doc) return [];
      const parsed = compileMiniCephTrace({ patientId, caseId: doc.caseId }, doc, {
        documentId: doc.documentId, stage: doc.stage, system: entry.analysisSystem,
        landmarks: entry.landmarks, calibration: entry.calibrationPoints,
      });
      return parsed.ok ? [{ id: entry.id, version: entry.version, documentId: doc.documentId, stage: doc.stage,
        system: parsed.system, landmarks: parsed.landmarks, calibration: parsed.calibration }] : [];
    });
  }, [record.orthoCoreCase?.analyses, cephDocuments, patientId, workspaceMatchesCase]);

  const saveCephDraft = useCallback(async (trace: MiniCephInput) => {
    const current = latestRecordRef.current;
    if (unresolvedMeasurementSave.current) throw new Error("أعد فتح الحالة للتأكد من نتيجة الحفظ السابق قبل محاولة أخرى.");
    if (loadTicket.current !== loadedTicket || current.patientId !== patientId || current.orthoCaseId === null ||
      !cephDocuments.some(doc => doc.caseId === current.orthoCaseId && doc.documentId === trace.documentId && doc.stage === trace.stage) ||
      !perms.can("measurements.perform") || saveInFlight.current || autosaveTimer.current) {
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
        !perms.can("cast_drafts.edit") || !perms.canSection("cast_drafts") || saveInFlight.current || autosaveTimer.current) {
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
        saveInFlight.current || autosaveTimer.current) {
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

  const handleOrthoCoreUpdate = useCallback(
    (nextCase: PatientCase, timelineMsg?: { ar: string; en: string }) => {
      if (loadingWorkspace || workspaceReadError || !workspaceMatchesCase || loadedTicket !== loadTicket.current || saveInFlight.current) return;
      if (!perms.can("records.edit") && !perms.can("records.create")) return;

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

      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
      setSavingState("saving");
      autosaveTimer.current = setTimeout(() => {
        autosaveTimer.current = null;
        void persistWorkspace(updatedRecord);
      }, 750);
    },
    [perms, actorName, orthoRole, activeTab, persistWorkspace, loadingWorkspace, workspaceReadError, workspaceMatchesCase, loadedTicket, orthoCoreDraft],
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
  const canEdit = perms.can("records.edit") || perms.can("records.create");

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

              {needsExtendedWorkspace && activeTab !== "analysis" && !isBlindOnly && canEdit ? (
                <button
                  type="button"
                  disabled={loadingWorkspace || Boolean(workspaceReadError) || !workspaceMatchesCase}
                  onClick={() => void persistWorkspace(latestRecordRef.current)}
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
          <fieldset key={activeTab === "sessions" ? "sessions" : liveCase?.id ?? "intake"} disabled={sendingWorkspace && activeTab !== "sessions"} className="min-w-0">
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
                onChange={handleOrthoCoreUpdate}
                onAppearanceSaved={() => setDocumentsVersion(version => version + 1)}
              />
            )}

            {activeTab === "analysis" && perms.canSection("ceph") && canViewPhotos && !documentsUnavailable && (
              <div className="space-y-4">
                <MiniCephAnalysis key={`ceph-editor:${patientId}:${liveCase?.id ?? "intake"}`} documents={cephDocuments} traces={cephDrafts}
                  canDraw={perms.can("measurements.perform") && perms.can("records.edit")}
                  onSave={saveCephDraft} registerGuard={registerAnalysisPaneGuard} />
              </div>
            )}

            {activeTab === "analysis" && perms.canSection("ceph") && canViewPhotos && (
              <MiniCephArchive key={`ceph-archive:${patientId}:${liveCase?.id ?? "intake"}`} patientId={patientId}
                caseId={liveCase?.id ?? null} />
            )}

            {activeTab === "analysis" && liveCase && perms.can("records.read") && perms.canSection("cast_drafts") && (
              <MiniCastAnalysis key={`cast-measurements:${patientId}:${liveCase.id}:${castStage ?? "unset"}`} stage={castStage}
                drafts={castDrafts} canEdit={perms.can("cast_drafts.edit")} onSave={saveCastDraft}
                registerGuard={registerCastPaneGuard} />
            )}

            {activeTab === "analysis" && liveCase && workspaceMatchesCase && canViewPhotos &&
              perms.canSection("frontal_drafts") && !documentsUnavailable && (
              <MiniFrontalAnalysis key={`frontal-measurements:${patientId}:${liveCase.id}`} photos={frontalPhotos} drafts={frontalDrafts}
                canEdit={perms.can("measurements.perform") && perms.can("records.edit")} onSave={saveFrontalDraft}
                registerGuard={registerFrontalPaneGuard} />
            )}

            {activeTab === "diagnosis" && perms.canSection("diagnosis") && (
              <DiagnosisTab
                patient={orthoCoreDraft}
                lang={lang}
                role={orthoRole}
                actorName={actorName}
                onChange={handleOrthoCoreUpdate}
              />
            )}

            {activeTab === "plan" && perms.canSection("plan") && (
              <PlanTab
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
              <ReportsTab key={liveCase?.id ?? "intake"} patientId={patientId} orthoCaseId={liveCase?.id ?? null}
                media={orthoCoreDraft.media} lang={lang} canPrint={perms.can("reports.print")} canExport={perms.can("reports.export")}
              />
            )}
          </fieldset>
        )}
      </div>

    </div>
  );
}
