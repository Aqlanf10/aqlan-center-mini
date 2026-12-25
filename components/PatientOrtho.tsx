"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { caseSiteScope } from "@/lib/invoice-clinical-linkage";
import type { AssessmentCase } from "@/lib/patient-workflow-cases";
import { isClinicalSignResult } from "@/lib/clinical-sign-result";
import { LegacyOnboardingChecklist } from "./LegacyOnboardingChecklist";
import { OrthoPackageLink } from "./OrthoPackageLink";
import { canViewMoney } from "@/lib/roles";
import TreatmentFinancialContext from "./TreatmentFinancialContext";
import type { ClinicalNavigationContext } from "@/lib/patient-navigation";
import {
  APPLIANCE_LABEL, ARCHES_LABEL, CASE_STATUS_LABEL, ELASTIC_LABEL, PHASE_HINT,
  PHASE_LABEL, PHASE_ORDER, RETAINER_LABEL, SLOT_LABEL,
  nextAdjustmentDate, usesArchwires, wiresFor,
  type Appliance, type Arches, type CaseStatus, type ElasticClass,
  type OrthoPhase, type RetainerType, type SlotSize,
} from "@/lib/ortho";
import {
  PHOTO_STAGE_LABEL, PHOTO_VIEW_LABEL, buildComparison, fullPhotoSetCheck, savedFullPhotoSetHistory,
  suggestPhotoStage, type PhotoStage, type PhotoView, type StagePhoto,
} from "@/lib/ortho-photos";
import {
  friendlyDateLong, friendlyTime, orthoSessionBookedText, toWhatsAppNumber,
} from "@/lib/reminders";
import { clinicDateString } from "@/lib/schedule";
import { ORTHO_RETURN_REVIEW_CODE, ORTHO_RETURN_REVIEW_MESSAGE } from "@/lib/ortho-adjustment-booking-contract";
import { useClinicName, useSetting } from "./SettingsProvider";
import { PatientCeph } from "./PatientCeph";
import { PatientDiagnosis } from "./PatientDiagnosis";
import { OrthoCaseAssessmentV2, type AssessmentLifetimeV2 } from "./OrthoCaseAssessmentV2";
import { OrthoTreatmentStrategy, type StrategyLifetime } from "./OrthoTreatmentStrategy";
import { makeAssessmentOwnerV2, type AssessmentOwnerV2 } from "@/lib/ortho-assessment-owner-v2";
import { WebCephRecordsGrid } from "./WebCephRecordsGrid";
import { TighteningCompareModal } from "./ortho/TighteningCompareModal";
import { OrthoFollowupCoveragePanel } from "./OrthoFollowupCoveragePanel";
import {
  ARCHWIRE_CATALOG,
  WIRE_ALLOY_LABELS,
  type WireAlloyGroup,
} from "./ortho/orthocore/data/orthoCatalog";
import {
  daysSinceDateIso,
  suggestNextArchwire,
  TIGHTENING_AUX_CHIPS,
  TIGHTENING_COOPERATION_CHIPS,
  TIGHTENING_GUIDED_PHOTO_SLOTS,
  TIGHTENING_SESSION_TEMPLATES,
} from "@/lib/ortho-tightening-studio";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import {
  LEGACY_FINANCIAL_HINT, LEGACY_FINANCIAL_LABEL, LEGACY_FINANCIAL_MODES, monthsBefore,
  type LegacyFinancialMode,
} from "@/lib/ortho-baseline";
import { useSession, type SessionInfo } from "./SessionProvider";

/**
 * كابينة تقويم الأسنان التخصصية (Orthodontic Specialty Cockpit).
 *
 * تجسد معمارية برمجيات التقويم العالمية الرائدة (Dolphin Imaging, WebCeph, OrthoTrac)
 * القائمة على أربعة أركان سريرية متكاملة للحالة:
 *
 * ١) الركن التشخيصي (Diagnostic Records & Imaging):
 *    - التحليل السيفالومتري ومخطط ويب سيف (T1 ما قبل العلاج، T2 أثناء التقدم، T3 بعد العلاج، T4 المتابعة)
 *    - التوثيق الصوري ومقارنة التطور (5 صور داخل الفم + 3 صور للوجه والبروفايل)
 *    - التحليل السريري للفكين والأسنان وتصنيف مالوكلوجن
 *
 * ٢) خطة العلاج والميكانيكا الحيوية (Prescription & Biomechanics):
 *    - نوع الجهاز (معدني، خزفي، شفاف، وظيفي)، حجم الشق (0.018 / 0.022)، فلسفة البراكيت
 *    - خطة القلع، الزريعات TADs، التوسيع، وملاحظات الإرساء
 *
 * ٣) مسار الجلسات وتتابع الأسلاك (Archwire Progression & Timeline):
 *    - شريط الأسلاك الفوري على الكرسي (Upper & Lower Wires)
 *    - محدد المراحل السريرية (Aligning -> Working -> Finishing -> Retention)
 *    - تسجيل الشدّة السريعة، اقتراح السلك، صنف المطاطات، والتقاط الصور الحية
 *    - إغلاق الحلقة: حجز الجلسة القادمة التلقائي والتذكير
 *
 * ٤) التثبيت والاستبقاء (Retention & Stability):
 *    - اختيار المثبت (Hawley, Essix, Bonded) وتاريخ التسليم ومواعيد الفحص الدوري
 *    - الإغلاق الآمن للحالة لمنع ارتداد الأسنان
 */

interface SessionPhoto {
  id: number;
  title: string;
  isImage: boolean;
  photoStage: string | null;
  photoView: string | null;
  takenOn: string | null;
}

interface Adjustment {
  id: number; visitId: number | null; visitSigned: boolean; doneOn: string; phase: OrthoPhase | null;
  upperWire: string | null; lowerWire: string | null; elastics: ElasticClass;
  elasticNote: string | null; done: string | null; nextWeeks: number;
  note: string | null; recordedBy: string;
  photos: SessionPhoto[];
}

interface OrthoCase {
  id: number; appliance: Appliance; arches: Arches; slot: SlotSize;
  bracketSystem: string | null; status: CaseStatus; phase: OrthoPhase;
  startDate: string; plannedMonths: number;
  upperWire: string | null; lowerWire: string | null; planId: number | null;
  retainer: RetainerType | null; retainerOn: string | null; note: string | null;
  closedAt: string | null; closedBy: string | null; closedNote: string | null;
  baselineKind: "legacy" | null; baselineRecordedAt: string | null; elastics: string | null;
  responsibleDoctorId?: number | null; responsibleDoctorName: string | null; legacyFinancialMode: LegacyFinancialMode | null;
  remainingObjectives: string | null;
  /** Absent on older payloads; explicit false means withheld, not an empty album. */
  photosVisible?: boolean;
  adjustments: Adjustment[];
  progress: {
    monthsElapsed: number; monthsPlanned: number; monthsRemaining: number;
    percent: number; overdue: boolean; adjustments: number;
    lastAdjustment: string | null; daysSinceLast: number | null;
  };
}

type OrthoPillar = "wires" | "diagnostics" | "prescription" | "retention";

const PILLAR_TABS: { key: OrthoPillar; label: string; icon: string }[] = [
  { key: "wires", label: "مسار الأسلاك والشدّات", icon: "⚡" },
  { key: "diagnostics", label: "السجلات والسيفالومتري", icon: "📐" },
  { key: "prescription", label: "خطة العلاج والميكانيكا", icon: "⚙️" },
  { key: "retention", label: "التثبيت والاستبقاء", icon: "🛡️" },
];

function monthsText(months: number): string {
  if (months < 1) return "أقل من شهر";
  const whole = Math.round(months);
  if (whole === 1) return "شهر";
  if (whole === 2) return "شهرين";
  if (whole <= 10) return `${whole} أشهر`;
  return `${whole} شهرًا`;
}

function daysText(days: number): string {
  if (days === 1) return "قبل يوم";
  if (days === 2) return "قبل يومين";
  if (days <= 10) return `قبل ${days} أيام`;
  return `قبل ${days} يومًا`;
}

interface QueuedPhoto {
  file: File;
  preview: string;
  view: PhotoView | "";
}

interface SavedAdjustment {
  adjustmentId: number;
  caseId: number;
  doneOn: string;
  nextWeeks: number;
  photosUploaded: number;
  /** (VISIT-FLOW-1) زيارة اليوم التي رُبطت بها الشدّة في الخادم، أو null. */
  visitId: number | null;
}

export const ORTHO_PARENT_READ_TIMEOUT_MS = 15_000;
type OrthoReadState = "loading" | "ready" | "error" | "denied";
type Draft = { values: Map<string, unknown>; edits: Map<string, unknown>; urls: Set<string>; active: boolean; busy: boolean; uncertain: boolean; dirty: boolean;
  strategyView: { readonly readVersion: number; subscribe(listener: () => void): () => void; notify(refresh?: boolean): void; clear(): void };
  settleField(name: string, value: unknown): void;
  activate: () => void; markUncertain: () => void; trackEdit: (name: string, previous: unknown, next: unknown) => void;
};
type Mutation = { draft: Draft; sequence: number; denial: number; active: boolean };
type OrthoOwner = {
  active: boolean; denied: boolean; clinical: boolean; contact: boolean; standalone: boolean;
  readSequence: number; mutationSequence: number; denialSequence: number;
  controller: AbortController | null; timer: ReturnType<typeof setTimeout> | null;
  cases: OrthoCase[]; drafts: Map<string, Draft>; mutations: Set<Mutation>;
  assessments: Map<number, AssessmentOwnerV2>;
  deny: () => void;
  activate: () => void; activateStandaloneDraft: (key: string, draft: Draft) => void; retire: () => void;
  bindDenial: (deny: () => void) => void; denyRead: () => void;
  beginRead: (controller: AbortController) => number;
  retireRead: () => void;
  setTimer: (timer: ReturnType<typeof setTimeout>) => void; clearTimer: () => void; releaseTimer: () => void;
  grantClinical: (cases: OrthoCase[]) => void; withdrawClinical: () => void; setContact: (granted: boolean) => void;
};
const OrthoOwnerContext = createContext<OrthoOwner | null>(null);
/** Mutable lifecycle storage owns its transitions; hooks only read it or call its methods. */
function makeOwner(standalone = false): OrthoOwner {
  const owner: OrthoOwner = { active: false, denied: false, clinical: standalone, contact: standalone, standalone,
    readSequence: 0, mutationSequence: 0, denialSequence: 0, controller: null, timer: null,
    cases: [], drafts: new Map(), assessments: new Map(), mutations: new Set(), deny: () => {},
    activate: () => { owner.active = true; },
    activateStandaloneDraft: (key, draft) => {
      owner.active = true; owner.clinical = true; owner.contact = true;
      draft.activate(); owner.drafts.set(key, draft);
    },
    retire: () => retireOwner(owner),
    bindDenial: (deny) => { owner.deny = deny; },
    denyRead: () => {
      owner.denied = true; owner.clinical = false; owner.contact = false;
      owner.denialSequence++; owner.controller?.abort(); owner.cases = [];
      for (const assessment of owner.assessments.values()) assessment.invalidateRead();
      owner.clearTimer();
      for (const operation of owner.mutations) {
        operation.active = false; operation.draft.markUncertain();
      }
    },
    beginRead: (controller) => {
      for (const assessment of owner.assessments.values()) assessment.invalidateRead();
      owner.controller?.abort();
      if (owner.timer !== null) clearTimeout(owner.timer);
      owner.controller = controller;
      const sequence = ++owner.readSequence;
      owner.denied = false; owner.clinical = false; owner.contact = false; owner.cases = [];
      return sequence;
    },
    retireRead: () => {
      for (const assessment of owner.assessments.values()) assessment.invalidateRead();
      owner.controller?.abort(); owner.readSequence++; owner.clearTimer();
      owner.clinical = false; owner.contact = false; owner.cases = [];
    },
    setTimer: (timer) => { owner.timer = timer; },
    clearTimer: () => { if (owner.timer !== null) { clearTimeout(owner.timer); owner.timer = null; } },
    releaseTimer: () => { owner.timer = null; },
    grantClinical: (cases) => { owner.cases = cases; owner.clinical = true; },
    withdrawClinical: () => { owner.clinical = false; owner.cases = []; },
    setContact: (granted) => { owner.contact = granted; },
  };
  return owner;
}
function sameDraftValue(before: unknown, after: unknown) {
  return Object.is(before, after) || (Array.isArray(before) && Array.isArray(after)
    && before.length === after.length && before.every((value, index) => Object.is(value, after[index])));
}
function makeDraft(): Draft {
  const strategyListeners = new Set<() => void>();
  let strategyReadVersion = 0;
  const draft: Draft = { values: new Map(), edits: new Map(), urls: new Set(), active: true, busy: false, uncertain: false, dirty: false,
    strategyView: {
      get readVersion() { return strategyReadVersion; },
      subscribe: (listener) => { strategyListeners.add(listener); return () => { strategyListeners.delete(listener); }; },
      notify: (refresh = false) => {
        if (refresh) strategyReadVersion++;
        for (const listener of [...strategyListeners]) listener();
      },
      clear: () => { strategyListeners.clear(); },
    },
    settleField: (name, value) => {
      draft.values.set(name, value); draft.edits.delete(name); draft.dirty = draft.edits.size > 0;
    },
    activate: () => { draft.active = true; },
    markUncertain: () => { draft.uncertain = true; },
    trackEdit: (name, previous, next) => {
      // Opening/closing the booking form changes presentation, not its data.
      if (name === "booking") return;
      const baseline = draft.edits.has(name) ? draft.edits.get(name) : previous;
      if (sameDraftValue(baseline, next)) draft.edits.delete(name);
      else draft.edits.set(name, baseline);
      draft.dirty = draft.edits.size > 0;
    },
  };
  return draft;
}
function makeViewLease() {
  let active = false;
  return { get active() { return active; }, activate: () => { active = true; }, retire: () => { active = false; } };
}
function draftFor(owner: OrthoOwner, key: string): Draft {
  let draft = owner.drafts.get(key);
  if (!draft) { draft = makeDraft(); owner.drafts.set(key, draft); }
  return draft;
}
function disposeDraft(owner: OrthoOwner, key: string) {
  const draft = owner.drafts.get(key);
  if (!draft) return;
  draft.active = false;
  for (const url of draft.urls) URL.revokeObjectURL(url);
  draft.urls.clear(); draft.values.clear(); draft.edits.clear(); draft.strategyView.clear(); owner.drafts.delete(key);
}
function retireOwner(owner: OrthoOwner) {
  owner.active = false; owner.clinical = false; owner.contact = false;
  owner.readSequence++; owner.denialSequence++; owner.controller?.abort(); owner.cases = [];
  if (owner.timer !== null) clearTimeout(owner.timer);
  for (const operation of owner.mutations) operation.active = false;
  for (const key of owner.drafts.keys()) disposeDraft(owner, key);
  for (const assessment of owner.assessments.values()) assessment.retire();
  owner.assessments.clear();
}
function sessionScope(session: SessionInfo | null) {
  return JSON.stringify(session ? [session.username, session.role, session.permissions ?? null, session.effectivePermissions ?? null] : null);
}
function currentMutation(owner: OrthoOwner, operation: Mutation | null): operation is Mutation {
  return !!operation && owner.active && !owner.denied && operation.active && operation.draft.active
    && operation.denial === owner.denialSequence;
}
function beginMutation(owner: OrthoOwner, draft: Draft, allowed: boolean): Mutation | null {
  if (!owner.active || owner.denied || !owner.clinical || !draft.active || draft.busy || draft.uncertain || !allowed) return null;
  draft.busy = true;
  const operation = { draft, sequence: ++owner.mutationSequence, denial: owner.denialSequence, active: true };
  owner.mutations.add(operation); return operation;
}
function endMutation(owner: OrthoOwner, operation: Mutation) {
  operation.active = false; operation.draft.busy = false; owner.mutations.delete(operation);
}
function beginRetryMutation(owner: OrthoOwner, draft: Draft, allowed: boolean): Mutation | null {
  if (!allowed || !draft.active || !draft.uncertain || draft.busy) return null;
  // Reconcile only the frozen command; a failed admission keeps it uncertain.
  draft.uncertain = false;
  const operation = beginMutation(owner, draft, true);
  if (!operation) draft.uncertain = true;
  return operation;
}
function mayUpload(session: SessionInfo | null) {
  return !!session?.username?.trim() && session.effectivePermissions?.canViewPatients !== false && (session.role === "admin"
    ? session.effectivePermissions?.canUploadXrays !== false
    : session.role === "doctor" && (session.effectivePermissions?.canUploadXrays ?? session.permissions?.canUploadXrays) === true);
}

/** A draft belongs to the workspace, not to a temporary rendered view. */
function useOrthoDraft(key: string, patientId?: number, caseId?: number) {
  const parent = useContext(OrthoOwnerContext);
  const session = useSession();
  const authority = sessionScope(session);
  const fallback = useMemo(() => makeOwner(true), [authority, patientId, caseId]);
  const owner = parent ?? fallback;
  const draft = draftFor(owner, key);
  const lease = useMemo(() => makeViewLease(), [owner, draft]);
  const [, render] = useState(0);
  useLayoutEffect(() => {
    if (!parent) owner.activateStandaloneDraft(key, draft);
    lease.activate();
    return () => { lease.retire(); if (!parent) owner.retire(); };
  }, [owner, parent, lease, draft, key]);
  const redraw = () => { if (lease.active && owner.active) render((value) => value + 1); };
  const editable = () => lease.active && owner.active && owner.clinical && !owner.denied && draft.active && !draft.busy && !draft.uncertain;
  const field = <T,>(name: string, initial: T | (() => T)): [T, (value: T | ((before: T) => T)) => void] => {
    if (!draft.values.has(name)) draft.values.set(name, typeof initial === "function" ? (initial as () => T)() : initial);
    return [draft.values.get(name) as T, (update) => {
      if (!editable()) return;
      const previous = draft.values.get(name) as T;
      const next = typeof update === "function" ? (update as (before: T) => T)(previous) : update;
      draft.trackEdit(name, previous, next);
      draft.values.set(name, next);
      redraw();
    }];
  };
  const caseGranted = () => owner.active && !owner.denied && owner.clinical
    && (caseId === undefined || owner.standalone || owner.cases.some((row) => row.id === caseId));
  return { owner, draft, session, editable, field, caseGranted,
    viewActive: () => lease.active && caseGranted(),
    settle: (name: string, value: unknown) => {
      if (!caseGranted() || !draft.active || draft.busy || draft.uncertain) return;
      draft.settleField(name, value); redraw();
    },
    commit: (name: string, value: unknown) => { if (!owner.active || owner.denied || !draft.active) return; draft.values.set(name, value); redraw(); },
    begin: (allowed = true) => {
      if (!lease.active) return null;
      const operation = beginMutation(owner, draft, allowed && caseGranted());
      redraw(); return operation;
    },
    beginRetry: (allowed = true) => {
      const operation = beginRetryMutation(owner, draft, allowed && lease.active && caseGranted());
      redraw(); return operation;
    },
    current: (operation: Mutation) => currentMutation(owner, operation),
    checkHeaders: (response: Response, operation: Mutation) => {
      if (!currentMutation(owner, operation)) return false;
      if (response.status === 401 || response.status === 403) { owner.deny(); return false; }
      return true;
    },
    uncertain: () => { draft.markUncertain(); redraw(); },
    finish: (operation: Mutation) => { endMutation(owner, operation); redraw(); },
    release: (url: string) => { if (draft.urls.delete(url)) URL.revokeObjectURL(url); },
  };
}
function UncertainWrite({ draft }: { draft: Draft }) {
  return draft.uncertain ? <p role="alert" data-testid="ortho-write-uncertain" className="mt-2 text-xs font-bold text-amber-900">
    تعذّر تأكيد نتيجة الطلب السابق. قد يكون نُفّذ؛ راجع السجل بعد إعادة التحميل قبل فتح نموذج جديد. إعادة التحميل لا تعيد إرسال الطلب.
  </p> : null;
}

function readCases(payload: unknown, patientId: number): OrthoCase[] {
  const list = payload && typeof payload === "object" ? (payload as { cases?: unknown }).cases : null;
  if (!Array.isArray(list)) throw new Error("تعذّر التحقق من حالات التقويم.");
  const ids = new Set<number>();
  for (const row of list) {
    if (!row || typeof row !== "object" || row.patientId !== patientId || !Number.isSafeInteger(row.id) || row.id <= 0
      || ids.has(row.id) || !Array.isArray(row.adjustments) || !row.progress
      || row.adjustments.some((entry: unknown) => {
        if (!entry || typeof entry !== "object") return true;
        const one = entry as Partial<Adjustment>;
        return !Number.isSafeInteger(one.id) || Number(one.id) <= 0 || typeof one.doneOn !== "string"
          || typeof one.visitSigned !== "boolean" || !(one.visitId === null || (Number.isSafeInteger(one.visitId) && Number(one.visitId) > 0))
          || !Array.isArray(one.photos) || !Number.isFinite(one.nextWeeks);
      })
      || !Object.hasOwn(CASE_STATUS_LABEL, row.status) || !Object.hasOwn(PHASE_LABEL, row.phase)
      || !Object.hasOwn(APPLIANCE_LABEL, row.appliance) || !Object.hasOwn(ARCHES_LABEL, row.arches)
      || !Object.hasOwn(SLOT_LABEL, row.slot)) throw new Error("تعذّر التحقق من حالات التقويم.");
    ids.add(row.id);
  }
  return list as OrthoCase[];
}

export function PatientOrtho({ patientId, pendingAssessments, context, onContextChange, onOpenTreatmentEntry, onOpenAccount, onClinicalChange, onNavigationGuardChange }: {
  patientId: number;
  pendingAssessments?: readonly AssessmentCase[];
  context?: ClinicalNavigationContext;
  onContextChange?: (context: ClinicalNavigationContext) => unknown;
  onOpenTreatmentEntry?: () => unknown;
  onOpenAccount?: () => unknown;
  onClinicalChange?: () => void;
  /** The page owns navigation; cleanup retires only this exact registration. */
  onNavigationGuardChange?: (guard: () => boolean) => () => void;
}) {
  const session = useSession();
  const authority = sessionScope(session);
  const owner = useMemo(() => makeOwner(), [patientId, authority]);
  useLayoutEffect(() => { owner.activate(); return () => owner.retire(); }, [owner]);
  const canLeave = useCallback(() => {
    if (!owner.active) return false;
    const drafts = [...owner.drafts.values()].filter((draft) => draft.active);
    const assessments = [...owner.assessments.values()];
    if (assessments.some(assessment => !assessment.canLeave(() => true))) return false;
    if (owner.mutations.size > 0 || drafts.some((draft) => draft.busy)) return false;
    if (drafts.some((draft) => draft.uncertain)) {
      return window.confirm("نتيجة الحفظ غير مؤكدة؛ قد يكون الطلب نُفّذ. المغادرة لا تلغي الطلب ولا تعيد إرساله، وستُترك أي مسودة غير محفوظة. هل تريد مغادرة القسم؟");
    }
    // A confirmed booking is retained for its receipt, not an unsaved form.
    // Initial field defaults never mark a draft dirty. Confirming departure
    // only permits navigation; the existing owner cleanup disposes the draft.
    return !assessments.some(assessment => assessment.needsUnloadWarning())
      && !drafts.some((draft) => draft.dirty && !draft.values.get("booked") && draft.values.get("signed") !== true)
      || window.confirm("هناك عمل غير محفوظ في التقويم. هل تريد تجاهله ومغادرة القسم؟");
  }, [owner]);
  useLayoutEffect(() => onNavigationGuardChange?.(canLeave), [canLeave, onNavigationGuardChange]);
  return <OrthoOwnerContext.Provider value={owner}>
    <PatientOrthoWorkspace key={`${patientId}:${authority}`} patientId={patientId} pendingAssessments={pendingAssessments} context={context} onContextChange={onContextChange} onOpenTreatmentEntry={onOpenTreatmentEntry} onOpenAccount={onOpenAccount} onClinicalChange={onClinicalChange} />
  </OrthoOwnerContext.Provider>;
}

function PatientOrthoWorkspace({ patientId, pendingAssessments, context, onContextChange, onOpenTreatmentEntry, onOpenAccount, onClinicalChange }: { patientId: number; pendingAssessments?: readonly AssessmentCase[]; context?: ClinicalNavigationContext; onContextChange?: (context: ClinicalNavigationContext) => unknown; onOpenTreatmentEntry?: () => unknown; onOpenAccount?: () => unknown; onClinicalChange?: () => void }) {
  const owner = useContext(OrthoOwnerContext)!;
  const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
  const [cases, setCases] = useState<OrthoCase[]>([]);
  const [patient, setPatient] = useState<{ name: string; phone: string | null } | null>(null);
  const [readState, setReadState] = useState<OrthoReadState>("loading");
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openingAssessment, setOpeningAssessment] = useState<number | null>(null);
  const [recordingLegacy, setRecordingLegacy] = useState(false);
  const session = useSession();
  const clinicalRole = session?.role === "doctor" || session?.role === "admin";
  const canManageCases = clinicalRole && session?.effectivePermissions?.canManageOrthoCases !== false;
  const canMaintain = canManageCases && (session?.role !== "doctor" || session.permissions?.blockOrthoCaseMaintenance !== true);
  const canRecordAdjustment = clinicalRole && session?.effectivePermissions?.canRecordOrthoAdjustment !== false && (session?.role !== "doctor" || session.permissions?.blockOrthoDailyAdjustment !== true);
  const canRecordBaseline = canManageCases;
  const pendingOrtho = clinicalRole ? (pendingAssessments ?? []).filter((row) =>
    row.patientId === patientId && row.specialty === "orthodontics") : [];
  const assessmentId = pendingOrtho.length === 1 ? pendingOrtho[0].id : null;
  const [adjusting, setAdjusting] = useState<number | null>(null);
  const [comparingCaseId, setComparingCaseId] = useState<number | null>(null);
  const [historyFilter, setHistoryFilter] = useState<"all" | "photos" | "wire_change">("all");
  const [saved, setSaved] = useState<SavedAdjustment | null>(null);
  const [confirmedSignVisitId, setConfirmedSignVisitId] = useState<number | null>(null);
  const [onboardingRevision, setOnboardingRevision] = useState(0);
  const [, redrawMutation] = useState(0);

  // تبويب الركن النشط لكل حالة (افتراضيًا: الأسلاك والشدّات)
  const [activePillars, setActivePillars] = useState<Record<number, OrthoPillar>>({});

  const renderRead = owner.readSequence;
  const currentView = () => owner.active && !owner.denied && owner.clinical && owner.readSequence === renderRead;
  const mayDiscard = (key: string) => { const draft = owner.drafts.get(key); return !draft?.busy && !draft?.uncertain; };
  const setPillarForCase = (caseId: number, pillar: OrthoPillar) => {
    if (!currentView()) return;
    setActivePillars((prev) => ({ ...prev, [caseId]: pillar }));
  };

  const deny = useCallback(() => {
    if (!owner.active) return;
    owner.denyRead();
    setConfirmedSignVisitId(null);
    setCases([]); setPatient(null); setReadState("denied");
    setError("غير مصرّح لك بعرض كابينة التقويم لهذا المريض.");
  }, [owner]);
  useLayoutEffect(() => { owner.bindDenial(deny); }, [owner, deny]);
  const load = useCallback(() => {
    if (!owner.active) return;
    const controller = new AbortController();
    const sequence = owner.beginRead(controller);
    const current = () => owner.active && owner.readSequence === sequence && !controller.signal.aborted;
    setReadState("loading"); setPatient(null); setError(null);
    if (!session?.username?.trim() || !["admin", "doctor", "reception", "assistant"].includes(session.role)) {
      deny(); return;
    }
    let finished = 0;
    const finish = () => { if (++finished === 2 && owner.timer !== null && owner.readSequence === sequence) {
      owner.clearTimer();
    } };
    owner.setTimer(setTimeout(() => {
      if (!current()) return;
      controller.abort();
      if (!owner.clinical) { setCases([]); setReadState("error"); }
      if (!owner.contact) setPatient(null);
      setError("تعذّر إكمال قراءة كابينة التقويم. أعد التحميل.");
      owner.releaseTimer();
    }, ORTHO_PARENT_READ_TIMEOUT_MS));
    const read = async (kind: "clinical" | "contact") => {
      try {
        const response = await fetch(kind === "clinical" ? `/api/ortho?patientId=${patientId}` : `/api/patients/${patientId}`,
          { cache: "no-store", signal: controller.signal });
        if (!current()) return;
        // Both endpoints guard this patient/session; denial is authoritative at headers.
        if (response.status === 401 || response.status === 403 || response.status === 404) { deny(); return; }
        if (!response.ok) throw new Error("Read unavailable");
        const payload: unknown = await response.json();
        if (!current()) return;
        if (kind === "clinical") {
          const verified = readCases(payload, patientId);
          owner.grantClinical(verified); setCases(verified); setReadState("ready");
        } else {
          const patient = payload && typeof payload === "object" ? (payload as { patient?: unknown }).patient : null;
          if (!patient || typeof patient !== "object") throw new Error("Invalid patient");
          const row = patient as { id?: unknown; fullName?: unknown; phone?: unknown };
          if (row.id !== patientId || typeof row.fullName !== "string" || (row.phone !== null && typeof row.phone !== "string")) throw new Error("Invalid patient");
          owner.setContact(true); setPatient({ name: row.fullName, phone: row.phone });
        }
      } catch {
        if (!current()) return;
        if (kind === "clinical") { owner.withdrawClinical(); setCases([]); setReadState("error"); }
        else { owner.setContact(false); setPatient(null); }
        setError(kind === "clinical" ? "تعذّر تحميل حالات التقويم. أعد التحميل." : "تعذّر التحقق من بيانات المريض؛ الحجز والتذكير متوقفان حتى نجاح القراءة.");
      } finally { finish(); }
    };
    // Independent continuations: no stalled peer or JSON body can postpone denial.
    void read("clinical"); void read("contact");
  }, [owner, patientId, session?.username, session?.role, deny]);

  useEffect(() => { load(); }, [load]);

  const refreshAfterConfirmedChange = () => {
    if (!owner.active || owner.denied) return;
    setOnboardingRevision((value) => value + 1);
    onClinicalChange?.();
    load();
  };
  const currentCase = (id: number) => currentView() && owner.cases.some((row) => row.id === id);
  const safeError = (message: string | null) => { if (owner.active && !owner.denied) setError(message); };

  const open = cases.find((row) => row.status === "active" || row.status === "retention");
  const unsignedTodayVisitId = cases.filter((row) => context?.orthoCaseId === undefined || row.id === context.orthoCaseId).flatMap((row) => row.adjustments)
    .find((entry) => entry.doneOn === today && entry.visitId !== null && !entry.visitSigned)?.visitId ?? null;
  const savedCaseAvailable = saved !== null && cases.some((row) => row.id === saved.caseId);
  const signVisitId = (savedCaseAvailable ? saved?.visitId : null) ?? unsignedTodayVisitId;

  const patch = async (id: number, body: Record<string, unknown>) => {
    const allowed = Object.hasOwn(body, "responsibleDoctorId")
      ? session?.role === "admin" && session.effectivePermissions?.canAssignOrthoDoctor !== false
      : Object.hasOwn(body, "planId") || canMaintain;
    const draft = draftFor(owner, "case-patch");
    const operation = beginMutation(owner, draft, currentCase(id) && allowed);
    if (!operation) return false;
    redrawMutation((value) => value + 1);
    try {
      const response = await fetch(`/api/ortho/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!currentMutation(owner, operation)) return false;
      if (response.status === 401 || response.status === 403) { deny(); return false; }
      const payload = await response.json().catch(() => null);
      if (!currentMutation(owner, operation)) return false;
      if (!response.ok) { if (response.status >= 500) draft.markUncertain(); safeError(payload?.message ?? "تعذّر التنفيذ."); return false; }
      safeError(null); refreshAfterConfirmedChange(); return true;
    } catch {
      if (currentMutation(owner, operation)) { draft.markUncertain(); safeError("تعذّر تأكيد نتيجة التعديل. راجع الحالة بعد إعادة التحميل قبل تكراره."); }
      return false;
    } finally { endMutation(owner, operation); if (owner.active) redrawMutation((value) => value + 1); }
  };

  const signReceipt = confirmedSignVisitId !== null && !owner.denied ? (
    <p role="status" data-testid="ortho-sign-confirmed" className="rounded-xl border border-sky-300 bg-sky-50 p-3 text-xs font-black text-sky-950">✓ وُقّعت زيارة اليوم وأُرسل المريض إلى الاستقبال.</p>
  ) : null;

  if (readState !== "ready" || !owner.clinical) {
    return <div data-testid="patient-ortho-workspace" data-read-state={readState}
      className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      {signReceipt}
      <p role={error ? "alert" : "status"}>{error ?? "جارٍ التحقق من كابينة التقويم…"}</p>
      {owner.drafts.size > 0 ? <p className="text-xs text-slate-600">احتُفظ بالنماذج لهذه الجلسة دون عرضها؛ الحفظ متوقف حتى نجاح إعادة التحميل.</p> : null}
      {[...owner.drafts.values()].some((draft) => draft.uncertain) ? <UncertainWrite draft={[...owner.drafts.values()].find((draft) => draft.uncertain)!} /> : null}
      <button type="button" aria-label="إعادة تحميل كابينة التقويم" onClick={load}
        className="min-h-11 rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold">إعادة تحميل كابينة التقويم</button>
    </div>;
  }

  if (context?.patientId !== undefined && context.patientId !== patientId
    || context?.orthoCaseId !== undefined && !cases.some((row) => row.id === context.orthoCaseId)
    || context?.clinicalCaseId !== undefined && context.orthoCaseId === undefined) {
    return <p role="alert" data-testid="ortho-context-unavailable">الحالة المطلوبة غير متاحة في كابينة التقويم. لم يتم اختيار حالة بديلة.</p>;
  }
  const visibleCases = context?.orthoCaseId === undefined ? cases : cases.filter((row) => row.id === context.orthoCaseId);
  return (
    <div className="space-y-4" data-testid="patient-ortho-workspace" data-read-state="ready">
      {onOpenTreatmentEntry ? <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm">
        <p>لإضافة علاج جديد أو اتفاق سابق، ابدأ من الحساب لربط الخطة والفاتورة أو الرصيد السابق.</p>
        <button type="button" onClick={() => onOpenTreatmentEntry()} className="mt-2 min-h-11 rounded-lg bg-sky-800 px-3 text-white">إضافة علاج أو اتفاق</button>
      </div> : null}
      <button type="button" aria-label="تحديث كابينة التقويم" onClick={load}
        className="min-h-11 rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold">تحديث كابينة التقويم</button>
      {owner.drafts.get("case-patch")?.uncertain ? <UncertainWrite draft={owner.drafts.get("case-patch")!} /> : null}
      {(opening || recordingLegacy) && open ? <p role="status" className="text-xs text-slate-600">احتُفظ بالنموذج؛ توجد حالة مفتوحة في القراءة الحالية، لذلك لا يُعاد إرساله.</p> : null}
      {adjusting !== null && !cases.some((row) => row.id === adjusting && (row.status === "active" || row.status === "retention")) ? <p role="status" className="text-xs text-slate-600">احتُفظ بمسودة الشدّة؛ الحالة المرتبطة بها غير متاحة للتعديل في القراءة الحالية.</p> : null}
      {adjusting !== null && !cases.some((row) => row.id === adjusting) && owner.drafts.get(`adjust:${adjusting}`)?.uncertain ? (
        <UncertainWrite draft={owner.drafts.get(`adjust:${adjusting}`)!} />
      ) : null}
      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-xs font-bold text-red-700">
          {error}
        </p>
      ) : null}

      {/* بطاقة الجلسة القادمة المقترحة — إغلاق الحلقة السريرية فورياً */}
      {signReceipt}
      {signVisitId && signVisitId !== confirmedSignVisitId ? (
        <SignTodayVisitCard key={signVisitId} visitId={signVisitId} patientId={patientId} onError={safeError} onUncertain={() => {
          if (!owner.active || owner.denied) return;
          owner.retireRead(); setConfirmedSignVisitId(null);
          setCases([]); setPatient(null); setReadState("error");
        }} onSigned={() => {
          if (!owner.active || owner.denied) return;
          setConfirmedSignVisitId(signVisitId); refreshAfterConfirmedChange();
        }} />
      ) : null}
      {saved && !savedCaseAvailable ? (
        <p role="status" className="text-xs text-slate-600">احتُفظ بمسودة الموعد دون عرضها؛ الحالة المرتبطة بها غير متاحة في القراءة الحالية.</p>
      ) : null}
      {saved && savedCaseAvailable ? (
        <NextAppointmentCard
          patientId={patientId}
          patientName={patient?.name ?? ""}
          patientPhone={patient?.phone ?? null}
          draftKey={`next:${saved.adjustmentId}`} adjustmentId={saved.adjustmentId} contactReady={owner.contact}
          caseId={saved.caseId}
          doneOn={saved.doneOn}
          nextWeeks={saved.nextWeeks}
          photosUploaded={saved.photosUploaded}
          onDismiss={() => { if (!currentView() || !mayDiscard(`next:${saved.adjustmentId}`)) return; disposeDraft(owner, `next:${saved.adjustmentId}`); setSaved(null); }}
          onError={safeError}
        />
      ) : null}

      {/* زر فتح حالة تقويم جديدة إن لم تكن هناك حالة قائمة */}
      {!open && canManageCases ? (
        <div className="rounded-2xl border border-dashed border-navy-300 bg-navy-50/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-extrabold text-navy-900">
                فتح حالة تقويم تخصصية جديدة
              </p>
              <p className="text-xs text-slate-600">
                تسجيل خطة التقويم، الأقواس السنية، مقاس الشق، وفلسفة الحاصرات
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => { if (!currentView() || !mayDiscard("new") || !mayDiscard("baseline")) return; if (opening) disposeDraft(owner, "new"); disposeDraft(owner, "baseline"); setOpeningAssessment(opening ? null : assessmentId); setOpening((value) => !value); setRecordingLegacy(false); }}
                className="rounded-xl bg-navy-800 px-4 py-2 text-xs font-black text-white hover:bg-navy-900 transition-colors shadow-xs"
              >
                {opening ? "✕ إغلاق النموذج" : "+ فتح حالة تقويم جديدة"}
              </button>
              {canRecordBaseline ? (
                <button
                  onClick={() => { if (!currentView() || !mayDiscard("new") || !mayDiscard("baseline")) return; if (recordingLegacy) disposeDraft(owner, "baseline"); disposeDraft(owner, "new"); setRecordingLegacy((value) => !value); setOpening(false); }}
                  className="rounded-xl border border-navy-800 bg-white px-4 py-2 text-xs font-black text-navy-900 hover:bg-navy-50 transition-colors"
                >
                  {recordingLegacy ? "✕ إغلاق النموذج" : "تسجيل حالة سابقة (قبل النظام)"}
                </button>
              ) : null}
            </div>
          </div>
          {recordingLegacy ? (
            <div className="mt-3">
              <LegacyBaselineForm
                patientId={patientId}
                today={today}
                onSaved={() => { if (!owner.active || owner.denied) return; disposeDraft(owner, "baseline"); setRecordingLegacy(false); refreshAfterConfirmedChange(); }}
                onError={safeError}
              />
            </div>
          ) : null}
          {opening ? (
            <div className="mt-3">
              <NewCaseIntake
                patientId={patientId}
                assessmentId={openingAssessment}
                assessmentChanged={pendingOrtho.length > 1 || openingAssessment !== assessmentId}
                today={today}
                onSaved={() => { if (!owner.active || owner.denied) return; disposeDraft(owner, "new"); setOpening(false); refreshAfterConfirmedChange(); }}
                onError={safeError}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* عند عدم وجود حالة تقويم مفتوحة بعد: توجيه إلى التبويبات الموحدة بدون مسار سيفالو قديم */}
      {cases.length === 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600 shadow-xs">
          لا توجد حالة تقويم مفتوحة لهذا المريض بعد. افتح حالة تقويم جديدة أعلاه أو استخدم تبويبات «الصور والأشعة» و«القياسات والتحليلات» في استديو التقويم الموحد.
        </div>
      )}



      {/* قائمة حالات التقويم مع هيكلية الأركان الأربعة */}
      {cases.length > 0 && (
        <ul className="space-y-4">
          {visibleCases.map((row) => {
            const live = row.status === "active" || row.status === "retention";
            const wires = wiresFor(row.slot);
            const currentPillar: OrthoPillar = activePillars[row.id] ?? (context?.orthoCaseId === row.id ? context.pillar : undefined) ?? "wires";

            const FinancialContextContainer = currentPillar === "prescription" ? "details" : "div";

            return (
              <li
                key={row.id}
                className={`rounded-2xl border shadow-xs overflow-hidden transition-all ${
                  live ? "border-navy-200 bg-white" : "border-slate-200 bg-slate-50/70 opacity-80"
                }`}
              >
                {/* رأس الحالة التقويمية */}
                <div className={`border-b border-slate-100 bg-slate-50/70 ${currentPillar === "prescription" ? "px-3 py-1 sm:p-4" : "p-4"}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-navy-800 text-xs font-bold text-white">
                        #{row.id}
                      </span>
                      <span className="text-base font-black text-navy-900">
                        {APPLIANCE_LABEL[row.appliance]} · {ARCHES_LABEL[row.arches]}
                      </span>
                      {row.bracketSystem && (
                        <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-700 font-mono" dir="ltr">
                          {row.bracketSystem} · {SLOT_LABEL[row.slot]}
                        </span>
                      )}
                      {row.baselineKind === "legacy" ? (
                        <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-black text-amber-900">
                          بدأ قبل النظام
                        </span>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-black border ${
                          live
                            ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        {CASE_STATUS_LABEL[row.status]}
                      </span>
                      <span className="rounded-full bg-navy-100 px-2.5 py-0.5 text-[11px] font-bold text-navy-900">
                        {PHASE_LABEL[row.phase]}
                      </span>
                    </div>
                  </div>

                  {row.baselineKind === "legacy" ? <LegacyBaselineSummary row={row} /> : null}
                  <FinancialContextContainer data-testid="ortho-financial-context" className={currentPillar === "prescription" ? "mt-2" : undefined}>
                    {currentPillar === "prescription" ? <summary className="min-h-11 cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-3 text-xs font-bold text-slate-700">
                      مرجع الحالة المالي وشمول الشدّة
                    </summary> : null}
                    <TreatmentFinancialContext patientId={patientId} authorityKey={sessionScope(session)} canView={!!session && canViewMoney(session.role)}
                      planId={context?.planId} planItemId={context?.planItemId} clinicalCaseId={context?.clinicalCaseId} orthoCaseId={row.id}
                      onOpenClinicalContext={(reference) => onContextChange?.(reference)} />
                    {(row.status === "active" || row.status === "retention")
                      ? <LegacyOnboardingChecklist patientId={patientId} caseId={row.id} planId={row.planId}
                          refreshRevision={onboardingRevision} onOpenAccount={onOpenAccount} /> : null}
                  </FinancialContextContainer>
                  {(row.status === "active" || row.status === "retention")
                    && (row.baselineKind !== "legacy" || row.legacyFinancialMode === "installments") ? (
                      <details className="mt-2 text-xs"><summary className="cursor-pointer text-slate-500">رابط خطة أقساط قديم · للتوافق فقط</summary>
                        <OrthoPackageLink caseId={row.id} patientId={patientId} planId={row.planId}
                          canLink={row.planId !== null && (session?.role === "admin" || session?.role === "reception"
                            || (session?.role === "doctor" && session.permissions?.canEditPlans !== false))}
                          onChanged={() => { if (currentView()) refreshAfterConfirmedChange(); }} />
                      </details>
                    ) : null}

                  {/* شريط الإحصائيات السريعة ومعدل التقدم */}
                  <div className={`mt-3 grid ${currentPillar === "prescription" ? "grid-cols-4 [&>div]:py-1 sm:[&>div]:py-2" : "grid-cols-2 sm:grid-cols-4"} gap-2 text-center text-xs`}>
                    <div className="rounded-xl bg-white p-2 border border-slate-200/80">
                      <p className="font-extrabold text-navy-900">{monthsText(row.progress.monthsElapsed)}</p>
                      <p className="text-[10px] text-slate-500">انقضى من العلاج</p>
                    </div>
                    <div className={`rounded-xl p-2 border ${
                      row.progress.overdue
                        ? "bg-amber-50 border-amber-300 text-amber-900"
                        : "bg-white border-slate-200/80 text-slate-700"
                    }`}>
                      <p className="font-extrabold">
                        {row.progress.overdue ? "تجاوزت المدة" : monthsText(row.progress.monthsRemaining)}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {row.progress.overdue ? `المخطط ${row.plannedMonths} شهرًا` : "المتبقي المتوقع"}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white p-2 border border-slate-200/80">
                      <p className="font-extrabold text-navy-900">{row.progress.adjustments}</p>
                      <p className="text-[10px] text-slate-500">جلسات وشدّات منفذة</p>
                    </div>
                    <div className="rounded-xl bg-white p-2 border border-slate-200/80">
                      <p className="font-extrabold text-navy-900">
                        {row.progress.lastAdjustment
                          ? friendlyDateLong(row.progress.lastAdjustment)
                          : "—"}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {row.progress.daysSinceLast !== null
                          ? daysText(row.progress.daysSinceLast)
                          : "لا شدّات بعد"}
                      </p>
                    </div>
                  </div>

                  {/* شريط التقدم الزمني */}
                  <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full transition-all ${
                        row.progress.overdue ? "bg-amber-500" : "bg-navy-800"
                      }`}
                      style={{ width: `${Math.min(100, row.progress.percent)}%` }}
                    />
                  </div>
                </div>

                {/* أشرطة الأركان الأربعة التخصصية (Pillar Navigation) */}
                <div className="flex border-b border-slate-200 bg-white">
                  {PILLAR_TABS.map((tab) => {
                    const isSelected = currentPillar === tab.key;
                    return (
                      <button
                        key={tab.key}
                        aria-label={tab.label}
                        onClick={() => { if (currentCase(row.id)) setPillarForCase(row.id, tab.key); }}
                        className={`flex-1 py-2.5 text-xs font-black transition-all border-b-2 flex items-center justify-center gap-1.5 ${
                          isSelected
                            ? "border-navy-800 text-navy-900 bg-navy-50/40"
                            : "border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        <span>{tab.icon}</span>
                        <span className="hidden sm:inline">{tab.label}</span>
                        <span className="sm:hidden">{tab.label.split(" ")[0]}</span>
                      </button>
                    );
                  })}
                </div>

                {/* محتوى الركن المختار */}
                <div className={currentPillar === "prescription" ? "px-2 py-1 sm:p-4" : "p-4"}>
                  {/* ────────────────── الركن الأول: مسار الأسلاك والشدّات ────────────────── */}
                  {currentPillar === "wires" && (
                    <div className="space-y-4">
                      {live ? (
                        <CaseResponsibleDoctor
                          key={`${row.id}:${row.responsibleDoctorId ?? "none"}:${row.responsibleDoctorName ?? ""}`}
                          name={row.responsibleDoctorName}
                          canAssign={live && session?.role === "admin" && session.effectivePermissions?.canAssignOrthoDoctor !== false && Object.hasOwn(row, "responsibleDoctorId")}
                          disabled={Boolean(owner.drafts.get("case-patch")?.busy || owner.drafts.get("case-patch")?.uncertain)}
                          onAssign={(doctorId) => patch(row.id, {
                            responsibleDoctorId: doctorId, expectedResponsibleDoctorId: row.responsibleDoctorId ?? null,
                          })}
                        />
                      ) : null}
                      {/* لوحة الأسلاك والكرسي المباشرة (Classic Chairside 4-KPI Board + Wire Progression Ribbon) */}
                      {usesArchwires(row.appliance) ? (() => {
                        const wireCodes = wires.map((w) => w.code);
                        const nextU = suggestNextArchwire(row.slot, row.upperWire, wireCodes);
                        const nextL = suggestNextArchwire(row.slot, row.lowerWire, wireCodes);
                        const lastAdj = row.adjustments[0] ?? null;
                        const daysGap = daysSinceDateIso(lastAdj?.doneOn, today);
                        const dueDays = (lastAdj?.nextWeeks ?? 4) * 7;
                        const isOverdue = daysGap !== null && daysGap > dueDays;
                        return (
                          <div className="rounded-2xl border-2 border-navy-800 bg-gradient-to-r from-navy-900 to-slate-900 p-4 text-white shadow-xs space-y-3" data-testid="chairside-wire-dashboard">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/20 pb-2">
                              <span className="text-xs font-bold text-navy-200">
                                لوحة الكرسي المباشرة — مسار الأسلاك والشدّات
                              </span>
                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                <span className="rounded bg-white/10 px-2 py-0.5 font-semibold text-amber-300">
                                  {SLOT_LABEL[row.slot]}
                                </span>
                                <span className="rounded bg-white/10 px-2 py-0.5 font-semibold text-sky-200">
                                  {PHASE_LABEL[row.phase]}
                                </span>
                                <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-slate-200">
                                  {row.adjustments.length} جلسة
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-center">
                              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                                <p className="text-lg sm:text-xl font-black tracking-wider text-amber-400" dir="ltr">
                                  {row.upperWire ?? "—"}
                                </p>
                                <p className="mt-1 text-xs font-bold text-navy-200">السلك العلوي (Upper)</p>
                                {nextU && (
                                  <p className="mt-1 text-[10px] text-sky-200 font-mono" dir="ltr">
                                    التالي المقترح: {nextU}
                                  </p>
                                )}
                              </div>
                              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                                <p className="text-lg sm:text-xl font-black tracking-wider text-amber-400" dir="ltr">
                                  {row.lowerWire ?? "—"}
                                </p>
                                <p className="mt-1 text-xs font-bold text-navy-200">السلك السفلي (Lower)</p>
                                {nextL && (
                                  <p className="mt-1 text-[10px] text-sky-200 font-mono" dir="ltr">
                                    التالي المقترح: {nextL}
                                  </p>
                                )}
                              </div>
                              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                                <p className="text-sm font-black text-emerald-300">
                                  {lastAdj ? ELASTIC_LABEL[lastAdj.elastics] : row.elastics || "بلا مطاطات"}
                                </p>
                                <p className="mt-1 text-xs font-bold text-navy-200">المطاطات الحالية</p>
                                {lastAdj?.elasticNote && (
                                  <p className="mt-1 text-[10px] text-slate-200 truncate">{lastAdj.elasticNote}</p>
                                )}
                              </div>
                              <div className={`rounded-xl p-3 backdrop-blur-xs ${isOverdue ? "bg-rose-900/60 border border-rose-400/50" : "bg-white/10"}`}>
                                <p className={`text-sm font-black ${isOverdue ? "text-rose-200" : "text-cyan-300"}`}>
                                  {daysGap === null ? "لم تُسجّل شدّة" : daysGap === 0 ? "اليوم" : `قبل ${daysGap} يومًا`}
                                </p>
                                <p className="mt-1 text-xs font-bold text-navy-200">منذ آخر شدّة</p>
                                {lastAdj && (
                                  <p className="mt-1 text-[10px] text-slate-200">
                                    القادم: {friendlyDateLong(nextAdjustmentDate(lastAdj.doneOn, lastAdj.nextWeeks))}
                                  </p>
                                )}
                              </div>
                            </div>

                            {row.adjustments.length > 0 && (
                              <div className="border-t border-white/15 pt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="font-bold text-slate-300">مسار تطور الأسلاك:</span>
                                {[...row.adjustments].reverse().slice(-6).map((adj, idx, arr) => (
                                  <span key={adj.id} className="inline-flex items-center gap-1">
                                    <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-[10px] text-amber-200" dir="ltr">
                                      #{row.adjustments.length - arr.length + idx + 1}: U:{adj.upperWire || "—"} / L:{adj.lowerWire || "—"}
                                    </span>
                                    {idx < arr.length - 1 && <span className="text-slate-400">←</span>}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })() : null}

                      {/* محدد المرحلة السريرية */}
                      {live && canMaintain ? (
                        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                          <p className="mb-2 text-[11px] font-extrabold text-slate-600">
                            المرحلة السريرية الحالية (انقر للتغيير):
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {PHASE_ORDER.map((phase) => (
                              <button
                                key={phase}
                                disabled={owner.drafts.get("case-patch")?.busy || owner.drafts.get("case-patch")?.uncertain} onClick={() => void patch(row.id, { phase })}
                                title={PHASE_HINT[phase]}
                                className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition-all ${
                                  row.phase === phase
                                    ? "border-navy-800 bg-navy-800 text-white shadow-xs"
                                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                                }`}
                              >
                                {PHASE_LABEL[phase]}
                              </button>
                            ))}
                          </div>
                          <p className="mt-2 text-[11px] text-slate-500">
                            {PHASE_HINT[row.phase]}
                          </p>
                        </div>
                      ) : null}

                      {/* زر ونموذج تسجيل الشدّة */}
                      {live && canRecordAdjustment && (
                        <div>
                          {adjusting === row.id ? (
                            <AdjustmentForm
                              caseRow={row}
                              today={today}
                              wires={wires}
                              patientId={patientId}
                              onSaved={(result) => {
                                if (!owner.active || owner.denied) return;
                                disposeDraft(owner, `adjust:${row.id}`);
                                setAdjusting(null);
                                setSaved(result);
                                refreshAfterConfirmedChange();
                              }}
                              onError={safeError}
                            />
                          ) : (
                            <button
                              onClick={() => { if (!currentCase(row.id)) return; setSaved(null); setAdjusting(row.id); }}
                              className="w-full rounded-2xl bg-brand-orange py-3 text-sm font-black text-white shadow-xs hover:bg-amber-600 transition-colors"
                            >
                              ⚡ سجّل شدّة وجلسة جديدة الآن
                            </button>
                          )}
                        </div>
                      )}

                      {/* سجل الشدّات السابقة وألبومات الجلسات */}
                      {row.photosVisible === false ? (
                        <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                          صور الجلسات محجوبة حسب صلاحياتك. لا يمكن تحديد وجود الصور أو اكتمالها من هذا العرض.
                        </p>
                      ) : null}
                      {row.adjustments.length > 0 ? (
                        <div className="rounded-2xl border border-slate-200 bg-white p-4">
                          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                            <h4 className="text-xs font-extrabold text-navy-900">
                              سجل الشدّات السابقة وألبومات الجلسات ({row.adjustments.length})
                            </h4>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                                {(
                                  [
                                    ["all", "الكل"],
                                    ["wire_change", "تغيير أسلاك"],
                                    ["photos", "مع صور"],
                                  ] as const
                                ).map(([fid, label]) => (
                                  <button
                                    key={fid}
                                    type="button"
                                    onClick={() => setHistoryFilter(fid)}
                                    className={`rounded-md px-2 py-0.5 font-bold transition-colors ${
                                      historyFilter === fid ? "bg-navy-900 text-white" : "text-slate-600 hover:bg-slate-200"
                                    }`}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                              {row.photosVisible !== false && row.adjustments.some((a) => a.photos.some((p) => p.isImage)) ? (
                                <button
                                  type="button"
                                  onClick={() => setComparingCaseId(row.id)}
                                  className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-navy-900 hover:bg-slate-100"
                                >
                                  مقارنة جلستين جنبًا إلى جنب
                                </button>
                              ) : null}
                            </div>
                          </div>
                          {comparingCaseId === row.id && row.photosVisible !== false ? (
                            <TighteningCompareModal
                              open
                              initialCurrentId={row.adjustments[0]?.id ?? null}
                              sessions={row.adjustments.map((entry, idx) => ({
                                id: entry.id,
                                sessionNumber: row.adjustments.length - idx,
                                doneOn: entry.doneOn,
                                recordedBy: entry.recordedBy,
                                upperWire: entry.upperWire,
                                lowerWire: entry.lowerWire,
                                photos: entry.photos.filter((p) => p.isImage),
                              }))}
                              onClose={() => setComparingCaseId(null)}
                            />
                          ) : null}
                          <OrthoFollowupCoveragePanel patientId={patientId} orthoCaseId={row.id} onSaved={load} />
                          <ul className="space-y-2">
                            {row.adjustments
                              .map((entry, index) => ({ entry, index, prev: row.adjustments[index + 1] ?? null }))
                              .filter(({ entry, prev }) => {
                                if (historyFilter === "photos") return row.photosVisible !== false && entry.photos.length > 0;
                                if (historyFilter === "wire_change") {
                                  return !prev || entry.upperWire !== prev.upperWire || entry.lowerWire !== prev.lowerWire;
                                }
                                return true;
                              })
                              .map(({ entry, index, prev }) => {
                                const gap = prev ? daysSinceDateIso(prev.doneOn, entry.doneOn) : null;
                                const wireChanged = Boolean(prev && (entry.upperWire !== prev.upperWire || entry.lowerWire !== prev.lowerWire));
                                return (
                              <li key={entry.id} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-extrabold text-navy-900">
                                      جلسة {row.adjustments.length - index} · {friendlyDateLong(entry.doneOn)}
                                    </span>
                                    {gap !== null && gap >= 0 && (
                                      <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                                        +{gap} يوم
                                      </span>
                                    )}
                                    {wireChanged && (
                                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                        ترقية سلك
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-xs font-bold text-slate-600">
                                    {entry.upperWire || entry.lowerWire ? (
                                      <>
                                        علوي <span dir="ltr" className="font-mono text-navy-800">{entry.upperWire ?? "—"}</span>
                                        {" · "}سفلي <span dir="ltr" className="font-mono text-navy-800">{entry.lowerWire ?? "—"}</span>
                                      </>
                                    ) : "—"}
                                  </span>
                                </div>
                                {entry.done ? <p className="mt-1 text-xs text-slate-700 font-medium">{entry.done}</p> : null}
                                <p className="mt-1 text-[11px] text-slate-500">
                                  {ELASTIC_LABEL[entry.elastics]}
                                  {entry.elasticNote ? ` · ${entry.elasticNote}` : ""}
                                  {" · القادم "}{friendlyDateLong(nextAdjustmentDate(entry.doneOn, entry.nextWeeks))}
                                  {" · "}{entry.recordedBy}
                                </p>

                                {entry.note && <p className="mt-1 whitespace-pre-line break-words text-xs text-slate-700">{entry.note}</p>}
                                {/* صور الجلسة */}
                                {row.photosVisible !== false && entry.photos.length > 0 ? (
                                  <div className="mt-2.5 grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                                    {entry.photos.map((photo) => (
                                      <a
                                        key={photo.id}
                                        href={`/api/documents/${photo.id}`}
                                        target="_blank"
                                        rel="noopener"
                                        className="group relative block overflow-hidden rounded-xl bg-slate-900 border border-slate-200"
                                      >
                                        {photo.isImage ? (
                                          <img
                                            src={`/api/documents/${photo.id}`}
                                            alt={photo.title}
                                            loading="lazy"
                                            className="h-20 w-full object-cover opacity-90 group-hover:opacity-100 transition-opacity"
                                          />
                                        ) : (
                                          <div className="flex h-20 items-center justify-center text-2xl">📄</div>
                                        )}
                                        {photo.photoView && photo.photoView in PHOTO_VIEW_LABEL ? (
                                          <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 py-0.5 text-[9px] font-bold text-white">
                                            {PHOTO_VIEW_LABEL[photo.photoView as PhotoView]}
                                          </span>
                                        ) : null}
                                      </a>
                                    ))}
                                  </div>
                                ) : null}
                              </li>
                                );
                              })}
                          </ul>
                        </div>
                      ) : (
                        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500">
                          لا توجد شدّات مسجلة بعد في هذه الحالة.
                        </p>
                      )}
                    </div>
                  )}

                  {/* ────────────────── الركن الثاني: السجلات التشخيصية والأرشيف والتقييم السريري ────────────────── */}
                  {currentPillar === "diagnostics" && (
                    <div className="space-y-4">
                      {/* معرض سجلات الحالة القياسي (12 موضعاً — بدون مسار إنشاء سيفالو قديم) */}
                      <WebCephRecordsGrid
                        patientId={patientId}
                        orthoCaseId={row.id}
                        currentPhase={row.phase}
                        startDate={row.startDate}
                      />

                      {/* أرشيف دراسات السيفالومتري السابقة (للقراءة والطباعة فقط — الرسم الجديد من القياسات والتحليلات) */}
                      <section className="rounded-2xl border border-slate-200 bg-white p-3.5">
                        <PatientCeph
                          patientId={patientId}
                          orthoCaseId={row.id}
                          currentPhase={row.phase}
                          embedded={true}
                          readOnlyArchive={true}
                        />
                      </section>

                      {/* التوثيق الفوتوغرافي ومقارنة المراحل (Before / Progress / After) */}
                      <section className="rounded-2xl border border-slate-200 bg-white p-3.5">
                        <OrthoComparison patientId={patientId} orthoCaseId={row.id} photosVisible={row.photosVisible} />
                      </section>

                      {/* التحليل السريري للفكين وتصنيف الحالة (Malocclusion Diagnosis) */}
                      <section className="rounded-2xl border border-slate-200 bg-white p-3.5">
                        <PatientDiagnosis patientId={patientId} orthoCaseId={row.id} onError={safeError} />
                        <OrthoAssessmentPanelV2 patientId={patientId} caseRow={row} />
                      </section>
                    </div>
                  )}

                  {/* ────────────────── الركن الثالث: الخطة والميكانيكا الحيوية ────────────────── */}
                  {currentPillar === "prescription" && (
                    <div className="space-y-2 sm:space-y-4">
                      <OrthoStrategyPanel patientId={patientId} caseRow={row} />
                      <div className="rounded-2xl border border-slate-200 bg-white px-2 py-1 sm:p-4">
                        <h4 className="mb-1 text-xs sm:mb-3 font-black text-navy-900">
                          وصفة الجهاز والمواصفات الميكانيكية
                        </h4>
                        <div className="grid grid-cols-1 gap-0.5 text-xs sm:grid-cols-3 sm:gap-3">
                          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
                            <span className="text-xs text-slate-500 font-bold sm:block">نوع الجهاز</span>
                            <span className="min-w-0 break-words font-black text-navy-900">{APPLIANCE_LABEL[row.appliance]}</span>
                          </div>
                          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
                            <span className="text-xs text-slate-500 font-bold sm:block">الفكّان المعالجان</span>
                            <span className="min-w-0 break-words font-black text-navy-900">{ARCHES_LABEL[row.arches]}</span>
                          </div>
                          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
                            <span className="text-xs text-slate-500 font-bold sm:block">مقاس الشق (Slot)</span>
                            <span className="min-w-0 break-words font-black text-navy-900">{SLOT_LABEL[row.slot]}</span>
                          </div>
                          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
                            <span className="text-xs text-slate-500 font-bold sm:block">فلسفة البراكيت</span>
                            <span className="min-w-0 break-words font-black text-navy-900 font-mono" dir="ltr">
                              {row.bracketSystem?.trim() ? row.bracketSystem : "غير مسجّلة"}
                            </span>
                          </div>
                          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
                            <span className="text-xs text-slate-500 font-bold sm:block">تاريخ البدء</span>
                            <span className="min-w-0 break-words font-black text-navy-900">{friendlyDateLong(row.startDate)}</span>
                          </div>
                          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
                            <span className="text-xs text-slate-500 font-bold sm:block">المدة المخططة</span>
                            <span className="min-w-0 break-words font-black text-navy-900">{row.plannedMonths} شهرًا</span>
                          </div>
                        </div>

                        {row.note && (
                          <div className="mt-2 rounded-xl bg-slate-50 px-2 py-1 sm:mt-3 sm:p-3 border border-slate-100 text-xs">
                            <span className="block font-bold text-slate-500 sm:mb-1">ملاحظات خطة العلاج والميكانيكا:</span>
                            <p className="text-slate-800">{row.note}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* ────────────────── الركن الرابع: التثبيت والاستبقاء ────────────────── */}
                  {currentPillar === "retention" && (
                    <div className="space-y-4">
                      <div className="rounded-2xl border border-slate-200 bg-white p-4">
                        <div className="mb-3 flex items-center justify-between">
                          <h4 className="text-xs font-black text-navy-900">
                            المثبّتات والاستقرار ومنع الارتداد (Relapse Prevention)
                          </h4>
                          <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-black ${
                            row.retainer && row.retainer !== "none"
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : "bg-amber-50 text-amber-800 border-amber-200"
                          }`}>
                            {row.retainer ? RETAINER_LABEL[row.retainer] : "لم يُسجَّل مثبت بعد"}
                          </span>
                        </div>

                        {live && canMaintain && (
                          <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                            <p className="mb-2 text-xs font-bold text-slate-700">
                              اختر نوع المثبّت المسلّم للمريض:
                            </p>
                            <div className="flex flex-wrap gap-2 mb-3">
                              {(Object.keys(RETAINER_LABEL) as RetainerType[]).map((type) => (
                                <button
                                  key={type}
                                  disabled={owner.drafts.get("case-patch")?.busy || owner.drafts.get("case-patch")?.uncertain} onClick={() => void patch(row.id, { retainer: type })}
                                  className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition-all ${
                                    row.retainer === type
                                      ? "border-emerald-600 bg-emerald-600 text-white shadow-xs"
                                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                                  }`}
                                >
                                  {RETAINER_LABEL[type]}
                                </button>
                              ))}
                            </div>

                            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200">
                              <button
                                onClick={async () => {
                                  if (!currentCase(row.id) || owner.drafts.get("case-patch")?.busy || owner.drafts.get("case-patch")?.uncertain) return;
                                  const note = window.prompt("ملاحظة على إكمال الحالة (اختياري)");
                                  if (note === null) return;
                                  await patch(row.id, { status: "completed", note });
                                }}
                                className="flex-1 rounded-xl bg-emerald-600 py-2.5 text-xs font-black text-white hover:bg-emerald-700 shadow-xs transition-colors"
                              >
                                ✓ أُكملت الحالة بنجاح وسُلّم المثبت
                              </button>
                              <button
                                onClick={async () => {
                                  if (!currentCase(row.id) || owner.drafts.get("case-patch")?.busy || owner.drafts.get("case-patch")?.uncertain) return;
                                  const note = window.prompt("سبب التوقّف أو الإلغاء؟");
                                  if (!note?.trim()) return;
                                  await patch(row.id, { status: "discontinued", note });
                                }}
                                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors"
                              >
                                توقّفت الحالة
                              </button>
                            </div>
                          </div>
                        )}

                        {row.closedAt && (
                          <div className="rounded-xl bg-slate-100 p-3 text-xs text-slate-700">
                            <p className="font-bold">
                              أُغلقت الحالة في {friendlyDateLong(row.closedAt.slice(0, 10))} بواسطة {row.closedBy}
                            </p>
                            {row.closedNote && <p className="mt-1 text-slate-600">{row.closedNote}</p>}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ═══════════════ الجلسة القادمة المقترحة — إغلاق الحلقة ═══════════════ */

/**
 * (VISIT-FLOW-1) الشدّة سُجّلت في زيارة اليوم — والزيارة تُغلق عند الطبيب لا عند الاستقبال.
 *
 * التوقيع من هنا يكتفي بالشدّة المسجّلة (لا إجراء مسعَّر يُطلب)، ويُنهي الجلوس ويحرّر الكرسي،
 * فيصل المريض إلى الاستقبال وزيارته موقّعة: تراها «ماذا أُنجز اليوم» وتحصّل أو تؤجّل فقط.
 * من أراد إضافة إجراءٍ أو تشخيص يفتح «زيارة اليوم» ويوقّع من هناك.
 */
function SignTodayVisitCard({ visitId, patientId, onError, onUncertain, onSigned }: { visitId: number; patientId: number; onError: (message: string | null) => void; onUncertain: () => void; onSigned?: () => void }) {
  const form = useOrthoDraft(`sign:${visitId}`);
  const session = useSession();
  const canSign = session?.role === "doctor" || session?.role === "admin";
  const busy = form.draft.busy;
  const [signed] = form.field("signed", false);

  const sign = async () => {
    const operation = form.begin(canSign && form.draft.values.get("signed") !== true && (form.owner.standalone || form.owner.cases.some((row) => row.adjustments.some((entry) => entry.visitId === visitId && !entry.visitSigned))));
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch(`/api/visits/${visitId}/clinical`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sign" }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) { if (response.status >= 500) form.uncertain(); onError(payload?.message ?? "تعذّر توقيع الزيارة."); return; }
      if (!isClinicalSignResult(payload, visitId, patientId)) {
        form.uncertain(); onUncertain();
        onError("تعذّر تأكيد نتيجة التوقيع. قد تكون الزيارة وُقّعت؛ أعد تحميل السجل قبل أي محاولة أخرى.");
        return;
      }
      form.commit("signed", true);
      onSigned?.();
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد توقيع الزيارة. أعد قراءة السجل قبل المحاولة."); }
    } finally {
      form.finish(operation);
    }
  };

  return (
    <div className="rounded-2xl border border-sky-300 bg-sky-50 p-3 text-xs text-sky-950 shadow-xs">
      <UncertainWrite draft={form.draft} />
      {signed ? (
        <p className="font-black">✓ وُقّعت زيارة اليوم وأُرسل المريض إلى الاستقبال.</p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold">سُجّلت الشدّة في زيارة اليوم.</p>
          {canSign ? (
            <button type="button" onClick={() => void sign()} disabled={busy || form.draft.uncertain}
              className="rounded-xl bg-sky-700 px-3 py-2 text-xs font-black text-white hover:bg-sky-800 disabled:opacity-60">
              {busy ? "جارٍ التوقيع…" : "وقّع الزيارة وأرسله للاستقبال"}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

function NextAppointmentCard({
  patientId, patientName, patientPhone, caseId, adjustmentId, doneOn, nextWeeks,
  photosUploaded, onDismiss, onError, draftKey, contactReady,
}: {
  patientId: number; patientName: string; patientPhone: string | null;
  caseId: number; adjustmentId: number; doneOn: string; nextWeeks: number; photosUploaded: number;
  draftKey: string; contactReady: boolean;
  onDismiss: () => void; onError: (message: string | null) => void;
}) {
  const form = useOrthoDraft(draftKey, patientId, caseId);
  const clinicName = useClinicName();
  const clinicPhone = useSetting("clinic.phone");
  const suggested = nextAdjustmentDate(doneOn, nextWeeks);
  const [booking, setBooking] = form.field("booking", false);
  const [date, setDate] = form.field("date", suggested);
  const [time, setTime] = form.field("time", "16:00");
  const busy = form.draft.busy;
  const [booked] = form.field<{ date: string; time: string; doctorName: string } | null>("booked", null);
  // The card survives Back/success, but a captured form command must not.
  // Retained draft values alone cannot distinguish two separate form openings.
  const bookingView = useMemo(() => makeViewLease(), [booking, form.draft]);
  useLayoutEffect(() => {
    if (booking) bookingView.activate(); else bookingView.retire();
    return () => { bookingView.retire(); };
  }, [bookingView, booking]);
  const currentBookingView = () => bookingView.active && form.draft.values.get("booking") === true
    && !form.draft.values.get("booked");

  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewState, setPreviewState] = useState<{
    owner: typeof bookingView; attempt: number; clinician: { id: number; name: string; fingerprint: string } | null;
  } | null>(null);
  const currentPreview = previewState?.owner === bookingView && previewState.attempt === previewAttempt ? previewState : null;
  const clinician = booking && contactReady ? currentPreview?.clinician ?? null : null;
  useEffect(() => {
    if (!booking || !contactReady || booked) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ patientId: String(patientId), adjustmentId: String(adjustmentId) });
    const writePreview = (next: NonNullable<typeof previewState>["clinician"]) => {
      if (!controller.signal.aborted && bookingView.active) setPreviewState({ owner: bookingView, attempt: previewAttempt, clinician: next });
    };
    void (async () => {
      try {
        const response = await fetch(`/api/ortho/${caseId}/return-booking?${query}`, { cache: "no-store", signal: controller.signal });
        const p = response.ok ? await response.json() : null;
        writePreview(p?.ok === true && p.patientId === patientId && p.caseId === caseId && p.adjustmentId === adjustmentId
          && Number.isSafeInteger(p.doctorId) && p.doctorId > 0 && typeof p.doctorName === "string" && p.doctorName.trim()
          && typeof p.fingerprint === "string" && /^[a-f0-9]{64}$/.test(p.fingerprint)
          ? { id: p.doctorId, name: p.doctorName, fingerprint: p.fingerprint } : null);
      } catch {
        writePreview(null);
      }
    })();
    return () => controller.abort();
  }, [booking, contactReady, booked, bookingView, previewAttempt, caseId, adjustmentId, patientId]);

  const message = booked
    ? orthoSessionBookedText({
        patientName: patientName || "المريض",
        whenText: `${friendlyDateLong(booked.date)} الساعة ${friendlyTime(booked.time)}`,
        clinic: { name: clinicName, phone: clinicPhone || "04-253028" },
      })
    : null;
  const waLink = contactReady && booked && patientPhone
    ? (() => {
        const number = toWhatsAppNumber(patientPhone);
        return number
          ? `https://wa.me/${number}?text=${encodeURIComponent(message ?? "")}`
          : null;
      })()
    : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!clinician) return;
    const operation = form.begin(currentBookingView() && contactReady && form.owner.contact);
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch("/api/appointments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId, date, time, durationMinutes: 15,
          appointmentType: "follow_up",
          orthoReturn: { caseId, adjustmentId, fingerprint: clinician.fingerprint },
          note: "جلسة شدّ تقويم — من كابينة التقويم",
        }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) {
        if (response.status >= 500) form.uncertain();
        if (payload?.code === ORTHO_RETURN_REVIEW_CODE) setPreviewAttempt((n) => n + 1);
        onError(payload?.suggestionMessage || payload?.message || "تعذّر الحجز.");
        return;
      }
      if (!Number.isSafeInteger(payload?.id) || payload.id <= 0 || payload.patientId !== patientId
        || payload.doctorId !== clinician.id || payload.scheduledDate !== date || payload.scheduledTime !== time
        || typeof payload.doctorName !== "string" || !payload.doctorName.trim()) {
        form.uncertain();
        onError("تعذّر التحقق من الموعد المحفوظ. راجع المواعيد قبل تكرار الحجز.");
        return;
      }
      form.commit("booked", { date: payload.scheduledDate, time: payload.scheduledTime, doctorName: payload.doctorName });
      bookingView.retire();
      form.commit("booking", false);
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة الحجز. راجع المواعيد قبل تكراره."); }
    } finally {
      form.finish(operation);
    }
  };

  return (
    <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-4 shadow-xs">
      <p className="mb-1 text-sm font-black text-emerald-900">
        {booked ? "تم حجز الجلسة القادمة بنجاح" : "📅 الجلسة القادمة المقترحة"}
      </p>
      <UncertainWrite draft={form.draft} />
      {!contactReady ? <p role="status">الحجز والتذكير متوقفان حتى التحقق من بيانات المريض.</p> : null}
      {photosUploaded > 0 ? (
        <p className="mb-1 text-xs font-bold text-emerald-700">
          📷 رُفعت {photosUploaded} صورة للجلسة وحُفظت مباشرة في ألبوم الحالة.
        </p>
      ) : null}
      <p className="mb-2 text-xs text-emerald-800">
        {friendlyDateLong(booked?.date ?? suggested)} — متابعة تقويم وشد · 15 دقيقة
        {booked ? ` · الساعة ${friendlyTime(booked.time)}` : ""}
      </p>
      {booked?.doctorName ? <p className="mb-2 text-xs text-emerald-900">الموعد مع: {booked.doctorName}</p> : null}

      {booked ? (
        <>
          {contactReady && waLink && message ? (
            <div className="flex flex-wrap gap-2">
              <a href={waLink} target="_blank" rel="noopener"
                className="flex-1 rounded-xl bg-emerald-600 py-2 text-center text-xs font-black text-white hover:bg-emerald-700 transition-colors">
                أرسل تأكيد الموعد واتساب
              </a>
              <button type="button"
                onClick={() => { if (form.editable() && form.owner.contact) void navigator.clipboard?.writeText(message).catch(() => {}); }}
                className="rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-50">
                انسخ الرسالة
              </button>
            </div>
          ) : null}
          <button onClick={() => { if (form.editable()) onDismiss(); }}
            className="mt-2 w-full rounded-xl border border-emerald-300 bg-white py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-50">
            تم — إغلاق
          </button>
        </>
      ) : !booking ? (
        <div className="flex flex-wrap gap-2">
          <button disabled={!contactReady || busy || form.draft.uncertain} onClick={() => {
            if (form.editable() && !form.draft.values.get("booking") && !form.draft.values.get("booked")) setBooking(true);
          }}
            className="flex-1 rounded-xl bg-emerald-600 py-2.5 text-xs font-black text-white hover:bg-emerald-700 transition-colors">
            📅 حجز الموعد المقترح الآن
          </button>
          <button onClick={() => { if (form.editable()) onDismiss(); }}
            className="rounded-xl border border-emerald-300 bg-white px-4 py-2.5 text-xs font-bold text-emerald-700 hover:bg-emerald-50">
            لاحقًا
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="rounded-xl border border-emerald-200 bg-white p-3">
          {clinician ? <p className="mb-2 text-xs font-bold">الطبيب المسؤول: {clinician.name}</p>
            : currentPreview ? <div role="status" className="mb-2 text-xs">
              {ORTHO_RETURN_REVIEW_MESSAGE}
              {" "}<button type="button" className="underline" onClick={() => setPreviewAttempt((n) => n + 1)}>أعد التحقق من الطبيب</button>
            </div> : <p role="status" className="mb-2 text-xs">جارٍ التحقق من الطبيب المسؤول…</p>}
          <div className="mb-2 flex flex-wrap gap-2">
            <label className="min-w-[9rem] flex-1">
              <span className="mb-1 block text-[10px] font-bold text-slate-500">التاريخ المقترح</span>
              <input type="date" value={date} onChange={(event) => { if (currentBookingView()) setDate(event.target.value); }}
                aria-label="تاريخ الجلسة القادمة"
                className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
            </label>
            <label className="w-32">
              <span className="mb-1 block text-[10px] font-bold text-slate-500">الوقت</span>
              <input type="time" value={time} onChange={(event) => { if (currentBookingView()) setTime(event.target.value); }}
                aria-label="وقت الجلسة القادمة"
                className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy || form.draft.uncertain || !contactReady || !clinician || !date || !time}
              className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-black text-white disabled:opacity-50">
              {busy ? "جارٍ الحجز…" : "أكّد الحجز"}
            </button>
            <button type="button" onClick={() => {
              if (!form.editable() || !currentBookingView()) return;
              bookingView.retire(); setBooking(false);
            }}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-600">
              رجوع
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/* ═══════════════ نماذج الحالة والشدّة ═══════════════ */

type NewCaseProps = {
  patientId: number; today: string; onSaved: () => void; onError: (message: string | null) => void;
};

function NewCaseIntake({ assessmentId, assessmentChanged, ...props }: NewCaseProps & {
  assessmentId: number | null; assessmentChanged: boolean;
}) {
  const { patientId } = props;
  const [attempt, retry] = useState(0);
  const [read, setRead] = useState<{ id: number; attempt: number; arches: Arches | null } | null>(null);
  useEffect(() => {
    if (assessmentId === null || assessmentChanged) return;
    const controller = new AbortController();
    let current = true;
    const timer = setTimeout(() => {
      controller.abort();
      if (current) setRead({ id: assessmentId, attempt, arches: null });
    }, ORTHO_PARENT_READ_TIMEOUT_MS);
    void (async () => {
      try {
        const response = await fetch(`/api/patients/${patientId}/cases`, { cache: "no-store", signal: controller.signal });
        const payload: unknown = response.ok ? await response.json() : null;
        if (current && !controller.signal.aborted) {
          setRead({ id: assessmentId, attempt, arches: verifiedInvoiceOrthoArches(payload, patientId, assessmentId) });
        }
      } catch {
        if (current && !controller.signal.aborted) setRead({ id: assessmentId, attempt, arches: null });
      } finally { clearTimeout(timer); }
    })();
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [patientId, assessmentId, assessmentChanged, attempt]);

  if (assessmentChanged) return <p role="alert">تغيّرت الحالة الأولية أو توجد أكثر من حالة. راجع الحالات ثم أعد فتح النموذج؛ لم يُختَر نطاق بديل.</p>;
  if (assessmentId === null) return <NewCase {...props} />;
  if (read?.id !== assessmentId || read.attempt !== attempt) return <p role="status">جارٍ التحقق من نطاق حالة التقويم الأولية…</p>;
  if (!read.arches) return <div>
    <p role="alert">تعذّر التحقق من نطاق حالة التقويم المرتبطة بالفاتورة. لم يُفترض أي فك.</p>
    <button type="button" onClick={() => retry((value) => value + 1)} className="min-h-11 rounded-lg border border-slate-300 px-3">إعادة التحقق</button>
  </div>;
  return <NewCase {...props} invoiceAssessment={{ id: assessmentId, arches: read.arches }} />;
}

export function verifiedInvoiceOrthoArches(payload: unknown, patientId: number, id: number): Arches | null {
  if (!payload || typeof payload !== "object") return null;
  const rows = (payload as { cases?: unknown }).cases;
  if (!Array.isArray(rows)) return null;
  const matches = rows.filter((row) => row && typeof row === "object" && row.kind === "specialty" && row.id === id);
  if (matches.length !== 1) return null;
  const row = matches[0];
  if (row.patientId !== patientId || row.specialty !== "orthodontics" || row.orthoCaseId !== null
    || row.origin !== "invoice" || row.needsAssessment !== true
    || !["active", "waiting"].includes(row.status) || typeof row.site !== "string") return null;
  const scope = caseSiteScope(row.site);
  return scope === "upper" || scope === "lower" || scope === "both" ? scope : null;
}

function NewCase({ patientId, today, onSaved, onError, invoiceAssessment }: NewCaseProps & {
  invoiceAssessment?: { id: number; arches: Arches };
}) {
  const form = useOrthoDraft("new", patientId);
  const [appliance, setAppliance] = form.field<Appliance>("appliance", "fixed_metal");
  const [arches, setArches] = form.field<Arches>("arches", invoiceAssessment?.arches ?? "both");
  const [slot, setSlot] = form.field<SlotSize>("slot", "022");
  const [bracketSystem, setBracketSystem] = form.field("bracketSystem", "MBT");
  const [startDate, setStartDate] = form.field("startDate", today);
  const [plannedMonths, setPlannedMonths] = form.field("plannedMonths", "18");
  const saving = form.draft.busy;
  const scopeMismatch = invoiceAssessment !== undefined && arches !== invoiceAssessment.arches;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || form.draft.uncertain || scopeMismatch) return;
    const operation = form.begin(!form.owner.cases.some((row) => row.status === "active" || row.status === "retention"));
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch("/api/ortho", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId, appliance, arches, slot, bracketSystem, startDate,
          ...(invoiceAssessment ? { expectedAssessmentCaseId: invoiceAssessment.id } : {}),
          plannedMonths: Number(plannedMonths) || 18,
        }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) { if (response.status >= 500) form.uncertain(); onError(payload?.message ?? "تعذّر الفتح."); return; }
      onSaved();
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة الحفظ. راجع الحالة قبل تكرار الطلب."); }
    } finally {
      form.finish(operation);
    }
  };

  return (
    <form onSubmit={submit} className="rounded-2xl border border-navy-800 bg-white p-4 shadow-xs">
      <UncertainWrite draft={form.draft} />
      <h3 className="mb-3 text-sm font-black text-navy-900">فتح حالة تقويم جديدة</h3>
      {invoiceAssessment ? <p data-testid="ortho-invoice-arches" className="mb-2 text-xs text-slate-700">
        نطاق الحالة المرتبطة بالفاتورة: <strong>{ARCHES_LABEL[invoiceAssessment.arches]}</strong>. الربط لا يؤكد السداد أو الجاهزية السريرية.
      </p> : null}
      {scopeMismatch ? <p role="alert" className="mb-2 text-xs font-bold text-amber-900">النطاق المختار لا يطابق الحالة الأولية. راجع النطاق قبل الحفظ.</p> : null}
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="min-w-[9rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">الجهاز</span>
          <select value={appliance} onChange={(event) => setAppliance(event.target.value as Appliance)}
            aria-label="نوع الجهاز"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {(Object.keys(APPLIANCE_LABEL) as Appliance[]).map((value) => (
              <option key={value} value={value}>{APPLIANCE_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label className="min-w-[7rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">الفكّان</span>
          <select value={arches} onChange={(event) => setArches(event.target.value as Arches)}
            aria-label="الفكّان المعالَجان"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {(Object.keys(ARCHES_LABEL) as Arches[]).map((value) => (
              <option key={value} value={value}>{ARCHES_LABEL[value]}</option>
            ))}
          </select>
        </label>
      </div>

      {usesArchwires(appliance) ? (
        <div className="mb-2 flex flex-wrap gap-2">
          <label className="min-w-[7rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">الشقّ</span>
            <select value={slot} onChange={(event) => setSlot(event.target.value as SlotSize)}
              aria-label="مقاس الشقّ"
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
              {(Object.keys(SLOT_LABEL) as SlotSize[]).map((value) => (
                <option key={value} value={value}>{SLOT_LABEL[value]}</option>
              ))}
            </select>
          </label>
          <label className="min-w-[8rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">نظام البراكيت</span>
            <input value={bracketSystem} onChange={(event) => setBracketSystem(event.target.value)}
              aria-label="نظام البراكيت" dir="ltr"
              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-mono" />
          </label>
        </div>
      ) : null}

      <div className="mb-3 flex flex-wrap gap-2">
        <label className="min-w-[9rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">تاريخ البدء</span>
          <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)}
            aria-label="تاريخ بدء التقويم"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
        <label className="w-32">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">المدة (أشهر)</span>
          <input value={plannedMonths} onChange={(event) => setPlannedMonths(event.target.value)}
            aria-label="المدة المتوقعة" inputMode="numeric" dir="ltr"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
      </div>

      <button type="submit" disabled={saving || form.draft.uncertain || scopeMismatch}
        className="w-full rounded-xl bg-navy-800 py-2.5 text-xs font-black text-white disabled:opacity-50">
        افتح الحالة
      </button>
    </form>
  );
}

export function AdjustmentForm({ caseRow, today, wires, patientId, onSaved, onError }: {
  caseRow: OrthoCase; today: string; wires: { code: string }[]; patientId: number;
  onSaved: (result: {
    adjustmentId: number; caseId: number; doneOn: string;
    nextWeeks: number; photosUploaded: number; visitId: number | null;
  }) => void;
  onError: (message: string | null) => void;
}) {
  const form = useOrthoDraft(`adjust:${caseRow.id}`, patientId, caseRow.id);
  const [doneOn, setDoneOn] = form.field("doneOn", today);
  // Recording a session must not advance either arch without an explicit selection.
  const [upperWire, setUpperWire] = form.field("upperWire", caseRow.upperWire ?? "");
  const [lowerWire, setLowerWire] = form.field("lowerWire", caseRow.lowerWire ?? "");
  const [manualUpperMode, setManualUpperMode] = useState(false);
  const [manualLowerMode, setManualLowerMode] = useState(false);
  const previousAdjustment = caseRow.adjustments[0] ?? null;
  // The baseline stores a description, not an elastic class. Never infer one from its text.
  const baselineElasticNote = previousAdjustment ? "" : caseRow.elastics?.trim() ?? "";
  const [elastics, setElastics] = form.field<ElasticClass | "">("elastics",
    previousAdjustment?.elastics ?? (baselineElasticNote ? "" : "none"),
  );
  const [elasticNote, setElasticNote] = form.field("elasticNote", previousAdjustment ? previousAdjustment.elasticNote ?? "" : baselineElasticNote);
  const [done, setDone] = form.field("done", "");
  // Keep the existing clinical note contract. Never copy these details from a previous visit.
  const detailLabels = ["نوع الزيارة", "مرحلة المصففات", "تفاصيل التفعيل", "الأجهزة المساعدة", "تعليمات المطاطات",
    "التعاون", "الأعراض أو الأعطال", "التغير منذ الجلسة السابقة", "خطة الزيارة القادمة", "تاريخ العودة المقترح", "ملاحظات التطور"];
  const [details, setDetails] = form.field<Record<string,string>>("visitDetails", {});
  const note = detailLabels.filter(label => details[label]?.trim())
    .map(label => label + " · " + details[label].trim()).join("\n");
  const [nextWeeks, setNextWeeks] = form.field("nextWeeks", String(previousAdjustment?.nextWeeks ?? 4));
  const saving = form.draft.busy;

  const [queue, setQueue] = form.field<QueuedPhoto[]>("queue", []);
  const [stage, setStage] = form.field<PhotoStage>("stage", () =>
    suggestPhotoStage({
      date: today, startDate: caseRow.startDate, phase: caseRow.phase,
      isFirstSession: caseRow.adjustments.length === 0,
    }),
  );
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const pendingPhotoViewRef = useRef<PhotoView | "">("");

  const addFiles = (files: FileList | null) => {
    if (!files || !form.editable() || !mayUpload(form.session)) return;
    const preselectedView = pendingPhotoViewRef.current;
    pendingPhotoViewRef.current = "";
    const added: QueuedPhoto[] = [];
    for (const file of Array.from(files)) {
      const mime = (file.type || "").toLowerCase();
      const name = (file.name || "").toLowerCase();
      const likelyImage =
        mime.startsWith("image/") ||
        ((mime === "" || mime === "application/octet-stream") &&
          /\.(?:jpe?g|png|webp|bmp|tiff?|avif|heic|heif)$/i.test(name));
      if (!likelyImage) continue;
      const preview = URL.createObjectURL(file); form.draft.urls.add(preview);
      added.push({ file, preview, view: preselectedView });
    }
    if (added.length > 0) setQueue((current) => [...current, ...added]);
  };

  const appendProcedureChip = (label: string) => {
    const trimmed = done.trim();
    if (trimmed.includes(label)) return;
    setDone(trimmed ? `${trimmed} · ${label}` : label);
  };

  const applySessionTemplate = (tplId: string) => {
    const tpl = TIGHTENING_SESSION_TEMPLATES.find((t) => t.id === tplId);
    if (!tpl) return;
    setDone(tpl.proceduresAr);
    if (tpl.upperWire) setUpperWire(tpl.upperWire);
    if (tpl.lowerWire) setLowerWire(tpl.lowerWire);
    if (tpl.elastics) setElastics(tpl.elastics);
    if (tpl.elasticNote !== undefined) setElasticNote(tpl.elasticNote);
    setNextWeeks(String(tpl.nextWeeks));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!elastics) {
      if (form.editable()) onError("اختر صنف المطاطات لهذه الجلسة؛ وصف خط الأساس لا يحدّد الصنف تلقائيًا.");
      return;
    }
    if (note.length > 300 || done.trim().length > 400) {
      if (form.editable()) onError("اختصر تفاصيل الجلسة إلى 300 حرف وما نُفّذ إلى 400 حرف لحفظ النص كاملاً.");
      return;
    }
    const operation = form.begin((caseRow.status === "active" || caseRow.status === "retention") &&
      form.session?.effectivePermissions?.canRecordOrthoAdjustment !== false &&
      (form.session?.role !== "doctor" || form.session.permissions?.blockOrthoDailyAdjustment !== true));
    if (!operation) return;
    const submittedPhotos = [...queue];
    onError(null);
    try {
      const response = await fetch(`/api/ortho/${caseRow.id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doneOn, phase: doneOn === today ? caseRow.phase : null, upperWire, lowerWire, elastics, elasticNote, done,
          ...(note ? { note } : {}), nextWeeks: Number(nextWeeks) || 4 }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) {
        if (response.status >= 500) form.uncertain();
        onError(payload?.message ?? "تعذّر التسجيل."); return;
      }
      const adjustmentId = payload?.id;
      if (!Number.isSafeInteger(adjustmentId) || adjustmentId <= 0) {
        form.uncertain(); onError("تم قبول الطلب دون مرجع شدّة يمكن التحقق منه. راجع السجل قبل أي محاولة جديدة."); return;
      }
      const visitId = Number.isInteger(payload?.visitId) && payload.visitId > 0 ? Number(payload.visitId) : null;
      let uploaded = 0; let failed = 0;
      for (const photo of submittedPhotos) {
        if (!form.current(operation)) return;
        // A refresh is not authority to start another command. Preserve the
        // queued files and the no-replay latch if the submitted chain is interrupted.
        if (!form.caseGranted() || !mayUpload(form.session)) {
          form.uncertain(); onError("سُجّلت الشدّة؛ توقف رفع الصور حتى مراجعة الصلاحية والسجل. لا تعِد تسجيل الشدّة."); return;
        }
        try {
          const uploadForm = new FormData();
          uploadForm.set("file", photo.file);
          uploadForm.set("kind", "photo");
          uploadForm.set("title", `صورة جلسة ${friendlyDateLong(doneOn)}`);
          uploadForm.set("takenOn", doneOn);
          uploadForm.set("orthoCaseId", String(caseRow.id));
          uploadForm.set("adjustmentId", String(adjustmentId));
          uploadForm.set("photoStage", stage);
          if (photo.view) uploadForm.set("photoView", photo.view);
          const upload = await fetch(`/api/patients/${patientId}/documents`, { method: "POST", body: uploadForm });
          if (!form.checkHeaders(upload, operation)) return;
          if (upload.ok) uploaded++; else failed++;
        } catch {
          if (!form.current(operation)) return;
          failed++;
        }
      }
      if (!form.current(operation)) return;
      if (failed > 0) onError(`رُفعت ${uploaded} صورة وفشل ${failed} — أعد المحاولة من المستندات.`);
      for (const photo of submittedPhotos) form.release(photo.preview);
      form.commit("queue", []);
      onSaved({ adjustmentId, caseId: caseRow.id, doneOn, nextWeeks: Number(nextWeeks) || 4, photosUploaded: uploaded, visitId });
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة تسجيل الشدّة. راجع السجل قبل تكرارها."); }
    } finally { form.finish(operation); }
  };

  const baseOptions = [...new Set([...wires.map((wire) => wire.code),
    upperWire, lowerWire, caseRow.upperWire, caseRow.lowerWire].filter(Boolean) as string[])];
  const baseOptionSet = new Set(baseOptions);
  const groupedCatalogWires = (Object.keys(WIRE_ALLOY_LABELS) as WireAlloyGroup[])
    .map((groupKey) => ({
      groupKey,
      label: WIRE_ALLOY_LABELS[groupKey].ar,
      items: ARCHWIRE_CATALOG.filter(
        (item) =>
          (caseRow.slot === "018" ? item.slots.includes("018") : item.slots.includes("022")) &&
          item.alloyGroup === groupKey &&
          !baseOptionSet.has(item.code),
      ),
    }))
    .filter((g) => g.items.length > 0);
  const options = [...baseOptions, ...groupedCatalogWires.flatMap((g) => g.items.map((i) => i.code))];
  const suggestedNextUpper = usesArchwires(caseRow.appliance) ? suggestNextArchwire(caseRow.slot, upperWire || caseRow.upperWire, options) : null;
  const suggestedNextLower = usesArchwires(caseRow.appliance) ? suggestNextArchwire(caseRow.slot, lowerWire || caseRow.lowerWire, options) : null;

  const savedPhotoHistory = savedFullPhotoSetHistory({
    patientId, orthoCaseId: caseRow.id, adjustments: caseRow.adjustments, today, asOfDate: doneOn,
    photosVisible: form.caseGranted() ? caseRow.photosVisible : undefined,
  });
  const fullSet = savedPhotoHistory.status === "ready" ? fullPhotoSetCheck({
    sessionDate: doneOn,
    startDate: caseRow.startDate,
    lastFullSetDate: savedPhotoHistory.latest?.takenOn ?? null,
    intervalMonths: 6,
    phase: caseRow.phase,
    // This is only the prospective queue; it never establishes saved history.
    capturedViews: queue.map((photo) => photo.view).filter((view): view is PhotoView => view !== ""),
  }) : null;

  return (
    <form onSubmit={submit} className="rounded-2xl border border-brand-orange bg-orange-50/50 p-4 shadow-xs space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-black text-slate-800">تسجيل شدّة وتعديل جديد</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="تطبيق قالب جلسة سريع"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) applySessionTemplate(e.target.value);
              e.target.value = "";
            }}
            className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-navy-900"
          >
            <option value="">⚡ تطبيق قالب جلسة سريع…</option>
            {TIGHTENING_SESSION_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>{tpl.nameAr}</option>
            ))}
          </select>
          {previousAdjustment ? (
            <button
              type="button"
              onClick={() => {
                if (previousAdjustment.done) setDone(previousAdjustment.done);
                if (previousAdjustment.elasticNote) setElasticNote(previousAdjustment.elasticNote);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              نسخ الجلسة السابقة
            </button>
          ) : null}
        </div>
      </div>
      <UncertainWrite draft={form.draft} />

      {usesArchwires(caseRow.appliance) ? (
        <div className="mb-2 flex flex-wrap gap-2">
          <div className="min-w-[11rem] flex-1 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="block text-[10px] font-bold text-slate-500">
                السلك العلوي {caseRow.upperWire ? `(الحالي ${caseRow.upperWire})` : ""}
              </span>
              <button
                type="button"
                onClick={() => setManualUpperMode((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold border transition-colors ${
                  manualUpperMode
                    ? "border-navy-800 bg-navy-900 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {manualUpperMode ? "📋 القائمة" : "✏️ يدوي"}
              </button>
            </div>
            {manualUpperMode ? (
              <input
                type="text"
                value={upperWire}
                maxLength={64}
                onChange={(event) => setUpperWire(event.target.value)}
                aria-label="إدخال السلك العلوي يدويًا"
                placeholder="اكتب السلك يدويًا (مثال: 0.016×0.022 BioForce)"
                dir="ltr"
                className="w-full rounded-lg border border-navy-400 bg-white px-2 py-1.5 text-xs font-mono"
              />
            ) : (
              <select
                value={upperWire}
                onChange={(event) => {
                  if (event.target.value === "__manual__") {
                    setManualUpperMode(true);
                    return;
                  }
                  setUpperWire(event.target.value);
                }}
                aria-label="السلك العلوي"
                dir="ltr"
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"
              >
                <option value="">— بلا تغيير —</option>
                {baseOptions.map((code) => <option key={code} value={code}>{code}</option>)}
                {groupedCatalogWires.map((group) => (
                  <optgroup key={group.groupKey} label={group.label}>
                    {group.items.map((item) => (
                      <option key={item.code} value={item.code} title={item.indicationAr}>
                        {item.code}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__manual__">✏️ إدخال سلك مخصّص يدويًا…</option>
              </select>
            )}
            {suggestedNextUpper && suggestedNextUpper !== upperWire && (
              <button
                type="button"
                onClick={() => {
                  setUpperWire(suggestedNextUpper);
                  setManualUpperMode(false);
                }}
                className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
              >
                ترقية مقترحة: <span dir="ltr" className="font-mono">{suggestedNextUpper}</span>
              </button>
            )}
          </div>
          <div className="min-w-[11rem] flex-1 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="block text-[10px] font-bold text-slate-500">
                السلك السفلي {caseRow.lowerWire ? `(الحالي ${caseRow.lowerWire})` : ""}
              </span>
              <button
                type="button"
                onClick={() => setManualLowerMode((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold border transition-colors ${
                  manualLowerMode
                    ? "border-navy-800 bg-navy-900 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {manualLowerMode ? "📋 القائمة" : "✏️ يدوي"}
              </button>
            </div>
            {manualLowerMode ? (
              <input
                type="text"
                value={lowerWire}
                maxLength={64}
                onChange={(event) => setLowerWire(event.target.value)}
                aria-label="إدخال السلك السفلي يدويًا"
                placeholder="اكتب السلك يدويًا (مثال: 0.017×0.025 Gummetal)"
                dir="ltr"
                className="w-full rounded-lg border border-navy-400 bg-white px-2 py-1.5 text-xs font-mono"
              />
            ) : (
              <select
                value={lowerWire}
                onChange={(event) => {
                  if (event.target.value === "__manual__") {
                    setManualLowerMode(true);
                    return;
                  }
                  setLowerWire(event.target.value);
                }}
                aria-label="السلك السفلي"
                dir="ltr"
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"
              >
                <option value="">— بلا تغيير —</option>
                {baseOptions.map((code) => <option key={code} value={code}>{code}</option>)}
                {groupedCatalogWires.map((group) => (
                  <optgroup key={group.groupKey} label={group.label}>
                    {group.items.map((item) => (
                      <option key={item.code} value={item.code} title={item.indicationAr}>
                        {item.code}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__manual__">✏️ إدخال سلك مخصّص يدويًا…</option>
              </select>
            )}
            {suggestedNextLower && suggestedNextLower !== lowerWire && (
              <button
                type="button"
                onClick={() => {
                  setLowerWire(suggestedNextLower);
                  setManualLowerMode(false);
                }}
                className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
              >
                ترقية مقترحة: <span dir="ltr" className="font-mono">{suggestedNextLower}</span>
              </button>
            )}
          </div>
        </div>
      ) : null}

      {baselineElasticNote ? (
        <p role="status" data-testid="adjustment-baseline-elastics"
          className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
          وصف المطاطات المحفوظ في خط الأساس: {baselineElasticNote}.
          اختر الصنف لهذه الجلسة، أو «بلا مطاطات» إذا لم تعد تُستخدم. لا يُستنتج الصنف من الوصف.
        </p>
      ) : null}
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="min-w-[8rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">المطاطات</span>
          <select value={elastics} onChange={(event) => {
            const value = event.target.value as ElasticClass | "";
            setElastics(value);
            if (value === "none") setElasticNote("");
          }}
            aria-label="صنف المطاطات" required
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {baselineElasticNote ? <option value="">— اختر الصنف دون تغيير الوصف المحفوظ —</option> : null}
            {(Object.keys(ELASTIC_LABEL) as ElasticClass[]).map((value) => (
              <option key={value} value={value}>{ELASTIC_LABEL[value]}</option>
            ))}
          </select>
        </label>
        {elastics !== "none" || elasticNote ? (
          <label className="min-w-[9rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">وصف المطاطات</span>
            <input value={elasticNote} onChange={(event) => setElasticNote(event.target.value)}
              aria-label="وصف المطاطات" placeholder="3/16 خفيفة — ليلًا"
              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
          </label>
        ) : null}
      </div>

      <label className="mb-1 block">
        <span className="mb-1 block text-[10px] font-bold text-slate-500">ما نُفّذ</span>
        <input value={done} onChange={(event) => setDone(event.target.value)}
          aria-label="ما نُفّذ في الشدّة" placeholder="تبديل السلك وربط الأربطة وتثبيت المطاطات"
          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs" />
      </label>

      <details className="mb-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
        <summary className="cursor-pointer text-xs font-bold text-navy-900">تفاصيل الجلسة والمتابعة</summary>
        <p className="my-2 text-xs text-slate-600">تُحفظ البنود المعبأة في ملاحظة الشدّة. تاريخ العودة المقترح لا يحجز موعدًا.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {detailLabels.map(label => <label key={label} className="text-xs text-slate-700">
            {label}
            <input type={label === "تاريخ العودة المقترح" ? "date" : "text"} aria-label={label}
              value={details[label] ?? ""} maxLength={300}
              onChange={event => setDetails({ ...details, [label]: event.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5" />
          </label>)}
        </div>
        <p aria-live="polite" className={note.length > 300 ? "text-xs text-red-700" : "text-xs text-slate-600"}>
          {note.length} من 300 حرف مع العناوين
        </p>
      </details>
      {/* Classic Chairside Quick-Procedure, Auxiliaries & Cooperation Chips (collapsible to preserve compact mobile viewport) */}
      <details className="mb-1.5 rounded-xl border border-slate-200 bg-white/90 px-2.5 py-1.5">
        <summary className="cursor-pointer text-[10px] font-bold text-slate-600">
          إجراءات ومساعدات وتعاون سريعة (انقر للفتح والإضافة إلى «ما نُفّذ»)
        </summary>
        <div className="mt-1.5 space-y-1.5">
          <div className="flex flex-wrap gap-1">
            {TIGHTENING_AUX_CHIPS.map((chip) => {
              const active = done.includes(chip.label);
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => appendProcedureChip(chip.label)}
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                    active
                      ? "border-navy-800 bg-navy-900 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  + {chip.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100">
            {TIGHTENING_COOPERATION_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => appendProcedureChip(chip.label)}
                className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${chip.tone}`}
              >
                + {chip.label}
              </button>
            ))}
          </div>
        </div>
      </details>

      {/* صور الجلسة */}
      <div className="mb-2 rounded-xl border border-slate-200 bg-white p-3">
        <p className="mb-1.5 text-xs font-black text-slate-700">📷 صور الجلسة والكاميرا</p>
        {caseRow.photosVisible === false ? (
          <p role="status" className="mb-1.5 text-[10px] text-slate-600">
            صور الجلسات السابقة محجوبة حسب صلاحياتك؛ لا يمكن تقييم اكتمال التوثيق الصوري.
          </p>
        ) : null}
        {savedPhotoHistory.status === "unknown" && caseRow.photosVisible !== false ? (
          <p role="status" data-testid="ortho-photo-history-unknown" className="mb-1.5 text-[10px] text-slate-600">
            تعذّر تأكيد اكتمال مجموعات الصور المحفوظة من البيانات المتاحة؛ لا يعني ذلك عدم وجود صور.
          </p>
        ) : null}
        {queue.length > 0 ? (
          <p data-testid="ortho-photo-queue-preview" className="mb-1.5 text-[10px] text-slate-500">
            الصور المختارة معاينة فقط؛ لا تُعد مجموعة محفوظة حتى تظهر في السجل بعد نجاح الرفع.
          </p>
        ) : null}
        {fullSet?.required ? (
          <p className="mb-1.5 rounded-lg bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800">
            {fullSet.reason}
            {fullSet.missingViews.length > 0 ? ` — ناقص: ${fullSet.missingViews.map((view) => PHOTO_VIEW_LABEL[view]).join("، ")}` : ""}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={saving || form.draft.uncertain || !mayUpload(form.session)} onClick={() => { if (form.editable() && mayUpload(form.session)) { pendingPhotoViewRef.current = ""; cameraInput.current?.click(); } }}
            className="min-w-[10rem] flex-1 rounded-xl bg-navy-800 py-2.5 text-xs font-black text-white hover:bg-navy-900">
            📷 التقط بالكاميرا الآن
          </button>
          <button type="button" disabled={saving || form.draft.uncertain || !mayUpload(form.session)} onClick={() => { if (form.editable() && mayUpload(form.session)) { pendingPhotoViewRef.current = ""; galleryInput.current?.click(); } }}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50">
            اختيار من المعرض
          </button>
        </div>

        {/* Classic Chairside Guided Photo View Capture Slots (single-line scroll on mobile) */}
        <div className="mt-1.5 flex items-center gap-1 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[10px] font-bold text-slate-500">التقاط موجّه:</span>
          {TIGHTENING_GUIDED_PHOTO_SLOTS.map((slotItem) => {
            const captured = queue.some((q) => q.view === slotItem.view);
            return (
              <button
                key={slotItem.view}
                type="button"
                disabled={saving || form.draft.uncertain || !mayUpload(form.session)}
                onClick={() => {
                  if (form.editable() && mayUpload(form.session)) {
                    pendingPhotoViewRef.current = slotItem.view;
                    cameraInput.current?.click();
                  }
                }}
                className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                  captured
                    ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {captured ? "✓ " : "📷 "}
                {slotItem.label}
              </button>
            );
          })}
        </div>

        <input ref={cameraInput} type="file" accept="image/*" capture="environment"
          aria-label="كاميرا الجلسة" className="sr-only"
          onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
        <input ref={galleryInput} type="file" accept="image/*" multiple
          aria-label="اختيار صور" className="sr-only"
          onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />

        <label className="mt-2 block">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">دور الصور المرفوعة</span>
          <select value={stage} onChange={(event) => setStage(event.target.value as PhotoStage)}
            aria-label="دور صور الجلسة"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {(Object.keys(PHOTO_STAGE_LABEL) as PhotoStage[]).map((value) => (
              <option key={value} value={value}>{PHOTO_STAGE_LABEL[value]}</option>
            ))}
          </select>
        </label>

        {queue.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {queue.map((photo, index) => (
              <li key={photo.preview} className="flex items-center gap-2 rounded-lg bg-slate-50 p-1.5">
                <img src={photo.preview} alt="صورة الجلسة" className="h-12 w-12 rounded-lg object-cover" />
                <select value={photo.view}
                  onChange={(event) => {
                    const view = event.target.value as PhotoView | "";
                    setQueue((current) => current.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, view } : row));
                  }}
                  aria-label="وجه الصورة"
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px]">
                  <option value="">— وجه الصورة (اختياري) —</option>
                  {(Object.keys(PHOTO_VIEW_LABEL) as PhotoView[]).map((view) => (
                    <option key={view} value={view}>{PHOTO_VIEW_LABEL[view]}</option>
                  ))}
                </select>
                <button type="button"
                  onClick={() => {
                    if (!form.editable()) return;
                    form.release(photo.preview);
                    setQueue((current) => current.filter((_, rowIndex) => rowIndex !== index));
                  }}
                  className="text-[11px] font-bold text-red-500">حذف</button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="mb-2 flex flex-wrap gap-2">
        <label className="min-w-[9rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">تاريخ الشدّة</span>
          <input type="date" value={doneOn} onChange={(event) => setDoneOn(event.target.value)}
            aria-label="تاريخ الشدّة"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
        <label className="w-36">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">القادمة بعد (أسابيع)</span>
          <input value={nextWeeks} onChange={(event) => setNextWeeks(event.target.value)}
            aria-label="أسابيع حتى الشدّة القادمة" inputMode="numeric" dir="ltr"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono" />
        </label>
        <div className="flex flex-wrap items-end gap-1 pb-0.5">
          {([2, 3, 4, 6, 8] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setNextWeeks(String(w))}
              className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${
                nextWeeks === String(w)
                  ? "border-navy-800 bg-navy-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              {w} أ
            </button>
          ))}
        </div>
      </div>

      <p className="mb-2 text-[10px] text-slate-500">
        الموعد المقترح: {friendlyDateLong(nextAdjustmentDate(doneOn, Number(nextWeeks) || 4))}
      </p>

      <button type="submit" disabled={saving || form.draft.uncertain}
        className="w-full rounded-xl bg-brand-orange py-2.5 text-xs font-black text-white hover:bg-amber-600 disabled:opacity-50">
        {saving ? "جارٍ الحفظ والرفع…" : "احفظ الشدّة والصور"}
      </button>
    </form>
  );
}

/* ═══════════════ مقارنة Before / Progress / After ═══════════════ */

export function OrthoComparison({ photosVisible, ...props }: {
  patientId: number; orthoCaseId: number; photosVisible?: boolean;
}) {
  if (photosVisible === false) {
    return (
      <p role="status" className="text-xs text-slate-600">
        صور الجلسات محجوبة حسب صلاحياتك. لا يمكن تحديد وجود الصور أو مقارنة مراحلها من هذا العرض.
      </p>
    );
  }
  return <OrthoComparisonContent {...props} />;
}

function OrthoComparisonContent({ patientId, orthoCaseId }: { patientId: number; orthoCaseId: number }) {
  const [photos, setPhotos] = useState<StagePhoto[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/patients/${patientId}/documents`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error("تعذّر التحميل.");
      const documents = (payload.documents ?? []) as {
        id: number; isImage: boolean; orthoCaseId: number | null;
        photoStage: string | null; photoView: string | null;
        takenOn: string | null; uploadedAt: string;
      }[];
      setPhotos(documents
        .filter((document) => document.orthoCaseId === orthoCaseId && document.isImage)
        .map((document) => ({
          id: document.id,
          stage: (document.photoStage ?? "progress") as PhotoStage,
          view: (document.photoView ?? null) as PhotoView | null,
          takenOn: document.takenOn,
          uploadedAt: document.uploadedAt,
        })));
    } catch {
      setPhotos([]);
    } finally {
      setLoading(false);
    }
  }, [patientId, orthoCaseId]);

  useEffect(() => { void load(); }, [load]);

  const columns = useMemo(() => buildComparison(photos), [photos]);
  const withPhotos = columns.filter((column) => column.count > 0);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-xs font-black text-navy-900 flex items-center gap-1.5">
          <span>📸</span> التوثيق الفوتوغرافي ومقارنة المراحل (Before / Progress / After)
        </h4>
        <span className="text-[10px] text-slate-500 font-bold">
          {photos.length} صورة مسجلة
        </span>
      </div>

      {loading ? (
        <p className="text-xs text-slate-400">جارٍ التحميل…</p>
      ) : withPhotos.length < 2 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500 text-center">
          التقط صورًا في مراحل التقويم المختلفة (ما قبل العلاج، أثناء الشدّات، وبعد العلاج) لتفعيل المقارنة التطورية الفورية.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {withPhotos.map((column) => (
            <div key={column.stage} className="text-center rounded-xl bg-slate-50 p-2 border border-slate-100">
              <p className="mb-1 text-[11px] font-bold text-slate-700">{column.label}</p>
              {column.featured ? (
                <a href={`/api/documents/${column.featured.id}`} target="_blank" rel="noopener">
                  <img src={`/api/documents/${column.featured.id}`}
                    alt={column.label}
                    className="aspect-square w-full rounded-xl bg-slate-900 object-cover" />
                </a>
              ) : (
                <div className="aspect-square w-full rounded-xl bg-slate-200" />
              )}
              <p className="mt-1 text-[10px] text-slate-500">{column.count} صورة</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ═══════════════ (CASE-1) الحالة السابقة (قبل النظام) ═══════════════ */

function LegacyBaselineSummary({ row }: { row: OrthoCase }) {
  return (
    <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-950">
      <p className="font-extrabold">
        حالة سابقة سُجّلت
        {row.baselineRecordedAt ? ` في ${friendlyDateLong(row.baselineRecordedAt.slice(0, 10))}` : ""}
        {" "}— لا فواتير ولا زيارات قبلها في النظام.
      </p>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {row.responsibleDoctorName ? <span>الطبيب المسؤول: <b>{row.responsibleDoctorName}</b></span> : null}
        {row.elastics ? <span>المطاطات: <b>{row.elastics}</b></span> : null}
        {row.legacyFinancialMode ? (
          <span>المال قبل النظام: <b>{LEGACY_FINANCIAL_LABEL[row.legacyFinancialMode]}</b></span>
        ) : null}
      </div>
      {row.legacyFinancialMode ? (
        <p className="mt-1 text-amber-800">{LEGACY_FINANCIAL_HINT[row.legacyFinancialMode]}</p>
      ) : null}
      {row.remainingObjectives ? (
        <p className="mt-1 whitespace-pre-line"><b>الأهداف المتبقية:</b> {row.remainingObjectives}</p>
      ) : null}
    </div>
  );
}

function CaseResponsibleDoctor({ name, canAssign, disabled, onAssign }: {
  name: string | null; canAssign: boolean; disabled: boolean; onAssign: (doctorId: number) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [doctors, setDoctors] = useState<{ id: number; name: string }[] | null>(null);
  const [selected, select] = useState("");
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!open || !canAssign) return;
    const controller = new AbortController();
    void fetch("/api/parties?kind=doctor", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error("Unavailable");
      const payload = await response.json();
      const rows: unknown = Array.isArray(payload) ? payload : payload.balances;
      if (!Array.isArray(rows)) throw new Error("Unavailable");
      if (!controller.signal.aborted) setDoctors(rows.filter(row =>
        typeof row?.id === "number" && row.id > 0 && typeof row?.name === "string" &&
        row.name.trim() && row.isActive !== false,
      ));
    }).catch(() => { if (!controller.signal.aborted) fail(true); });
    return () => controller.abort();
  }, [open, canAssign]);
  const close = () => { setOpen(false); setDoctors(null); select(""); fail(false); };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-700">
      <span>الطبيب المسؤول: <strong>{name || "غير معيّن"}</strong></span>
      {canAssign && !open ? <button type="button" disabled={disabled} onClick={() => setOpen(true)}
        className="min-h-11 rounded-lg border border-navy-200 bg-white px-3 font-bold text-navy-900 disabled:opacity-50">
        {name ? "تغيير الطبيب المسؤول" : "تعيين الطبيب المسؤول"}
      </button> : null}
      {canAssign && open ? <form className="flex flex-wrap items-center gap-2" onSubmit={async (event) => {
        event.preventDefault();
        const doctorId = Number(selected);
        if (!disabled && doctors?.some(doctor => doctor.id === doctorId) && await onAssign(doctorId)) close();
      }}>
        {failed ? <span role="alert">تعذّر تحميل قائمة الأطباء. أغلقها وحاول مجددًا.</span> : null}
        <select aria-label="اختيار الطبيب المسؤول" value={selected} onChange={(event) => select(event.target.value)}
          disabled={disabled || !doctors?.length} className="min-h-11 max-w-full rounded-lg border bg-white px-2">
          <option value="">{doctors === null ? "جارٍ تحميل الأطباء…" : doctors.length ? "اختر طبيبًا" : "لا أطباء متاحون"}</option>
          {doctors?.map(doctor => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
        </select>
        <button type="submit" disabled={disabled || !selected} className="min-h-11 rounded-lg bg-navy-900 px-3 font-bold text-white disabled:opacity-50">حفظ الطبيب</button>
        <button type="button" disabled={disabled} onClick={close} className="min-h-11 rounded-lg border px-3">إلغاء</button>
      </form> : null}
    </div>
  );
}

function LegacyBaselineForm({ patientId, today, onSaved, onError }: {
  patientId: number; today: string; onSaved: () => void; onError: (message: string | null) => void;
}) {
  const form = useOrthoDraft("baseline", patientId);
  const [appliance, setAppliance] = form.field<Appliance>("appliance", "fixed_metal");
  const [arches, setArches] = form.field<Arches>("arches", "both");
  const [slot, setSlot] = form.field<SlotSize>("slot", "022");
  const [phase, setPhase] = form.field<OrthoPhase>("phase", "working");
  const [upperWire, setUpperWire] = form.field("upperWire", "");
  const [lowerWire, setLowerWire] = form.field("lowerWire", "");
  const [elastics, setElastics] = form.field("elastics", "");
  const [monthsElapsed, setMonthsElapsed] = form.field("monthsElapsed", "6");
  const [monthsRemaining, setMonthsRemaining] = form.field("monthsRemaining", "12");
  const [financialMode, setFinancialMode] = form.field<LegacyFinancialMode | "">("financialMode", "");
  const [objectives, setObjectives] = form.field("objectives", "");
  const [doctorId, setDoctorId] = form.field("doctorId", "");
  const [doctors, setDoctors] = useState<{ id: number; name: string }[]>([]);
  const saving = form.draft.busy;

  useEffect(() => {
    let alive = true;
    void fetch("/api/parties?kind=doctor", { cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (!alive || !payload) return;
        const list = Array.isArray(payload) ? payload : payload.balances ?? [];
        setDoctors(list.map((one: { id: number; name: string }) => ({ id: one.id, name: one.name })));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const elapsedNumber = Number(monthsElapsed);
  const derivedStart = Number.isInteger(elapsedNumber) && elapsedNumber >= 0 && elapsedNumber <= 120
    ? monthsBefore(today, elapsedNumber) : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || form.draft.uncertain) return;
    if (!financialMode) { onError("اختر كيف عومل المال قبل النظام."); return; }
    const operation = form.begin((form.session?.role === "admin" || form.session?.role === "doctor") && !form.owner.cases.some((row) => row.status === "active" || row.status === "retention"));
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch("/api/ortho/baseline", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId, appliance, arches, slot, phase, upperWire, lowerWire, elastics,
          monthsElapsed: Number(monthsElapsed), monthsRemaining: Number(monthsRemaining),
          financialMode, remainingObjectives: objectives,
          responsibleDoctorId: doctorId ? Number(doctorId) : null,
        }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) { if (response.status >= 500) form.uncertain(); onError(payload?.message ?? "تعذّر التسجيل."); return; }
      onSaved();
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة الحفظ. راجع الحالة قبل تكرار الطلب."); }
    } finally {
      form.finish(operation);
    }
  };

  const field = "w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs";
  const label = "mb-1 block text-[10px] font-bold text-slate-500";

  return (
    <form onSubmit={submit} className="rounded-2xl border border-amber-300 bg-white p-4 shadow-xs">
      <UncertainWrite draft={form.draft} />
      <h3 className="text-sm font-black text-navy-900">تسجيل حالة سابقة (قبل النظام)</h3>
      <p className="mb-3 text-[11px] text-slate-500">
        لقطةٌ لحال العلاج اليوم — لا تُنشأ فواتير ولا زيارات عن الماضي.
      </p>

      <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label>
          <span className={label}>الجهاز</span>
          <select value={appliance} onChange={(event) => setAppliance(event.target.value as Appliance)}
            aria-label="نوع الجهاز" className={field}>
            {(Object.keys(APPLIANCE_LABEL) as Appliance[]).map((value) => (
              <option key={value} value={value}>{APPLIANCE_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>الفكّان</span>
          <select value={arches} onChange={(event) => setArches(event.target.value as Arches)}
            aria-label="الفكّان المعالَجان" className={field}>
            {(Object.keys(ARCHES_LABEL) as Arches[]).map((value) => (
              <option key={value} value={value}>{ARCHES_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>الشقّ</span>
          <select value={slot} onChange={(event) => setSlot(event.target.value as SlotSize)}
            aria-label="مقاس الشقّ" className={field}>
            {(Object.keys(SLOT_LABEL) as SlotSize[]).map((value) => (
              <option key={value} value={value}>{SLOT_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>المرحلة الحالية</span>
          <select value={phase} onChange={(event) => setPhase(event.target.value as OrthoPhase)}
            aria-label="المرحلة الحالية" className={field}>
            {PHASE_ORDER.map((value) => <option key={value} value={value}>{PHASE_LABEL[value]}</option>)}
          </select>
        </label>
      </div>

      <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label>
          <span className={label}>السلك العلوي الحالي</span>
          <input value={upperWire} onChange={(event) => setUpperWire(event.target.value)} list="legacy-wires"
            aria-label="السلك العلوي الحالي" dir="ltr" className={`${field} font-mono`} />
        </label>
        <label>
          <span className={label}>السلك السفلي الحالي</span>
          <input value={lowerWire} onChange={(event) => setLowerWire(event.target.value)} list="legacy-wires"
            aria-label="السلك السفلي الحالي" dir="ltr" className={`${field} font-mono`} />
        </label>
        <label>
          <span className={label}>منذ كم شهرًا بدأ</span>
          <input value={monthsElapsed} onChange={(event) => setMonthsElapsed(event.target.value)}
            aria-label="الأشهر المنقضية" inputMode="numeric" dir="ltr" className={field} />
        </label>
        <label>
          <span className={label}>الأشهر المتبقية</span>
          <input value={monthsRemaining} onChange={(event) => setMonthsRemaining(event.target.value)}
            aria-label="الأشهر المتبقية" inputMode="numeric" dir="ltr" className={field} />
        </label>
      </div>
      <datalist id="legacy-wires">
        {wiresFor(slot).map((wire) => <option key={wire.code} value={wire.code} />)}
      </datalist>
      {derivedStart ? (
        <p className="mb-2 text-[11px] text-slate-500">بدء تقريبي: {friendlyDateLong(derivedStart)}</p>
      ) : null}

      <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label>
          <span className={label}>المطاطات الحالية</span>
          <input value={elastics} onChange={(event) => setElastics(event.target.value)}
            aria-label="المطاطات الحالية" placeholder="صنف ثانٍ 3/16 — ليلًا" className={field} />
        </label>
        <label>
          <span className={label}>الطبيب المسؤول</span>
          <select value={doctorId} onChange={(event) => setDoctorId(event.target.value)}
            aria-label="الطبيب المسؤول" className={field}>
            <option value="">— الطبيب الذي يسجّل —</option>
            {doctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
          </select>
        </label>
      </div>

      <label className="mb-2 block">
        <span className={label}>كيف عومل المال قبل النظام</span>
        <select value={financialMode} onChange={(event) => setFinancialMode(event.target.value as LegacyFinancialMode | "")}
          aria-label="النظام المالي السابق" className={field}>
          <option value="">— اختر —</option>
          {LEGACY_FINANCIAL_MODES.map((mode) => <option key={mode} value={mode}>{LEGACY_FINANCIAL_LABEL[mode]}</option>)}
        </select>
      </label>
      {financialMode ? (
        <p className="mb-2 rounded-lg bg-sky-50 px-2 py-1 text-[11px] text-sky-900">{LEGACY_FINANCIAL_HINT[financialMode]}</p>
      ) : null}

      <label className="mb-3 block">
        <span className={label}>الأهداف المتبقية</span>
        <textarea value={objectives} onChange={(event) => setObjectives(event.target.value)} rows={2}
          aria-label="الأهداف المتبقية" placeholder="إغلاق فراغ القلع العلوي، تصحيح الخط المتوسط…" className={field} />
      </label>

      <button type="submit" disabled={saving || form.draft.uncertain}
        className="w-full rounded-xl bg-navy-800 py-2.5 text-xs font-black text-white disabled:opacity-50">
        {saving ? "جارٍ التسجيل…" : "سجّل الحالة السابقة"}
      </button>
    </form>
  );
}


/** The new planning UI shares the existing case-owner draft and mutation guard. */
function OrthoStrategyPanel({ patientId, caseRow }: { patientId: number; caseRow: OrthoCase }) {
  const life = useOrthoDraft(`strategy:${caseRow.id}`, patientId, caseRow.id);
  const [, redrawStrategy] = useState(0);
  useLayoutEffect(() => {
    const notify = () => { if (life.viewActive()) redrawStrategy(value => value + 1); };
    return life.draft.strategyView.subscribe(notify);
  }, [life]);
  const notifyStrategy = (refresh = false) => {
    if (!life.caseGranted() || !life.draft.active) return;
    life.draft.strategyView.notify(refresh);
  };
  const [document, setDocument] = life.field("document", "");
  const [problemLabel, setProblemLabel] = life.field("problemLabel", "");
  const [problemSite, setProblemSite] = life.field("problemSite", "");
  const lifetime: StrategyLifetime = {
    identity: life.draft, active: life.viewActive, editable: life.editable, denied: () => life.owner.deny(),
    busy: life.draft.busy, uncertain: life.draft.uncertain, dirty: life.draft.dirty,
    readVersion: life.draft.strategyView.readVersion, refresh: () => notifyStrategy(true),
    values: { document, problemLabel, problemSite },
    change: (field, value) => ({ document: setDocument, problemLabel: setProblemLabel, problemSite: setProblemSite })[field](value),
    settle: (field, value) => { life.settle(field, value); notifyStrategy(); },
    begin: () => {
      const operation = life.begin(life.session?.role === "doctor" || life.session?.role === "admin");
      if (!operation) return null;
      return { current: () => life.current(operation), checkHeaders: response => life.checkHeaders(response, operation),
        markUncertain: () => { life.uncertain(); notifyStrategy(); },
        finish: () => { life.finish(operation); notifyStrategy(); } };
    },
    beginRetry: () => {
      const operation = life.beginRetry(life.session?.role === "doctor" || life.session?.role === "admin");
      if (!operation) return null;
      return { current: () => life.current(operation), checkHeaders: response => life.checkHeaders(response, operation),
        markUncertain: () => { life.uncertain(); notifyStrategy(); },
        finish: () => { life.finish(operation); notifyStrategy(); } };
    },
  };
  return <OrthoTreatmentStrategy patientId={patientId} orthoCaseId={caseRow.id}
    caseTitle={`تقويم ${(caseRow.appliance === null ? "الجهاز غير مسجل" : APPLIANCE_LABEL[caseRow.appliance])} · ${(caseRow.arches === null ? "نطاق العلاج غير مسجل" : ARCHES_LABEL[caseRow.arches])}`} lifetime={lifetime} />;
}

/** Dedicated assessment lifetime survives parent reads and pillar remounts.
 * It never uses the strategy document or acknowledges a write from GET. */
function OrthoAssessmentPanelV2({ patientId, caseRow, sectionView }: { patientId: number; caseRow: OrthoCase; sectionView?: "interview" | "extraoral" | "intraoral" | "measurements" }) {
  const parent = useContext(OrthoOwnerContext)!;
  const session = useSession();
  const canWrite = (session?.role === "admin" || session?.role === "doctor") &&
    (session?.effectivePermissions?.canDocumentClinicalVisit ?? session?.permissions?.canDocumentClinicalVisit) !== false;
  const [opened, setOpened] = useState(() => parent.assessments.has(caseRow.id));
  if (!opened) return <button type="button" className="mb-4 min-h-11 rounded-lg border px-3 py-2 text-sm"
    onClick={() => { if (parent.active && !parent.denied && parent.clinical) setOpened(true); }}>فتح التقييم السريري والقياسات</button>;
  if (!canWrite) return <OrthoCaseAssessmentV2 patientId={patientId} orthoCaseId={caseRow.id} sectionView={sectionView} />;
  return <OwnedAssessmentV2 patientId={patientId} caseRow={caseRow} sectionView={sectionView} />;
}
function OwnedAssessmentV2({ patientId, caseRow, sectionView }: { patientId: number; caseRow: OrthoCase; sectionView?: "interview" | "extraoral" | "intraoral" | "measurements" }) {
  const parent = useContext(OrthoOwnerContext)!;
  const [owner] = useState(() => parent.assessments.get(caseRow.id) ?? makeAssessmentOwnerV2({
    patientId, orthoCaseId: caseRow.id,
    authorized: () => parent.active && !parent.denied && parent.clinical && parent.cases.some(row => row.id === caseRow.id),
    deny: () => parent.deny(),
  }));
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    parent.assessments.set(caseRow.id, owner); owner.activate();
    const unsubscribe = owner.subscribe(() => redraw(value => value + 1));
    return unsubscribe; // Parent retirement owns disposal, not a temporary view.
  }, [owner, parent, caseRow.id]);
  const lifetime: AssessmentLifetimeV2 = {
    identity: owner, active: owner.active, editable: owner.editable, denied: owner.denied,
    busy: owner.busy, uncertain: owner.uncertain, dirty: owner.dirty, readVersion: owner.readVersion,
    values: { document: owner.document }, change: (_field, value) => owner.change(value),
    settle: (_field, value) => owner.settle(value), refresh: owner.refresh,
    begin: owner.begin, beginRetry: owner.beginRetry,
  };
  return <OrthoCaseAssessmentV2 patientId={patientId} orthoCaseId={caseRow.id} lifetime={lifetime} sectionView={sectionView} />;
}
