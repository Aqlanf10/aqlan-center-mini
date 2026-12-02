import {StaffAccessError} from "./staff-access-error";
import type { SessionPayload } from "./auth";
import { patientLegacyHistory } from "./db";
import { listLegacyTreatmentsWith, type LegacyAgreementView } from "./legacy-treatment-db";
import { listHistoricalDocumentsWith } from "./legacy-treatment-document-db";
import { patientLegacyOnboardingWith } from "./legacy-onboarding-db";
import { requireHistory, withPatientHistory } from "./staff-history-access";
/** Clinical identity of a pre-system agreement: no amount, currency, opening or free text. */
const AGREEMENT_IDENTITY = ["id", "documentId", "patientId", "planItemId", "planId", "caseId", "caseTitle", "serviceId", "serviceName",
  "specialty", "specialtyLabel", "toothCode", "historicalAsOf", "createdBy", "createdAt", "status", "voidedBy", "voidedAt",
  "coverageState", "coverageSite"] as const satisfies readonly (keyof LegacyAgreementView)[];

function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) if (Object.hasOwn(source, key)) out[key] = source[key];
  return out;
}


type HistoricalDocument = Awaited<ReturnType<typeof listHistoricalDocumentsWith>>[number];
const DOCUMENT_IDENTITY = ["id", "version", "revisionId", "patientId", "createdBy", "historicalAsOf"] as const satisfies readonly (keyof HistoricalDocument)[];
const LINE_IDENTITY = ["agreementId", "planItemId", "planId", "caseId", "serviceId", "doctorId", "description", "toothCode", "site"] as const;


export function readHistoryArchive(session: SessionPayload, patientId: number) {
  return withPatientHistory(session, patientId, false, async (client, access) => {
    if (!access.view && ["cashier", "accountant"].includes(session.role)) throw new StaffAccessError(404, "missing", "ملف المريض غير موجود.");
    requireHistory(access.view && access.ledger);
    return patientLegacyHistory(patientId, client);
  });
}

export function readHistoryTreatments(session: SessionPayload, patientId: number) {
  return withPatientHistory(session, patientId, false, async (client, access) => {
    requireHistory(access.view);
    const rows = (await listLegacyTreatmentsWith(client, patientId)).filter(row => row.documentId === null);
    return { agreements: access.ledger ? rows : rows.map(row => pick(row, AGREEMENT_IDENTITY)),
      access: {add: access.canRecord, edit: access.canRecord && access.canEdit, void: access.void} };
  });
}

export function readHistoryCommandAccess(session: SessionPayload, patientId: number) {
  return withPatientHistory(session, patientId, false, async (_client, access) => {
    requireHistory(access.document || access.correct || access.view);
    return {record: access.document && ["admin", "reception"].includes(session.role), correct: access.correct,
      readDocuments: access.view && access.ledger};
  });
}

export function readHistoryDocuments(session: SessionPayload, patientId: number) {
  return withPatientHistory(session, patientId, false, async (client, access) => {
    requireHistory(access.view);
    const rows = await listHistoricalDocumentsWith(client, patientId);
    return { documents: rows.map(row => access.ledger ? { ...row, correctionAvailable: row.correctionAvailable && access.correct }
      : { ...pick(row, DOCUMENT_IDENTITY), lines: row.lines.map(line => pick(line, LINE_IDENTITY)),
        history: row.history.map(entry => pick(entry as Record<string, unknown>, ["version", "created_by", "created_at"])),
        correctionAvailable: false }) };
  });
}

export function readHistoryOnboarding(session: SessionPayload, patientId: number, caseId?: number) {
  return withPatientHistory(session, patientId, false, async (client, access) => {
    requireHistory(access.onboarding);
    const onboarding = await patientLegacyOnboardingWith(client, patientId, caseId);
    if (onboarding && !await access.planSources()) {
      onboarding.financialReference = {state: "restricted", sources: [], clinicalCaseIds: [], hasRecordedSchedule: false};
      onboarding.steps = onboarding.steps.filter(step => step.key === "baseline");
      onboarding.complete = false;
      onboarding.warning = "تفاصيل المرجع المالي غير متاحة بصلاحيتك؛ لا يمكن تأكيد اكتمال التهيئة من هذه الشاشة.";
    }
    return {onboarding};
  });
}
