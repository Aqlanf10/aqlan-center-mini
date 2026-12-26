"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { AssessmentCase } from "@/lib/patient-workflow-cases";
import { LegacyOnboardingChecklist } from "./LegacyOnboardingChecklist";
import { OrthoPackageLink } from "./OrthoPackageLink";
import { canViewMoney } from "@/lib/roles";
import TreatmentFinancialContext from "./TreatmentFinancialContext";
import type { ClinicalNavigationContext } from "@/lib/patient-navigation";
import {
  APPLIANCE_LABEL, ARCHES_LABEL, CASE_STATUS_LABEL, PHASE_HINT,
  PHASE_LABEL, PHASE_ORDER, SLOT_LABEL, wiresFor,
} from "@/lib/ortho";
import { clinicDateString } from "@/lib/schedule";
import { useClinicName, useSetting } from "./SettingsProvider";
import { PatientCeph } from "./PatientCeph";
import { PatientDiagnosis } from "./PatientDiagnosis";
import { WebCephRecordsGrid } from "./WebCephRecordsGrid";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { useSession } from "./SessionProvider";
import {
  ORTHO_PARENT_READ_TIMEOUT_MS, PILLAR_TABS, beginMutation, currentMutation,
  disposeDraft, draftFor, endMutation, makeOwner, readCases, sessionScope,
  verifiedInvoiceOrthoArches,
  type OrthoCase, type OrthoPillar, type OrthoReadState, type SavedAdjustment,
} from "./ortho/patientOrthoHelpers";
import { OrthoOwnerContext, UncertainWrite } from "./ortho/patientOrthoLifecycle";
import { AdjustmentForm } from "./ortho/OrthoAdjustmentForm";
import { OrthoComparison } from "./ortho/OrthoComparisonPanel";
import { NextAppointmentCard, SignTodayVisitCard } from "./ortho/OrthoSessionCards";
import {
  CaseResponsibleDoctor, LegacyBaselineForm, LegacyBaselineSummary, NewCaseIntake,
} from "./ortho/OrthoCaseForms";
import { OrthoAssessmentPanelV2, OrthoStrategyPanel } from "./ortho/OrthoPlanningPanels";
import {
  renderChairsideWireDashboard, renderOrthoAdjustmentsHistory,
  renderOrthoCaseProgressStrip, renderOrthoPrescriptionDetails,
  renderOrthoRetentionPanel,
} from "./ortho/OrthoCasePanels";

export { ORTHO_PARENT_READ_TIMEOUT_MS, verifiedInvoiceOrthoArches, AdjustmentForm, OrthoComparison };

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
  const owner = useMemo(() => ({ patientId, authority, owner: makeOwner() }), [patientId, authority]).owner;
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
  const clinicName = useClinicName();
  const clinicPhone = useSetting("clinic.phone");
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
  const patchDisabled = Boolean(owner.drafts.get("case-patch")?.busy || owner.drafts.get("case-patch")?.uncertain);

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
          clinicName={clinicName}
          clinicPhone={clinicPhone}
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

                  {renderOrthoCaseProgressStrip(row, currentPillar)}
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
                          disabled={patchDisabled}
                          onAssign={(doctorId) => patch(row.id, {
                            responsibleDoctorId: doctorId, expectedResponsibleDoctorId: row.responsibleDoctorId ?? null,
                          })}
                        />
                      ) : null}
                      {/* لوحة الأسلاك والكرسي المباشرة (Classic Chairside 4-KPI Board + Wire Progression Ribbon) */}
                      {renderChairsideWireDashboard(row, wires, today)}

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
                                disabled={patchDisabled} onClick={() => void patch(row.id, { phase })}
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
                      {renderOrthoAdjustmentsHistory({
                        row,
                        patientId,
                        historyFilter,
                        setHistoryFilter,
                        comparingCaseId,
                        setComparingCaseId,
                        onLoad: load,
                      })}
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
                      {renderOrthoPrescriptionDetails(row)}
                    </div>
                  )}

                  {/* ────────────────── الركن الرابع: التثبيت والاستبقاء ────────────────── */}
                  {currentPillar === "retention" && renderOrthoRetentionPanel({
                    row,
                    live,
                    canMaintain,
                    patchDisabled,
                    currentCase,
                    onPatch: patch,
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
