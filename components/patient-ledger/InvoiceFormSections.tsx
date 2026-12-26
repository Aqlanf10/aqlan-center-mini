"use client";

import { Fragment, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { Link2, Trash2 } from "lucide-react";
import { CURRENCY_LABEL, formatAmount, formatMoney, parseAmount, type Currency } from "@/lib/money";
import { invoiceOfferedPrice } from "@/lib/invoice-price-quote";
import { invoiceCatalogPrice } from "@/lib/invoice-catalog-price";
import { SITE_SCOPE_LABEL, allowedScopes, invoiceQuantityAllowed, type ToothScopeMode } from "@/lib/invoice-clinical-linkage";
import { invoiceCommandForOwner, type InvoiceCommandLease } from "@/lib/invoice-command-recovery";
import type { HistoricalPreview } from "@/lib/historical-document-receipt";
import type { parseHistoricalDocument } from "@/lib/legacy-treatment-document";
import { ServiceSelect } from "../ServiceSelect";
import { previewForRow } from "../dental/invoice-preview-state";
import {
  selectInvoiceItem, selectInvoicePlan,
  type InvoiceSelection, type InvoiceSelectionPreviewState,
} from "../dental/invoice-selection-state";
import {
  invoiceToothMode, selectionLabel, setRowScope, usesToothChart,
} from "../dental/invoice-tooth-selection";
import { selectManualLine } from "../invoice-manual-line";
import {
  removeDisplayGroupRows, replaceDisplayGroupService, splitDisplayGroupRow,
  type InvoiceDisplayGroup,
} from "../dental/invoice-display-groups";
import workspace from "../InvoiceWorkspace.module.css";
import {
  blankInvoiceRow,
  type InvoiceCommandState,
  type InvoiceRow,
  type InvoiceSubmission,
  type Service,
} from "./patientLedgerTypes";
import type { PreviewStateWithTemplate } from "./invoiceFormHelpers";

export function renderInvoiceRecoveryBanners(params: {
  historical: boolean;
  commandState: InvoiceCommandState | null;
  recovery: InvoiceCommandState | null;
  busy: boolean;
  authority: object;
  canChangeDraft: () => boolean;
  canSubmit: boolean;
  commandRef: MutableRefObject<InvoiceCommandState | null>;
  setIdempotencyKey: (key: string) => void;
  recordCommand: (next: InvoiceCommandState) => void;
  onRecoveryHold: (hold: boolean) => void;
  submitCommand: (body: Record<string, unknown>, expected: null, retry: "current" | "original") => Promise<void>;
  setReviewedTemplate: Dispatch<SetStateAction<{ owner: object; version: string } | null>>;
  setPreviewRetry: Dispatch<SetStateAction<number>>;
}) {
  const {
    historical, commandState, recovery, busy, authority, canChangeDraft, canSubmit,
    commandRef, setIdempotencyKey, recordCommand, onRecoveryHold, submitCommand,
    setReviewedTemplate, setPreviewRetry,
  } = params;

  return (
    <>
      {!commandState && recovery ? <div role="status" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs">
        <p>يوجد طلب سابق غير محسوم لهذا المريض والمستخدم. لا تبدأ فاتورة بديلة قبل التحقق من الطلب الأصلي.</p>
        <button type="button" disabled={busy} className="mt-2 min-h-11 rounded-lg border px-3 font-bold" onClick={() => {
          if (!canChangeDraft() || !canSubmit) return;
          const adopt = (one: InvoiceSubmission): InvoiceSubmission => ({ ...one, lease: { ...one.lease, owner: authority } as InvoiceCommandLease, expected: { ...one.expected, owner: authority } });
          const restored: InvoiceCommandState = { ...recovery, original: adopt(recovery.original), submission: adopt(recovery.submission), outcome: "uncertain", editing: false };
          const body = invoiceCommandForOwner(restored.original.lease, authority);
          if (!body || typeof body.idempotencyKey !== "string") return;
          setIdempotencyKey(body.idempotencyKey); recordCommand(restored); onRecoveryHold(true);
        }}>استعادة الطلب للتحقق بنفس المفتاح</button>
      </div> : null}
      {commandState && commandState.outcome !== "saved" ? <div role="status" data-testid="invoice-command-recovery" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs">
        <p>{commandState.outcome === "pending" ? "جارٍ إرسال الطلب المعتمد؛ لا تغيّر بياناته." : commandState.outcome === "uncertain"
          ? "نتيجة الطلب غير مؤكدة. احتُفظ بنفس بيانات الاتفاق والمفتاح؛ أعد التحقق من نفس الطلب."
          : "لم يُعتمد هذا الطلب. يمكنك إعادة الطلب نفسه، أو تأكيد تعديل المسودة مع إبقاء المفتاح الأصلي."}</p>
        <p className="mt-1 font-bold">الطلب الأصلي: {formatMoney(commandState.original.netMinor, commandState.original.expected.currency)}</p>
        {commandState.submission.lease.serialized !== commandState.original.lease.serialized ? <p className="mt-1 font-bold">الطلب المعدّل: {formatMoney(commandState.submission.netMinor, commandState.submission.expected.currency)}</p> : null}
        <button type="button" disabled={busy || commandState.outcome === "pending" || commandState.submission.lease.owner !== authority}
          onClick={() => void submitCommand({}, null, "current")}
          className="mt-2 min-h-11 rounded-lg border px-3 font-bold">{historical ? "إعادة نفس طلب الاتفاق" : "إعادة نفس طلب الفاتورة"}</button>
        {commandState.submission.lease.serialized !== commandState.original.lease.serialized ? <button type="button" disabled={busy || commandState.outcome === "pending"}
          onClick={() => void submitCommand({}, null, "original")} className="mr-2 mt-2 min-h-11 rounded-lg border px-3 font-bold">التحقق من الطلب الأصلي قبل التعديل</button> : null}
        {(commandState.outcome === "busy" || commandState.outcome === "refused") && !commandState.editing ? <button type="button" disabled={busy}
          onClick={() => { const current = commandRef.current;
            if (!canChangeDraft() || !current || current.submission.lease.owner !== authority || current.outcome !== "busy" && current.outcome !== "refused") return;
            if (!window.confirm("سيبقى المفتاح الأصلي والطلب السابق محفوظين. إذا حُفظت فاتورة بهذا المفتاح فلن تُنشأ فاتورة أخرى عند تعديل المسودة. هل تريد تعديلها وإعادة معاينتها؟")) return;
            recordCommand({ ...current, editing: true }); onRecoveryHold(false);
            setReviewedTemplate(null); setPreviewRetry(value => value + 1);
          }} className="mr-2 mt-2 min-h-11 rounded-lg border px-3">تعديل المسودة بعد الرفض</button> : null}
      </div> : null}
    </>
  );
}

export function renderInvoiceExistingPlanSection(params: {
  selectionEvidence: InvoiceSelectionPreviewState["selections"] | undefined;
  selected: { existingPlanId: number | null; itemIds: ReadonlyMap<string, number> };
  selectionOwner: object;
  busy: boolean;
  setSelection: Dispatch<SetStateAction<InvoiceSelection | null>>;
}) {
  const { selectionEvidence, selected, selectionOwner, busy, setSelection } = params;
  return (
    <details className={workspace.planChoice}
      open={(selectionEvidence?.planChoices.length ?? 0) > 1 || selected.existingPlanId !== null}>
      <summary>ربط بخطة علاج قائمة</summary>
      <label className="block min-w-0">
        <span className="mb-1 block text-xs font-bold text-sky-900">الخطة المقصودة للأعمال الجديدة</span>
        <select aria-label="الخطة المقصودة للأعمال الجديدة" data-testid="invoice-existing-plan"
          value={selected.existingPlanId ?? ""} disabled={busy || !selectionEvidence}
          onChange={(event) => {
            const planId = event.target.value ? Number(event.target.value) : null;
            setSelection((current) => selectInvoicePlan(current, selectionOwner, planId, selectionEvidence?.planChoices ?? []) ?? current);
          }}
          className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs disabled:opacity-60">
          <option value="">حسب الربط الذي تؤكده المعاينة</option>
          {selected.existingPlanId !== null && !selectionEvidence?.planChoices.some((choice) => choice.id === selected.existingPlanId)
            ? <option value={selected.existingPlanId} disabled>خطة #{selected.existingPlanId} — بانتظار إعادة التحقق</option> : null}
          {selectionEvidence?.planChoices.map((choice) => <option key={choice.id} value={choice.id} disabled={!choice.compatible}>
            خطة #{choice.id}{choice.compatible ? " — تقبل إضافة العمل" : " — لا تقبل إضافة أعمال بهذه الفاتورة"}
          </option>)}
        </select>
      </label>
      <p className={workspace.moneyNote}>اختر الخطة المقصودة إن كان للمريض أكثر من خطة. تُراجع مطابقة العمل والأسنان قبل الحفظ.</p>
      {selected.existingPlanId !== null || selected.itemIds.size > 0 ? <button type="button" disabled={busy}
        onClick={() => setSelection({ owner: selectionOwner, existingPlanId: null, itemIds: new Map() })}
        className="min-h-[44px] text-xs font-bold text-sky-800 underline">مسح اختيار الخطة والبنود</button> : null}
    </details>
  );
}

export function renderInvoiceLineGroupCard(params: {
  group: InvoiceDisplayGroup<InvoiceRow>;
  rows: InvoiceRow[];
  historical: boolean;
  currency: Currency;
  services: Service[];
  selectorServices: ReturnType<typeof import("./invoiceFormHelpers").computeSelectorServices>;
  doctors: { id: number; name: string }[];
  doctorCatalog: { patientId: number; owner: object; rows: { id: number; name: string }[] } | null;
  busy: boolean;
  inputProblems: (string | null)[];
  toothProblems: (string | null)[];
  currentPreview: PreviewStateWithTemplate | null;
  previewKey: string;
  selected: { existingPlanId: number | null; itemIds: ReadonlyMap<string, number> };
  selectionEvidence: InvoiceSelectionPreviewState["selections"] | undefined;
  selectionOwner: object;
  historicalEvidence: HistoricalPreview | null;
  historicalParsed: ReturnType<typeof parseHistoricalDocument> | null;
  currentHistorical: { owner: object; status: "ready" | "unavailable" | "refused"; message?: string; preview?: HistoricalPreview } | null;
  displayContext: Parameters<typeof replaceDisplayGroupService<InvoiceRow>>[4];
  checkCanEditRows: () => boolean;
  serviceOf: (serviceId: string) => Service | undefined;
  isClinical: (serviceId: string) => boolean;
  modeOf: (row: InvoiceRow) => ToothScopeMode;
  previewAmount: (index: number) => number;
  nextRowKey: () => string;
  editGroup: (keys: readonly string[], patch: Partial<InvoiceRow>) => void;
  setRows: Dispatch<SetStateAction<InvoiceRow[]>>;
  setSplitNotice: Dispatch<SetStateAction<string | null>>;
  setToothDialogFor: Dispatch<SetStateAction<string | null>>;
  setSelection: Dispatch<SetStateAction<InvoiceSelection | null>>;
  setPreviewRetry: Dispatch<SetStateAction<number>>;
}) {
  const {
    group, rows, historical, currency, services, selectorServices, doctors, doctorCatalog,
    busy, inputProblems, toothProblems, currentPreview, previewKey, selected, selectionEvidence,
    selectionOwner, historicalEvidence, historicalParsed, currentHistorical, displayContext,
    checkCanEditRows, serviceOf, isClinical, modeOf, previewAmount, nextRowKey, editGroup,
    setRows, setSplitNotice, setToothDialogFor, setSelection, setPreviewRetry,
  } = params;

  const scopeButtons = (row: InvoiceRow, index: number, mode: ToothScopeMode) => {
    const scopes = allowedScopes(mode);
    if (scopes.length === 0) return null;
    return <select aria-label="نطاق العلاج" data-testid={`invoice-scope-${index}`} value={row.toothCode === null ? row.scope ?? "" : ""}
      onChange={event => setRows(current => setRowScope(current, index, event.target.value ? event.target.value as typeof scopes[number] : null))}>
      <option value="">اختر النطاق</option>
      {scopes.map(scope => <option key={scope} value={scope}>{SITE_SCOPE_LABEL[scope]}</option>)}
    </select>;
  };

  const toothControl = (row: InvoiceRow, index: number, currentGroup: InvoiceDisplayGroup<InvoiceRow>) => {
    const mode = modeOf(row);
    if (mode === "none") return null;
    const groupedTeeth = !historical && (mode === "per_tooth_episode" || mode === "multi_tooth_episode" || mode === "tooth_surfaces");
    const label = groupedTeeth && currentGroup.teeth.length ? `الأسنان: ${currentGroup.teeth.map(tooth => mode === "tooth_surfaces" && currentGroup.surfacesByTooth[tooth] ? `${tooth} (${currentGroup.surfacesByTooth[tooth]})` : tooth).join("، ")}` : selectionLabel(mode, row);
    const chosenTooth = row.toothCode !== null;
    const problem = toothProblems[index];
    const openButton = (text: string) => (
      <button type="button" onClick={() => { if (checkCanEditRows()) setToothDialogFor(row.key); }} data-testid={`invoice-tooth-button-${index}`}
        aria-haspopup="dialog" aria-invalid={problem ? true : undefined}
        className={`min-h-[44px] whitespace-nowrap rounded-xl border px-3 text-xs font-extrabold transition-colors ${
          problem ? "border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100"
            : "border-navy-200 bg-white text-navy-900 hover:bg-navy-50"}`}>
        {text}
      </button>
    );
    return (
      <div className="flex w-full flex-wrap items-center gap-1.5" data-testid={`invoice-tooth-control-${index}`}>
        <span className="text-[11px] font-bold text-slate-500">{mode === "arch" ? "الفك:" : mode === "region" ? "النطاق:" : "الأسنان:"}</span>
        {scopeButtons(row, index, mode)}
        {mode !== "arch" && chosenTooth && label ? (
          <span data-testid={`invoice-tooth-chip-${index}`}
            className={`inline-flex min-h-[32px] items-center gap-1 ${groupedTeeth && currentGroup.teeth.length > 1 ? "rounded-xl" : "rounded-full"} border border-navy-200 bg-navy-50 px-3 text-xs font-extrabold text-navy-900`}>
            🦷 <span>{label}</span>
            {!groupedTeeth && row.groupId && row.episodeTeeth && row.episodeTeeth.length > 1 ? (
              <span className="font-semibold text-slate-500">· هذا السطر: {row.toothCode}</span>
            ) : null}
          </span>
        ) : null}
        {usesToothChart(mode) ? openButton(chosenTooth ? "تغيير" : mode === "region" ? "🦷 سن محدد" : "🦷 تحديد الأسنان") : null}
      </div>
    );
  };

  const index = group.indices[0], row = rows[index];
  const toothCount = !historical && (modeOf(row) === "per_tooth_episode" || modeOf(row) === "multi_tooth_episode" || modeOf(row) === "tooth_surfaces") && group.teeth.length > 0;
  return (
    <div key={group.key} data-testid={`invoice-row-${index}`} data-row-key={row.key} data-tooth={row.toothCode ?? ""}
      data-display-group={row.displayGroupId ?? ""} data-tooth-count={group.teeth.length}
      className={`${workspace.line} space-y-3 ${
        row.groupId ? "border-sky-200 border-s-4 border-s-sky-400" : "border-slate-100"}`}>
      <div className={workspace.lineGrid}>
        <div className={workspace.servicePicker}>
          <ServiceSelect
            services={selectorServices}
            value={row.serviceId ? Number(row.serviceId) : null}
            onChange={(id, srv) => {
              if (!checkCanEditRows()) return;
              setSplitNotice(null);
              setRows((current) => {
                const currentRow = current.find(item => item.key === row.key);
                if (!checkCanEditRows() || !currentRow || currentRow.serviceId !== row.serviceId) return current;
                return replaceDisplayGroupService(current, group.keys, {
                  serviceId: id ? String(id) : "", doctorId: "", manual: false, priceReason: "",
                  price: srv && invoiceOfferedPrice(srv, currency) !== null ? formatAmount(invoiceOfferedPrice(srv, currency)!, currency) : "",
                  // Clear catalogue-origin text before the empty choice loses its service identity.
                  description: srv ? srv.name : currentRow.serviceId ? "" : currentRow.description,
                }, invoiceToothMode(srv?.category), displayContext);
              });
            }}
            base={currency}
            catalogCurrency={currency}
            allowManual={true}
            manualSelected={row.manual === true}
            onManualSelect={() => {
              if (!checkCanEditRows()) return;
              setSplitNotice(null);
              setRows(current => {
                const at = current.findIndex(item => item.key === row.key);
                if (!checkCanEditRows() || at < 0 || current[at].serviceId !== row.serviceId) return current;
                if (!current[at].serviceId) return selectManualLine(current, at);
                return replaceDisplayGroupService(current, group.keys, { serviceId: "", doctorId: "", manual: true,
                  description: "", price: "", priceReason: "" }, "none", displayContext);
              });
            }}
            placeholder="— اختر الخدمة المصنفة أو بند يدوي —"
            ariaLabel="الخدمة" compact
          />
          {isClinical(row.serviceId) ? <span className={workspace.unit}>{modeOf(row) === "per_tooth_episode" || modeOf(row) === "tooth_surfaces" || !historical && modeOf(row) === "multi_tooth_episode" ? "لكل سن" : "للمجموعة / الحالة"}</span> : null}
        </div>
        {!row.serviceId ? (
          <input
            value={row.description}
            onChange={(event) => setRows((current) => current.map((item, i) =>
              i === index ? { ...item, description: event.target.value } : item))}
            placeholder="وصف البند المخصص"
            aria-label="وصف البند"
            className={`${workspace.manualDescription} w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm`}
          />
        ) : null}
        <div className={workspace.linePrice}>
          <label className="text-[11px] font-bold text-slate-500">سعر الوحدة ({CURRENCY_LABEL[currency]}):</label>
          <input
            value={row.price}
            onChange={(event) => editGroup(group.keys, { price: event.target.value })}
            placeholder="السعر"
            aria-label="السعر"
            inputMode="decimal"
            dir="ltr"
            className="w-32 min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-sm font-semibold tabular-nums text-center"
          />
        </div>
        {row.serviceId && (() => {
          const service = services.find((item) => String(item.id) === row.serviceId);
          const typed = row.price.trim() ? parseAmount(row.price, currency) : null;
          const catalogue = service ? invoiceOfferedPrice(service, currency) : null;
          const roundedZero = service?.invoiceQuotes?.[currency]?.source === "converted" && service.invoiceQuotes[currency]?.minor === 0;
          const differs = service ? roundedZero || typed !== null && (catalogue === null || typed !== catalogue) : false;
          return differs ? (
            <input
              value={row.priceReason}
              onChange={(event) => editGroup(group.keys, { priceReason: event.target.value })}
              placeholder={catalogue === null ? "سبب التسعير اليدوي بهذه العملة" : "سبب تغيير السعر عن الدليل"}
              aria-label="سبب تغيير السعر"
              maxLength={300}
              className={`${workspace.priceReason} w-full rounded-xl border border-amber-200 bg-amber-50/50 px-3 py-2 text-xs`}
            />
          ) : null;
        })()}
        {row.serviceId ? <p className="text-[10px] leading-5 text-slate-600" data-testid={`invoice-price-source-${index}`}>{serviceOf(row.serviceId)?.invoiceQuotes?.[currency]?.source === "converted"
          ? serviceOf(row.serviceId)?.invoiceQuotes?.[currency]?.minor === 0
            ? `مصدر الحساب: تحويل من اليمني بسعر صرف ${serviceOf(row.serviceId)?.invoiceQuotes?.[currency]?.rate}؛ قُرّب إلى صفر ويتطلب تسعيرًا يدويًا موجبًا.`
            : `${parseAmount(row.price, currency) !== serviceOf(row.serviceId)?.invoiceQuotes?.[currency]?.minor ? "سعر يدوي بالاتفاق؛ " : ""}سعر محوّل مقترح من اليمني ${formatMoney(serviceOf(row.serviceId)?.invoiceQuotes?.[currency]?.minor ?? 0, currency)} · سعر الصرف ${serviceOf(row.serviceId)?.invoiceQuotes?.[currency]?.rate} ر.ي لكل ${currency} · تقريب لأقرب وحدة كاملة`
          : serviceOf(row.serviceId) && invoiceCatalogPrice(serviceOf(row.serviceId)!, currency) !== null ? "سعر صريح مسجّل بعملة الفاتورة" : "تسعير يدوي بعملة الفاتورة — السبب إلزامي"}</p> : null}
        <div className={workspace.quantity}>
          <label className="text-[11px] font-bold text-slate-500">الكمية:</label>
          <input
            value={toothCount ? group.teeth.length : row.quantity}
            onChange={(event) => { if (!toothCount) editGroup(group.keys, { quantity: event.target.value }); }}
            aria-label="الكمية"
            disabled={toothCount || historical && isClinical(row.serviceId) || !invoiceQuantityAllowed(serviceOf(row.serviceId)?.category ?? null, 2)}
            title={toothCount ? "الكمية من عدد الأسنان المحددة؛ عدّلها من مخطط الأسنان" : undefined}
            inputMode="numeric"
            dir="ltr"
            className="w-16 rounded-xl border border-slate-200 bg-white px-2 py-2 text-sm font-semibold text-center"
          />
        </div>
        <div className={workspace.lineTotal} data-testid={`invoice-line-total-${index}`}><span>إجمالي البند</span><strong>{group.indices.some(one => inputProblems[one]) ? "راجع المبلغ" : formatMoney(group.indices.reduce((sum, one) => sum + previewAmount(one), 0), currency)}</strong></div>
        {rows.length > 1 || toothCount ? (
          <button
            type="button"
            onClick={() => {
              if (!checkCanEditRows()) return;
              setSplitNotice(null);
              setRows(current => { const next = removeDisplayGroupRows(current, group.keys, displayContext); return next.length ? next : [blankInvoiceRow(nextRowKey())]; });
            }}
            className={workspace.removeLine}
            title="حذف البند"
            aria-label={`حذف البند ${index + 1}`}
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        ) : null}
        {isClinical(row.serviceId) ? (
          <label className={workspace.provider}>
            <span className="mb-1 block text-[11px] font-bold text-slate-500">الطبيب المكلّف بهذا العمل</span>
            <select aria-label="الطبيب المكلّف بالبند" data-testid={`invoice-provider-${index}`} value={row.doctorId}
              onChange={(event) => editGroup(group.keys, { doctorId: event.target.value })}
              className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs">
              <option value="">غير محدد</option>
              {doctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
            </select>
            {!doctorCatalog ? <span className="mt-1 block text-[10px] text-slate-500">قائمة الأطباء لم تُتحقق بعد؛ لا يُعيّن طبيب تلقائيًا.</span> : null}
          </label>
        ) : null}
        {isClinical(row.serviceId) ? <div className={workspace.toothGroup}>{toothControl(row, index, group)}</div> : null}
      </div>
      {(() => {
        const details = group.indices.map((memberIndex) => {
          const memberRow = rows[memberIndex];
          return <Fragment key={memberRow.key}>
            {group.grouped ? <div className="flex items-center justify-between gap-2 text-xs">
              <strong>{modeOf(memberRow) === "tooth_surfaces" ? selectionLabel(modeOf(memberRow), memberRow) : `سن ${memberRow.toothCode}`}</strong>
              <button type="button" data-testid={`invoice-split-tooth-${memberIndex}`}
                onClick={() => { if (checkCanEditRows()) { setSplitNotice(null); setRows(current => splitDisplayGroupRow(current, memberRow.key)); } }}
                className="min-h-11 rounded-lg border border-slate-200 px-3">فصل سن {memberRow.toothCode}</button>
            </div> : null}
            {inputProblems[memberIndex] ? <p role="alert" data-testid={`invoice-input-problem-${memberIndex}`}
              className="text-[11px] font-bold text-rose-800">{inputProblems[memberIndex]}</p> : null}
            {toothProblems[memberIndex] ? (
              <p data-testid={`invoice-tooth-problem-${memberIndex}`} className="text-[11px] font-bold text-amber-800">
                {toothProblems[memberIndex]}
              </p>
            ) : null}
            {isClinical(memberRow.serviceId) && (() => {
              const itemId = selected.itemIds.get(memberRow.key) ?? null;
              const choices = (selectionEvidence?.itemChoices.get(memberRow.key) ?? []).filter((choice) =>
                (selected.existingPlanId === null || choice.planId === selected.existingPlanId)
                && (!memberRow.caseId || choice.clinicalCaseId === null || choice.clinicalCaseId === Number(memberRow.caseId)));
              if (!choices.length && itemId === null) return null;
              return <label className="block min-w-0 rounded-lg border border-sky-200 bg-white p-2">
                <span className="mb-1 block text-xs font-bold text-slate-700">بند الخطة المقصود لهذا العمل</span>
                <select aria-label="بند الخطة المقصود" data-testid={`invoice-plan-item-${memberIndex}`}
                  value={itemId ?? ""} disabled={busy || !selectionEvidence}
                  onChange={(event) => {
                    const next = event.target.value ? Number(event.target.value) : null;
                    setSelection((current) => selectInvoiceItem(current, selectionOwner, memberRow.key, next, choices) ?? current);
                  }}
                  className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs disabled:opacity-60">
                  <option value="">دون اختيار صريح — يجب حسم تعدد البنود</option>
                  {itemId !== null && !choices.some((choice) => choice.id === itemId)
                    ? <option value={itemId} disabled>بند #{itemId} — يحتاج إعادة التحقق</option> : null}
                  {choices.map((choice) => <option key={choice.id} value={choice.id}>
                    بند #{choice.id} · خطة #{choice.planId}{choice.clinicalCaseId !== null ? ` · حالة #${choice.clinicalCaseId}` : ""}
                  </option>)}
                </select>
                <span className="mt-1 block text-[11px] text-slate-500">الاختيار لا يتجاوز الفواتير السابقة أو الاتفاق التاريخي؛ يعيد الخادم التحقق عند الحفظ.</span>
              </label>;
            })()}
            {(() => {
              if (historical) {
                const indexInRequest = rows.slice(0, memberIndex).filter(one => one.serviceId || one.description.trim()).length;
                const proof = historicalEvidence?.lines[indexInRequest];
                return <details className={workspace.linkProof} open={!proof || proof.case.mode === "choose"}>
                  <summary><Link2 size={14} aria-hidden="true" /> {proof ? "ربط الخطة والحالة جاهز للمراجعة" : "مراجعة ربط العلاج"}</summary>
                  <div role="status" data-testid={`historical-clinical-preview-${memberIndex}`} data-preview-state={proof ? "ready" : currentHistorical?.status ?? "pending"} className="text-xs leading-6">
                  {proof ? <><p>{proof.planId ? `إضافة بند للخطة #${proof.planId}` : "بند ضمن خطة علاج جديدة"} · {proof.case.mode === "existing" ? `الحالة القائمة #${proof.case.id}` : proof.case.mode === "new" ? "حالة تخصصية للعلاج السابق" : proof.case.mode === "choose" ? "اختر الحالة المقصودة" : "علاج مغطّى بالاتفاق"}</p>
                    {proof.case.mode === "choose" ? <select aria-label="الحالة التاريخية" value={memberRow.caseId} onChange={event => setRows(current => current.map((one, i) => i === memberIndex ? { ...one, caseId: event.target.value } : one))}><option value="">اختر الحالة</option>{proof.case.options.map(option => <option key={option.id} value={option.id}>{option.title}</option>)}</select> : null}</>
                    : historicalParsed && !historicalParsed.ok ? historicalParsed.message : currentHistorical?.message ?? "أكمل الحقائق التاريخية لمعاينة الربط."}
                  {currentHistorical?.status === "unavailable" ? <button type="button" className="mr-2 underline" onClick={() => setPreviewRetry(value => value + 1)}>إعادة المعاينة</button> : null}
                </div></details>;
              }
              if (!isClinical(memberRow.serviceId)) return null;
              if (inputProblems[memberIndex]) return <div role="status" data-testid={`invoice-clinical-preview-${memberIndex}`} data-preview-state="invalid"
                className="text-[11px] font-bold text-rose-800">صحّح بيانات البند قبل معاينة الربط السريري.</div>;
              const evidence = previewForRow(currentPreview, previewKey, memberRow.key);
              const preview = evidence.line;
              if (!preview) return (
                <div role="status" data-testid={`invoice-clinical-preview-${memberIndex}`} data-preview-state={evidence.status}
                  className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900">
                  {evidence.status === "refused" ? evidence.message ?? "راجع بيانات الفاتورة قبل الحفظ."
                    : evidence.status === "pending" ? "جارٍ التحقق من الربط السريري لهذا البند…"
                    : "تعذّر التحقق من الربط السريري. أعد المحاولة قبل حفظ الفاتورة."}
                  {evidence.status === "unavailable" ? <button type="button" onClick={() => setPreviewRetry((value) => value + 1)}
                    className="ms-2 underline">إعادة المعاينة</button> : null}
                </div>
              );
              const caseText = !preview.case ? null
                : preview.case.mode === "existing" ? `سيتم الربط بالحالة الموجودة: ${preview.case.title ?? `#${preview.case.id}`}`
                : preview.case.mode === "new" ? "سيتم إنشاء حالة أولية تحتاج تقييم الطبيب"
                : preview.case.mode === "bridge" ? "سيتم الربط بحالة التقويم القائمة"
                : preview.case.mode === "choose" ? "للمريض أكثر من حالة مفتوحة لهذا التخصص — اختر الحالة"
                : null;
              return (
                <details className={workspace.linkProof} open={evidence.status !== "ready" || preview.case?.mode === "choose"}>
                  <summary><Link2 size={14} aria-hidden="true" /> {group.grouped ? `سن ${memberRow.toothCode} · ` : ""}{evidence.status === "ready" ? "ربط الخطة والحالة جاهز للمراجعة" : "مراجعة ربط العلاج"}</summary>
                  <div role="status" data-testid={`invoice-clinical-preview-${memberIndex}`} data-preview-state={evidence.status} className="text-xs leading-6">
                  {evidence.status === "ready" ? <p>هذه الفاتورة ستنشئ/تربط علاجًا سريريًّا للمريض — {preview.specialtyLabel}: {preview.item?.mode === "existing" ? (preview.item.id !== null ? `بند الخطة القائم #${preview.item.id}` : "بند خطة قائم لا يطابق هذا السطر") : "بند خطة جديد"}
                    {` · ${formatMoney(previewAmount(memberIndex), currency)}`}</p> : <p>لا يمكن حفظ هذا البند قبل معالجة سبب الرفض.</p>}
                  {caseText && (evidence.status === "ready" || preview.case?.mode === "choose") ? <p>{caseText}</p> : null}
                  {preview.case?.mode === "choose" || (preview.case?.options.length ?? 0) > 1 ? (
                    <select value={memberRow.caseId} aria-label="الحالة"
                      onChange={(event) => setRows((current) => current.map((item, i) => i === memberIndex ? { ...item, caseId: event.target.value } : item))}
                      className="mt-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs">
                      <option value="">— اختر الحالة —</option>
                      {preview.case?.options.map((option) => <option key={option.id} value={option.id}>{option.title}</option>)}
                    </select>
                  ) : null}
                  {preview.refusalMessage ? <p>{preview.refusalMessage}</p> : null}
                  {evidence.status === "ready" && (preview.financialReviewRequired || !memberRow.doctorId) ? <p data-testid={`invoice-provider-review-${memberIndex}`}
                    className="mt-1 text-amber-900">نسبة هذا الالتزام للطبيب غير محسومة؛ تُحفظ الفاتورة، وتبقى المراجعة المالية مطلوبة قبل التوقيع.</p> : null}
                </div></details>
              );
            })()}
          </Fragment>;
        });
        if (!group.grouped) return details;
        const needsDecision = group.indices.some(one => inputProblems[one] || toothProblems[one]
          || previewForRow(currentPreview, previewKey, rows[one].key).status === "refused"
          || currentPreview?.byRow.get(rows[one].key)?.case?.mode === "choose"
          || (selectionEvidence?.itemChoices.get(rows[one].key)?.length ?? 0) > 1);
        return <details className="text-xs" data-testid={`invoice-group-details-${index}`} open={needsDecision}>
          <summary className="cursor-pointer font-bold text-sky-800">تفاصيل الأسنان / فصل سن بطبيب أو سعر مختلف</summary>
          <div className="mt-2 space-y-2">{details}</div>
        </details>;
      })()}
    </div>
  );
}
