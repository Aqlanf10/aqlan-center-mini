import type { SessionPayload } from "./auth";
import { getSettingsInTransaction, insertAuditRow } from "./db";
import { effectiveTemplates } from "./specialty-templates";
import { historicalAccess, requireHistory, withPatientHistory, type HistoryAccess } from "./staff-history-access";
import { createLegacyTreatmentOn, previewLegacyTreatmentWith, getLegacyVoidPreviewWith, voidLegacyTreatmentOn,
  LegacyTreatmentWriteError } from "./legacy-treatment-db";
import type { LegacyTreatmentRequest } from "./legacy-treatment";
import type { LegacyVoidMode } from "./legacy-treatment-void";
import { createHistoricalDocumentOn, correctHistoricalDocumentOn, previewHistoricalDocumentWith, type HistoricalCanonicalAuthority } from "./legacy-treatment-document-db";
import { createLegacyBalanceArrangementOn, cancelLegacyBalanceArrangementOn, listLegacyOpeningPositions, listLegacyBalanceArrangements } from "./legacy-balance-arrangements-db";

export function recordHistoryTreatment(session: SessionPayload, patientId: number, request: LegacyTreatmentRequest) {
  return withPatientHistory(session, patientId, true, async (client, access) => {
    requireHistory(access.canRecord);
    // The standalone repayment writer and pre-existing case linkage retain their released admission.
    requireHistory(!request.repaymentTerms || access.sourceWriter);
    requireHistory(access.sourceWriter || request.caseId === null);
    const settings = await getSettingsInTransaction(client);
    const result = await createLegacyTreatmentOn(client, { patientId, request, actor: session.username, actorRole: session.role,
      canEditOpening: access.canEdit, templates: effectiveTemplates(settings["plans.specialty_templates"]).templates, session },
      async () => requireHistory((await historicalAccess(client, session, patientId, true)).canRecord), !access.sourceWriter);
    if (!result.ok) throw new LegacyTreatmentWriteError(result.reason);
    return result;
  });
}

export function previewHistoryTreatment(session: SessionPayload, patientId: number, request: LegacyTreatmentRequest) {
  return withPatientHistory(session, patientId, false, async (client, access) => {
    requireHistory(access.canRecord);
    requireHistory(access.sourceWriter || (!request.repaymentTerms && request.caseId === null));
    const result = await previewLegacyTreatmentWith(client, {patientId, request, canEditOpening: access.canEdit});
    if (result.ok && !access.sourceWriter && result.preview.case)
      requireHistory(result.preview.case.mode === "none" || result.preview.case.mode === "new");
    if (!result.ok || access.ledger || !result.preview.opening) return result;
    const {effect} = result.preview.opening;
    return {...result, preview: {...result.preview, opening: {effect}}};
  });
}

type VoidTarget = {patientId: number; agreementId: number; mode: LegacyVoidMode};
export function previewHistoryVoid(session: SessionPayload, target: VoidTarget) {
  return withPatientHistory(session, target.patientId, false, async (client, access) => {
    requireHistory(access.void && (target.mode === "ordinary" || access.canEdit));
    return getLegacyVoidPreviewWith(client, {...target, actor: session.username, actorRole: session.role});
  });
}
export function applyHistoryVoid(session: SessionPayload, target: VoidTarget & {reason: string; previewToken?: string}) {
  return withPatientHistory(session, target.patientId, true, async (client, access) => {
    requireHistory(access.void && (target.mode === "ordinary" || access.canEdit));
    const result = await voidLegacyTreatmentOn(client, {...target, actor: session.username, actorRole: session.role});
    if (!result.ok) throw new LegacyTreatmentWriteError(result.reason);
    return result;
  });
}

function historicalDocumentAuthority(access: HistoryAccess): HistoricalCanonicalAuthority {
  requireHistory(access.document);
  return { access: { add: true, edit: access.canEdit }, grants: access.price, restrictCaseLinks: !access.sourceWriter };
}

export function previewHistoryDocument(session: SessionPayload, patientId: number, source: Record<string, unknown>) {
  return withPatientHistory(session, patientId, false, (client, access) =>
    previewHistoricalDocumentWith(client, patientId, source, session, historicalDocumentAuthority(access)));
}

export function recordHistoryDocument(session: SessionPayload, patientId: number, source: Record<string, unknown>) {
  return withPatientHistory(session, patientId, true, async (client, access) => {
    const authority = historicalDocumentAuthority(access);
    // The immutable source header records the author's actual admin/reception role (migration 0060).
    requireHistory(session.role === "admin" || session.role === "reception");
    requireHistory(access.sourceWriter || source.repaymentRemainingMinor === 0 && source.repaymentVersion === 0);
    return createHistoricalDocumentOn(client, patientId, source, session, authority);
  });
}

export function correctHistoryDocument(session: SessionPayload, patientId: number, documentId: number, source: Record<string, unknown>) {
  return withPatientHistory(session, patientId, true, async (client, access) => {
    requireHistory(access.correct);
    // Correcting debt schedules remains a separate, released administrative decision.
    requireHistory(session.role === "admin" || source.repaymentRemainingMinor === 0 && source.repaymentVersion === 0);
    return correctHistoricalDocumentOn(client, patientId, documentId, source, session, async () => requireHistory((await historicalAccess(client, session, patientId, true)).correct), {grants: access.price});
  });
}

export function readHistoryArrangements(session: SessionPayload, patientId: number, today: string) {
  return withPatientHistory(session, patientId, false, async (client, access) => {
    requireHistory(access.ledger);
    return {arrangements: await listLegacyBalanceArrangements(patientId, today, false, client), openingPositions: await listLegacyOpeningPositions(patientId, client), canManage: access.arrange};
  });
}

type ArrangementInput = Parameters<typeof createLegacyBalanceArrangementOn>[1];
export async function recordHistoryArrangement(session: SessionPayload, input: ArrangementInput) {
  try {
    return await withPatientHistory(session, input.patientId, true, async (client, access) => {
      requireHistory(access.arrange);
      const result = await createLegacyBalanceArrangementOn(client, {...input, createdBy: session.username});
      if (result.ok) {
        const row = result.arrangement;
        await insertAuditRow(client, {action: "legacy_balance_arrangement.create", entity: "patient", entityId: input.patientId,
          actor: session.username, actorRole: session.role, details: {العملة: row.currency, الرصيد_عند_الترتيب: row.startingDueMinor,
            القسط: row.installmentMinor, النمط: row.cadence, أول_استحقاق: row.firstDueDate, ملاحظة: row.note}});
      }
      return result;
    });
  } catch (error) {
    if ((error as {code?: string})?.code === "23505") return {ok: false, reason: "already_active"} as const;
    throw error;
  }
}
type CancelInput = Parameters<typeof cancelLegacyBalanceArrangementOn>[1];
export function cancelHistoryArrangement(session: SessionPayload, input: CancelInput) {
  return withPatientHistory(session, input.patientId, true, async (client, access) => {
    requireHistory(access.arrange);
    const result = await cancelLegacyBalanceArrangementOn(client, {...input, actor: session.username});
    if (result.ok) await insertAuditRow(client, {action: "legacy_balance_arrangement.cancel", entity: "patient", entityId: input.patientId,
      actor: session.username, actorRole: session.role, details: {الترتيب: input.arrangementId, العملة: result.arrangement.currency,
        القسط: result.arrangement.installmentMinor, السبب: input.reason}});
    return result;
  });
}
