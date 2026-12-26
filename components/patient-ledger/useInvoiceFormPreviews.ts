"use client";

import { useEffect, useState } from "react";
import type { Currency } from "@/lib/money";
import { parseHistoricalDocument } from "@/lib/legacy-treatment-document";
import { readHistoricalPreview, type HistoricalPreview } from "@/lib/historical-document-receipt";
import { clinicDateString } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import type { InvoiceTemplateDraft } from "../InvoiceTemplatePicker";
import { readInvoiceTemplatePreview } from "../dental/invoice-template-preview";
import { readInvoiceSelectionPreview } from "../dental/invoice-selection-state";
import type { Service } from "./patientLedgerTypes";
import { record } from "./patientLedgerValidation";
import type { PreviewStateWithTemplate } from "./invoiceFormHelpers";

export function useInvoiceFormPreviews(params: {
  historical: boolean;
  canSubmit: boolean;
  commandLocked: boolean;
  patientId: number;
  currency: Currency;
  discount: string;
  discountReason: string;
  idempotencyKey: string;
  historicalPaid: string;
  historicalDate: string;
  historicalNote: string;
  previewKey: string;
  previewRetry: number;
  authority: object;
  services: Service[];
  doctors: { id: number; name: string }[];
  doctorCatalog: { patientId: number; owner: object; rows: { id: number; name: string }[] } | null;
  role: string;
}) {
  const {
    historical, canSubmit, commandLocked, patientId, currency, discount, discountReason,
    idempotencyKey, historicalPaid, historicalDate, historicalNote, previewKey, previewRetry,
    authority, services, doctors, doctorCatalog, role,
  } = params;

  const [previewState, setPreviewState] = useState<PreviewStateWithTemplate | null>(null);
  // A state-owned generation survives ordinary renders, but never revives an earlier A after A -> B -> A.
  // React restarts this component before committing when the guarded render-time adjustment runs.
  const [previewGeneration, setPreviewGeneration] = useState(() => ({ previewKey, authority }));
  const previewOwner = previewGeneration.previewKey === previewKey && previewGeneration.authority === authority
    ? previewGeneration : { previewKey, authority };
  if (previewOwner !== previewGeneration) setPreviewGeneration(previewOwner);
  // Forget old evidence rather than reviving it if inputs later return to an earlier value.
  if (previewState && (previewState.requestKey !== previewKey || previewState.owner !== previewOwner)) setPreviewState(null);

  useEffect(() => {
    if (historical || !canSubmit || commandLocked) return;
    const request = JSON.parse(previewKey) as {
      patientId: number; visitId?: number; currency: Currency; discount: string; discountReason: string; idempotencyKey: string;
      existingPlanId: number | null;
      templateDraft: InvoiceTemplateDraft | null;
      rows: { key: string; clinical: boolean; planItemId?: number | null; [field: string]: unknown }[];
    };
    if ((!request.templateDraft && !request.rows.length) || request.rows.some((row) => row.inputProblem)) return;
    const controller = new AbortController();
    const unavailable = () => {
      if (!controller.signal.aborted) setPreviewState({ owner: previewOwner, requestKey: previewKey, status: "unavailable", byRow: new Map() });
    };
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      deadline = setTimeout(() => { unavailable(); controller.abort(); }, 15_000);
      void fetch("/api/invoices/clinical-preview", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({
          patientId: request.patientId, ...(request.visitId !== undefined ? { visitId: request.visitId } : {}), currency: request.currency,
          existingPlanId: request.existingPlanId,
          ...(request.templateDraft ? { templateSelection: request.templateDraft.selection } : {}),
          discount: request.discount, discountReason: request.discountReason, idempotencyKey: request.idempotencyKey,
          items: request.rows.map((row) => {
            const { key, clinical, inputProblem, ...item } = row;
            void key; void clinical; void inputProblem;
            return item;
          }),
        }),
      }).then(async (response) => {
        const payload: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok && [400, 401, 403, 409, 422].includes(response.status)
          && record(payload) && typeof payload.message === "string" && payload.message.trim()) {
          setPreviewState({ owner: previewOwner, requestKey: previewKey, status: "refused", message: payload.message.slice(0, 1500), byRow: new Map() });
          return;
        }
        const evidence = response.ok ? request.templateDraft
          ? readInvoiceTemplatePreview(payload, request.rows, request.existingPlanId, {
              template: request.templateDraft.template, selection: request.templateDraft.selection, catalogServices: services, currency,
            })
          : readInvoiceSelectionPreview(payload, request.rows, request.existingPlanId) : null;
        if (!evidence) { unavailable(); return; }
        setPreviewState({ owner: previewOwner, requestKey: previewKey, status: "ready", ...evidence });
      }).catch(unavailable).finally(() => clearTimeout(deadline));
    }, 350);
    return () => { controller.abort(); clearTimeout(timer); clearTimeout(deadline); };
  }, [previewKey, previewOwner, canSubmit, commandLocked, services, historical, currency]);

  const historicalSource = {
    patientId, currency, discount, discountReason, idempotencyKey, previouslyPaidAmount: historicalPaid, historicalAsOf: historicalDate, note: historicalNote.trim() || null,
    items: (JSON.parse(previewKey) as { rows: Record<string, unknown>[] }).rows.map(row => {
      const { key, clinical, inputProblem, planItemId, ...item } = row; void key; void clinical; void inputProblem; void planItemId; return item;
    }), repaymentTerms: { mode: "full", installments: [] }, repaymentRemainingMinor: 0, repaymentVersion: 0, repaymentSourceHash: null,
  };
  const historicalKey = JSON.stringify(historicalSource);
  const historicalServices = new Map(services.map(service => [service.id, {
    ...service, priceSarMinor: service.priceSarMinor ?? null, priceUsdMinor: service.priceUsdMinor ?? null,
    priceConfigured: service.priceConfigured ?? false, priceProvisional: service.priceProvisional ?? false, isActive: service.isActive === true, sortOrder: 0,
  }]));
  const historicalParsed = historical ? parseHistoricalDocument(historicalSource, historicalServices, new Set(doctors.map(doctor => doctor.id)),
    { today: clinicDateString(new Date(), CLINIC_ZONE_FALLBACK), role, maxDiscountPercent: 100, rates: Object.fromEntries((["SAR", "USD"] as const).map(code => [code, services.find(service => service.invoiceQuotes?.[code]?.source === "converted")?.invoiceQuotes?.[code]?.rate ?? null])) }) : null;

  const [historicalState, setHistoricalState] = useState<{ owner: object; status: "ready" | "unavailable" | "refused"; message?: string; preview?: HistoricalPreview } | null>(null);
  const currentHistorical = historicalState?.owner === previewOwner ? historicalState : null;

  useEffect(() => {
    if (!historical || !canSubmit || commandLocked || !historicalParsed?.ok) return;
    const input = historicalParsed.value; const controller = new AbortController(); let deadline: ReturnType<typeof setTimeout> | undefined;
    const unavailable = () => { if (!controller.signal.aborted) setHistoricalState({ owner: previewOwner, status: "unavailable", message: "تعذّر التحقق من الاتفاق؛ أعد المعاينة." }); };
    const timer = setTimeout(() => {
      deadline = setTimeout(() => { unavailable(); controller.abort(); }, 15000);
      void fetch(`/api/patients/${patientId}/historical-documents/preview`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: historicalKey })
        .then(async response => {
          const payload: unknown = await response.json().catch(() => null); if (controller.signal.aborted) return;
          if (!response.ok && record(payload) && typeof payload.message === "string") { setHistoricalState({ owner: previewOwner, status: "refused", message: payload.message.slice(0, 1500) }); return; }
          const preview = response.ok ? readHistoricalPreview(payload, input) : null; if (!preview) { unavailable(); return; }
          setHistoricalState({ owner: previewOwner, status: "ready", preview });
        }).catch(unavailable).finally(() => clearTimeout(deadline));
    }, 350);
    return () => { controller.abort(); clearTimeout(timer); clearTimeout(deadline); };
  // The serialized intent and preview lifetime cover every clinical/financial input.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historical, historicalKey, previewOwner, canSubmit, commandLocked, previewRetry, doctorCatalog]);

  const currentPreview = previewState?.owner === previewOwner ? previewState : null;
  const historicalEvidence = currentHistorical?.status === "ready" ? currentHistorical.preview ?? null : null;

  return {
    previewOwner,
    currentPreview,
    historicalSource,
    historicalParsed,
    currentHistorical,
    historicalEvidence,
  };
}
