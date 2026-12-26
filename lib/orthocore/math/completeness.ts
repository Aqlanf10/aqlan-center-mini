import { PatientCase } from "../types";
import { REQUIRED_T0_VIEWS } from "../translations";

/**
 * Computes missing records & clinical completeness checklist for a patient case
 */
export function getCaseCompleteness(c: PatientCase) {
  const missingItems: Array<{ section: string; labelAr: string; labelEn: string }> = [];

  if (!c.chiefComplaintPatientWords?.trim()) {
    missingItems.push({ section: 'intake', labelAr: 'الشكوى الرئيسية بكلمات المريض', labelEn: 'Chief complaint' });
  }
  if (!c.consents.treatmentConsent) {
    missingItems.push({ section: 'intake', labelAr: 'موافقة خطة العلاج غير موقعة', labelEn: 'Treatment consent unsigned' });
  }

  const qFields = [
    { key: 'medicalHistory', ar: 'التاريخ الطبي', en: 'Medical history' },
    { key: 'allergies', ar: 'الحساسية الدوائية', en: 'Allergies' },
    { key: 'medications', ar: 'الأدوية الحالية', en: 'Medications' },
  ] as const;

  for (const f of qFields) {
    if (c.questionnaire[f.key].status === 'unrecorded') {
      missingItems.push({ section: 'questionnaire', labelAr: `${f.ar} (غير مسجل)`, labelEn: `${f.en} (Unrecorded)` });
    }
  }

  if (c.clinicalExam.extraoral.profile.status === 'not_examined') {
    missingItems.push({ section: 'exam', labelAr: 'تقييم البروفايل خارج الفم', labelEn: 'Extraoral profile exam' });
  }
  if (c.clinicalExam.intraoral.overjetMm.status === 'not_examined') {
    missingItems.push({ section: 'exam', labelAr: 'قياس Overjet داخل الفم', labelEn: 'Intraoral Overjet' });
  }

  const t0Views = new Set(c.media.filter((m) => m.stage === 'T0').map((m) => m.viewType));
  const missingT0Views = REQUIRED_T0_VIEWS.filter((v) => !t0Views.has(v.key));
  for (const mv of missingT0Views) {
    missingItems.push({ section: 'media', labelAr: `سجل T0 ناقص: ${mv.ar}`, labelEn: `Missing T0 record: ${mv.en}` });
  }

  if (c.analyses.length === 0) {
    missingItems.push({ section: 'analysis', labelAr: 'لا يوجد تحليل قياسات محفوظ', labelEn: 'No saved measurements analysis' });
  }
  if (c.problems.length === 0) {
    missingItems.push({ section: 'diagnosis', labelAr: 'قائمة المشكلات فارغة', labelEn: 'Empty problem list' });
  }

  return {
    missingItems,
    missingT0Views,
    missingCount: missingItems.length,
    t0CapturedCount: REQUIRED_T0_VIEWS.length - missingT0Views.length,
    t0TotalCount: REQUIRED_T0_VIEWS.length,
  };
}
