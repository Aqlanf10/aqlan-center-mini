import type { PatientCase } from './types';

export function buildDeterministicEduCaseCode(seed: string): string {
  const clean = (seed || 'case').trim();
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const num = (Math.abs(hash) % 9000) + 1000;
  return `EDU-${num}`;
}

function isExtraoralPhotoView(viewType: string): boolean {
  const normalized = (viewType || '').trim().toLowerCase();
  return normalized.startsWith('extraoral') || normalized === 'frontal_face' || normalized === 'profile_face';
}

/**
 * Complete de-identification & PHI scrubber for Educational / Anonymized exports
 * (PPTX, PDF, Print, and JSON). Replaces clinic caseNumber with deterministic EDU-XXXX,
 * strips all patient/guardian/contact/address/DOB/nationalId/token identifiers,
 * and enforces mandatory eye/face mask metadata on all extraoral photographs.
 */
export function scrubCaseForAnonymizedExport(patient: PatientCase): {
  scrubbedPatient: PatientCase;
  anonymizedCaseCode: string;
} {
  const anonymizedCaseCode = buildDeterministicEduCaseCode(`${patient.id}:${patient.caseNumber}`);
  const scrubbedMedia = (patient.media ?? []).map((m) => {
    const needsMask = isExtraoralPhotoView(m.viewType);
    const existingEd = m.editorState ?? {
      brightness: 100,
      contrast: 100,
      rotationDeg: 0,
      tiltDeg: 0,
      crop: null,
      annotations: [],
      updatedAt: new Date().toISOString(),
    };
    return {
      ...m,
      uploadedBy: 'Clinician',
      notes: '',
      editorState: needsMask
        ? {
            ...existingEd,
            anonymizeBar: {
              enabled: true,
              yPct: existingEd.anonymizeBar?.yPct ?? 28,
              hPct: existingEd.anonymizeBar?.hPct ?? 12,
            },
          }
        : existingEd,
    };
  });

  const redactTokens = [
    patient.fullName,
    patient.fullNameEn,
    patient.caseNumber,
    patient.phone,
    patient.email,
    patient.nationalId,
    patient.guardianName,
    patient.guardianPhone,
  ]
    .filter((v): v is string => Boolean(v && v.trim().length >= 3))
    .map((v) => v.trim());

  const scrubFreeText = (val: string | undefined): string => {
    if (!val) return '';
    let next = val;
    for (const tok of redactTokens) {
      next = next.split(tok).join(`[${anonymizedCaseCode}]`);
    }
    return next;
  };

  const scrubbedPatient: PatientCase = {
    ...patient,
    caseNumber: anonymizedCaseCode,
    fullName: `حالة سريرية (${anonymizedCaseCode})`,
    fullNameEn: `Clinical Case (${anonymizedCaseCode})`,
    dateOfBirth: '',
    phone: '',
    email: '',
    nationalId: '',
    address: '',
    guardianName: '',
    guardianPhone: '',
    referralSource: '',
    intakeToken: '',
    internalStaffNotes: '',
    chiefComplaintPatientWords: scrubFreeText(patient.chiefComplaintPatientWords),
    patientExpectations: scrubFreeText(patient.patientExpectations),
    diagnosis: {
      ...patient.diagnosis,
      objectiveFindingsSummary: scrubFreeText(patient.diagnosis.objectiveFindingsSummary),
      clinicalInterpretation: scrubFreeText(patient.diagnosis.clinicalInterpretation),
      missingDataNotes: '',
    },
    media: scrubbedMedia,
    customReports: [],
    timeline: [],
    financialReference: undefined,
  };

  return { scrubbedPatient, anonymizedCaseCode };
}
