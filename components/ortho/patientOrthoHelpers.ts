import { caseSiteScope } from "@/lib/invoice-clinical-linkage";
import {
  APPLIANCE_LABEL, ARCHES_LABEL, CASE_STATUS_LABEL, PHASE_LABEL, SLOT_LABEL,
  type Appliance, type Arches, type CaseStatus, type ElasticClass,
  type OrthoPhase, type RetainerType, type SlotSize,
} from "@/lib/ortho";
import { type PhotoView } from "@/lib/ortho-photos";
import { type AssessmentOwnerV2 } from "@/lib/ortho-assessment-owner-v2";
import { type LegacyFinancialMode } from "@/lib/ortho-baseline";
import { type SessionInfo } from "../SessionProvider";

export interface SessionPhoto {
  id: number;
  title: string;
  isImage: boolean;
  photoStage: string | null;
  photoView: string | null;
  takenOn: string | null;
}

export interface Adjustment {
  id: number; visitId: number | null; visitSigned: boolean; doneOn: string; phase: OrthoPhase | null;
  upperWire: string | null; lowerWire: string | null; elastics: ElasticClass;
  elasticNote: string | null; done: string | null; nextWeeks: number;
  note: string | null; recordedBy: string;
  photos: SessionPhoto[];
}

export interface OrthoCase {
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

export type OrthoPillar = "wires" | "diagnostics" | "prescription" | "retention";

export const PILLAR_TABS: { key: OrthoPillar; label: string; icon: string }[] = [
  { key: "wires", label: "مسار الأسلاك والشدّات", icon: "⚡" },
  { key: "diagnostics", label: "السجلات والسيفالومتري", icon: "📐" },
  { key: "prescription", label: "خطة العلاج والميكانيكا", icon: "⚙️" },
  { key: "retention", label: "التثبيت والاستبقاء", icon: "🛡️" },
];

export function monthsText(months: number): string {
  if (months < 1) return "أقل من شهر";
  const whole = Math.round(months);
  if (whole === 1) return "شهر";
  if (whole === 2) return "شهرين";
  if (whole <= 10) return `${whole} أشهر`;
  return `${whole} شهرًا`;
}

export function daysText(days: number): string {
  if (days === 1) return "قبل يوم";
  if (days === 2) return "قبل يومين";
  if (days <= 10) return `قبل ${days} أيام`;
  return `قبل ${days} يومًا`;
}

export interface QueuedPhoto {
  file: File;
  preview: string;
  view: PhotoView | "";
}

export interface SavedAdjustment {
  adjustmentId: number;
  caseId: number;
  doneOn: string;
  nextWeeks: number;
  photosUploaded: number;
  /** (VISIT-FLOW-1) زيارة اليوم التي رُبطت بها الشدّة في الخادم، أو null. */
  visitId: number | null;
}

export const ORTHO_PARENT_READ_TIMEOUT_MS = 15_000;
export type OrthoReadState = "loading" | "ready" | "error" | "denied";

export type Draft = {
  values: Map<string, unknown>; edits: Map<string, unknown>; urls: Set<string>;
  active: boolean; busy: boolean; uncertain: boolean; dirty: boolean;
  strategyView: { readonly readVersion: number; subscribe(listener: () => void): () => void; notify(refresh?: boolean): void; clear(): void };
  settleField(name: string, value: unknown): void;
  activate: () => void; markUncertain: () => void; trackEdit: (name: string, previous: unknown, next: unknown) => void;
};

export type Mutation = { draft: Draft; sequence: number; denial: number; active: boolean };

export type OrthoOwner = {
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

export type NewCaseProps = {
  patientId: number; today: string; onSaved: () => void; onError: (message: string | null) => void;
};

/** Mutable lifecycle storage owns its transitions; hooks only read it or call its methods. */
export function makeOwner(standalone = false): OrthoOwner {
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

export function sameDraftValue(before: unknown, after: unknown) {
  return Object.is(before, after) || (Array.isArray(before) && Array.isArray(after)
    && before.length === after.length && before.every((value, index) => Object.is(value, after[index])));
}

export function makeDraft(): Draft {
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

export function makeViewLease() {
  let active = false;
  return { get active() { return active; }, activate: () => { active = true; }, retire: () => { active = false; } };
}

export function draftFor(owner: OrthoOwner, key: string): Draft {
  let draft = owner.drafts.get(key);
  if (!draft) { draft = makeDraft(); owner.drafts.set(key, draft); }
  return draft;
}

export function disposeDraft(owner: OrthoOwner, key: string) {
  const draft = owner.drafts.get(key);
  if (!draft) return;
  draft.active = false;
  for (const url of draft.urls) URL.revokeObjectURL(url);
  draft.urls.clear(); draft.values.clear(); draft.edits.clear(); draft.strategyView.clear(); owner.drafts.delete(key);
}

export function retireOwner(owner: OrthoOwner) {
  owner.active = false; owner.clinical = false; owner.contact = false;
  owner.readSequence++; owner.denialSequence++; owner.controller?.abort(); owner.cases = [];
  if (owner.timer !== null) clearTimeout(owner.timer);
  for (const operation of owner.mutations) operation.active = false;
  for (const key of owner.drafts.keys()) disposeDraft(owner, key);
  for (const assessment of owner.assessments.values()) assessment.retire();
  owner.assessments.clear();
}

export function sessionScope(session: SessionInfo | null) {
  return JSON.stringify(session ? [session.username, session.role, session.permissions ?? null, session.effectivePermissions ?? null] : null);
}

export function currentMutation(owner: OrthoOwner, operation: Mutation | null): operation is Mutation {
  return !!operation && owner.active && !owner.denied && operation.active && operation.draft.active
    && operation.denial === owner.denialSequence;
}

export function beginMutation(owner: OrthoOwner, draft: Draft, allowed: boolean): Mutation | null {
  if (!owner.active || owner.denied || !owner.clinical || !draft.active || draft.busy || draft.uncertain || !allowed) return null;
  draft.busy = true;
  const operation = { draft, sequence: ++owner.mutationSequence, denial: owner.denialSequence, active: true };
  owner.mutations.add(operation); return operation;
}

export function endMutation(owner: OrthoOwner, operation: Mutation) {
  operation.active = false; operation.draft.busy = false; owner.mutations.delete(operation);
}

export function beginRetryMutation(owner: OrthoOwner, draft: Draft, allowed: boolean): Mutation | null {
  if (!allowed || !draft.active || !draft.uncertain || draft.busy) return null;
  // Reconcile only the frozen command; a failed admission keeps it uncertain.
  draft.uncertain = false;
  const operation = beginMutation(owner, draft, true);
  if (!operation) draft.uncertain = true;
  return operation;
}

export function mayUpload(session: SessionInfo | null) {
  return !!session?.username?.trim() && session.effectivePermissions?.canViewPatients !== false && (session.role === "admin"
    ? session.effectivePermissions?.canUploadXrays !== false
    : session.role === "doctor" && (session.effectivePermissions?.canUploadXrays ?? session.permissions?.canUploadXrays) === true);
}

export function readCases(payload: unknown, patientId: number): OrthoCase[] {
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
