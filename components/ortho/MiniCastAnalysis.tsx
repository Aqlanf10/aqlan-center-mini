"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { INTRAORAL_QUICK_OPTIONS } from "@/lib/orthocore/clinicalQuickOptions";
import { CastHeaderAndStageBar } from "./mini-cast/CastHeaderAndStageBar";
import { TOOTH_CODES } from "./mini-cast/constants";
import {
  buildEducationalExampleDraft,
  buildMixedCastPayload,
  buildPermanentCastPayload,
  castDecimal,
  computeLiveCastPreview,
  formFromDraft,
} from "./mini-cast/helpers";
import { MixedCastFormPanel } from "./mini-cast/MixedCastFormPanel";
import { MixedReportMatrix } from "./mini-cast/MixedReportMatrix";
import { PermanentCastFormPanel } from "./mini-cast/PermanentCastFormPanel";
import { PermanentReportMatrix } from "./mini-cast/PermanentReportMatrix";
import { SavedCastDraftsArchive } from "./mini-cast/SavedCastDraftsArchive";
import type { MiniCastAnalysisProps, MixedProtocolState, ViewMode } from "./mini-cast/types";

export function MiniCastAnalysis({
  stage,
  recordedStageLabel,
  drafts,
  canEdit,
  onSave,
  registerGuard,
  scannerToothWidths,
  scannerSource,
  onSelectStage,
}: MiniCastAnalysisProps) {
  // Separate View Mode (browsing Permanent vs Mixed UI) from Recorded Clinical Dentition Stage!
  const [viewMode, setViewMode] = useState<ViewMode>(() => (stage === "mixed" ? "mixed" : "permanent"));
  const [selectedStageOption, setSelectedStageOption] = useState<string>(() => recordedStageLabel || "");
  const [savingStage, setSavingStage] = useState(false);
  const [stageError, setStageError] = useState("");
  const [stageNotice, setStageNotice] = useState("");

  // Completely isolated read-only Educational Example Preview (NEVER touches patient form values!)
  const [examplePreviewMode, setExamplePreviewMode] = useState<ViewMode | null>(null);

  const [values, setValues] = useState<Record<string, string>>({});
  const [sex, setSex] = useState("");
  const [confidence, setConfidence] = useState("");
  const [spaceMode, setSpaceMode] = useState("");
  const [canineSource, setCanineSource] = useState("");
  const protocolReady = (sex === "male" || sex === "female") && !!confidence && !!spaceMode && !!canineSource;
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resumed, setResumed] = useState(false);
  const startLock = useRef(false);

  useEffect(() => {
    if (recordedStageLabel) setSelectedStageOption(recordedStageLabel);
  }, [recordedStageLabel]);

  useEffect(() => {
    if (stage === "permanent" || stage === "mixed") {
      setViewMode(stage);
    }
  }, [stage]);

  useEffect(
    () =>
      registerGuard(
        () =>
          !startLock.current &&
          (!dirty || window.confirm("قياسات القالب لم تُحفظ. هل تريد مغادرة القياسات؟")),
      ),
    [dirty, registerGuard],
  );

  useEffect(() => {
    if (!dirty && !busy) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);

  const protocol = useMemo<MixedProtocolState>(
    () => ({ sex, confidence, spaceMode, canineSource }),
    [sex, confidence, spaceMode, canineSource],
  );

  // Real-time live preview using Mini's single calculation engine (NEVER assumes male sex!)
  const livePreview = useMemo(
    () => computeLiveCastPreview(viewMode, values, protocol, protocolReady),
    [viewMode, values, protocol, protocolReady],
  );

  const isolatedExampleDraft = useMemo(
    () => (examplePreviewMode ? buildEducationalExampleDraft(examplePreviewMode) : null),
    [examplePreviewMode],
  );

  const scannerWidthEntries = useMemo(() => {
    if (!scannerToothWidths) return [] as Array<[string, number]>;
    return Object.entries(scannerToothWidths).filter(
      ([fdi, mmVal]) => TOOTH_CODES.includes(fdi) && typeof mmVal === "number" && Number.isFinite(mmVal) && mmVal > 0,
    );
  }, [scannerToothWidths]);

  const applyScannerToothWidths = () => {
    if (!canEdit || viewMode !== "permanent" || scannerWidthEntries.length === 0) return;
    setValues((prev) => {
      const next = { ...prev };
      for (const [fdi, mmVal] of scannerWidthEntries) {
        next[`tooth${fdi}`] = castDecimal.format(Number(mmVal.toFixed(2)));
      }
      return next;
    });
    setDirty(true);
    setError("");
  };

  const handleValueChange = (key: string, value: string) => {
    setDirty(true);
    setValues((p) => ({ ...p, [key]: value }));
  };

  const handleProtocolChange = (field: keyof MixedProtocolState, value: string) => {
    setDirty(true);
    if (field === "sex") setSex(value);
    else if (field === "confidence") setConfidence(value);
    else if (field === "spaceMode") setSpaceMode(value);
    else setCanineSource(value);
  };

  async function handleSaveClinicalStage() {
    if (!onSelectStage || savingStage || !selectedStageOption) return;
    const match = INTRAORAL_QUICK_OPTIONS.dentitionStage.find((opt) => opt.valueAr === selectedStageOption);
    if (!match) return;
    setSavingStage(true);
    setStageError("");
    setStageNotice("");
    try {
      await onSelectStage({ valueAr: match.valueAr, status: match.status === "normal" ? "normal" : "finding" });
      setStageNotice(`تم تسجيل مرحلة الأسنان في الفحص: ${match.valueAr}`);
      // Do NOT clear unsaved form values!
    } catch (e) {
      setStageError(e instanceof Error ? e.message : "تعذّر حفظ مرحلة الأسنان على الخادم؛ لم تُعدّل المرحلة وبقيت مدخلاتك كما هي.");
    } finally {
      setSavingStage(false);
    }
  }

  function resume(draftId: string) {
    const draft = drafts.find((entry) => entry.id === draftId);
    if (!canEdit || startLock.current || !draft || draft.input.stage !== stage) return;
    if (dirty && !window.confirm("عند متابعة مسودة محفوظة ستُستبدل القياسات غير المحفوظة هنا. هل تريد المتابعة؟")) return;
    const previous = formFromDraft(draft.input);
    setValues(previous.values);
    setSex(previous.sex);
    setConfidence(previous.confidence);
    setSpaceMode(previous.spaceMode);
    setCanineSource(previous.canineSource);
    setViewMode(draft.input.stage);
    setDirty(false);
    setError("");
    setResumed(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty || !canEdit || startLock.current || stage !== viewMode) return;
    if (stage === "mixed" && !protocolReady) {
      setError("أكمل خيارات تحليل الأسنان المختلطة قبل الحفظ.");
      return;
    }
    startLock.current = true;
    setBusy(true);
    setError("");
    try {
      if (stage === "permanent") {
        await onSave(buildPermanentCastPayload(values));
      } else {
        await onSave(buildMixedCastPayload(values, protocol));
      }
      setValues({});
      setDirty(false);
      setResumed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر حفظ مسودة القالب.");
    } finally {
      startLock.current = false;
      setBusy(false);
    }
  }

  const stageMatchesView = stage === viewMode;

  return (
    <section
      aria-labelledby="mini-cast-title"
      data-testid="mini-cast-workstation"
      className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm"
    >
      <CastHeaderAndStageBar
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        examplePreviewMode={examplePreviewMode}
        onToggleExamplePreview={() => setExamplePreviewMode((cur) => (cur === viewMode ? null : viewMode))}
        stage={stage}
        recordedStageLabel={recordedStageLabel}
        canEdit={canEdit}
        hasOnSelectStage={Boolean(onSelectStage)}
        selectedStageOption={selectedStageOption}
        onSelectedStageOptionChange={(val) => {
          setSelectedStageOption(val);
          setStageError("");
          setStageNotice("");
        }}
        savingStage={savingStage}
        busy={busy}
        onSaveClinicalStage={() => void handleSaveClinicalStage()}
      />

      <div className="p-4 space-y-4">
        {stageNotice && (
          <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
            {stageNotice}
          </p>
        )}
        {stageError && (
          <p role="alert" data-testid="cast-stage-error" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900">
            {stageError}
          </p>
        )}

        {/* Completely Isolated Read-Only Educational Example Preview (Never populates patient inputs!) */}
        {isolatedExampleDraft && (
          <div
            data-testid="cast-isolated-example-panel"
            className="rounded-xl border-2 border-amber-300 bg-amber-50/60 p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-amber-950">
                معاينة مثال تعليمي معزول بالكامل ({examplePreviewMode === "permanent" ? "الأسنان الدائمة" : "الأسنان المختلطة"}) — للعرض والتوضيح فقط ولا يُكتب في حقول المريض ولا يُحفظ في ملفه.
              </p>
              <button
                type="button"
                onClick={() => setExamplePreviewMode(null)}
                className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100"
              >
                إغلاق المعاينة
              </button>
            </div>
            {examplePreviewMode === "permanent" ? (
              <PermanentReportMatrix draft={isolatedExampleDraft} />
            ) : (
              <MixedReportMatrix draft={isolatedExampleDraft} />
            )}
          </div>
        )}

        {!stageMatchesView && (
          <div role="status" data-testid="cast-stage-mismatch-notice" className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            {stage === "primary"
              ? "الحالة مسجلة كأسنان لبنية (Primary)؛ مؤشرات الدائم والمختلط غير قابلة للحفظ على الإطباق اللبني."
              : stage === null
                ? "لم تُسجّل مرحلة الأسنان في الفحص بعد. يمكنك استعراض الحقول والمعاينة، ولحفظ مسودة في ملف المريض سجّل مرحلة الأسنان الدقيقة من الشريط أعلاه."
                : `واجهة العرض الحالية (${viewMode === "permanent" ? "الأسنان الدائمة" : "الأسنان المختلطة"}) تختلف عن المرحلة السريرية المسجلة في الفحص (${recordedStageLabel || stage}). لن يُسمح بالحفظ حتى تطابق المرحلة السريرية المسجلة.`}
          </div>
        )}

        <p className="text-xs text-slate-600">
          مسودات حسابية يراجعها الطبيب. تعرض الأرقام والوحدات والمراجع فقط ولا تُصدر قرار خلع أو توسعة تلقائيًا؛ القرار السريري للطبيب.
        </p>

        {resumed && (
          <p role="status" className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
            عُبّئت القياسات من المسودة المحفوظة. أي حفظ بعد التعديل ينشئ مسودة جديدة ويترك المسودة الأصلية كما هي.
          </p>
        )}

        {/* ==================== PATIENT REAL MEASUREMENT FORM ==================== */}
        <form onSubmit={save} className="space-y-4">
          {viewMode === "permanent" && scannerWidthEntries.length > 0 && canEdit && (
            <div
              data-testid="mini-cast-scanner-sync-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-950"
            >
              <span>
                {scannerSource && (
                  <strong className="block" dir="auto">
                    {scannerSource}
                  </strong>
                )}
                تتوفر <strong>{scannerWidthEntries.length}</strong> قياسات معايرة لعرض الأسنان من الماسح ثلاثي الأبعاد (
                <span dir="ltr" className="font-mono">
                  {scannerWidthEntries.map(([fdi, mmVal]) => `#${fdi}: ${mmVal}mm`).join(" · ")}
                </span>
                ).
              </span>
              <button
                type="button"
                data-testid="mini-cast-import-scanner-btn"
                onClick={applyScannerToothWidths}
                className="rounded-md bg-teal-700 px-2.5 py-1 font-semibold text-white hover:bg-teal-800"
              >
                تعبئة عروض الأسنان من الماسح 3D
              </button>
            </div>
          )}

          <fieldset disabled={!canEdit || busy} className="space-y-4">
            {viewMode === "permanent" ? (
              <PermanentCastFormPanel
                values={values}
                onValueChange={handleValueChange}
                livePreview={livePreview}
              />
            ) : (
              <MixedCastFormPanel
                values={values}
                onValueChange={handleValueChange}
                protocol={protocol}
                protocolReady={protocolReady}
                onProtocolChange={handleProtocolChange}
                livePreview={livePreview}
              />
            )}

            {/* Save Controls */}
            {canEdit && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <span className="text-xs text-slate-500">
                  الحفظ يتم عبر مسار الخادم المحمي (`append-cast-draft`) ولا يحذف أي مسودة سابقة.
                </span>
                <div className="flex items-center gap-2">
                  {dirty && (
                    <button
                      type="button"
                      onClick={() => {
                        setValues({});
                        setSex("");
                        setConfidence("");
                        setSpaceMode("");
                        setCanineSource("");
                        setDirty(false);
                        setResumed(false);
                        setError("");
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      مسح المدخلات
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={!dirty || !stageMatchesView || (viewMode === "mixed" && !protocolReady)}
                    className="rounded-lg bg-navy-900 hover:bg-navy-800 px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {busy ? "جارٍ التحقق من الحفظ…" : "حفظ مسودة القالب"}
                  </button>
                </div>
              </div>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
              {error}
            </p>
          )}
        </form>

        {/* ==================== SAVED DRAFTS ARCHIVE (UNIFIED WITH PRINTVIEW) ==================== */}
        <SavedCastDraftsArchive
          drafts={drafts}
          stage={stage}
          canEdit={canEdit}
          busy={busy}
          onResume={resume}
        />
      </div>
    </section>
  );
}
