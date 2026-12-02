// Per-key write classes from Claude M2 e01d667f5, applied to settings defined by the released Mini runtime.
import { roleCan, canManageCategory } from "./settings-permissions";
import { settingDefinition } from "./settings-definitions";
import type { StaffAccessOverrides } from "./staff-access-types";
type SettingWriteClass = "operational" | "finance" | "authority" | "integration" | "backup";
interface KeyClass { readonly class: SettingWriteClass; readonly forReview?: string }
const k = (cls: SettingWriteClass, forReview?: string): KeyClass => Object.freeze(forReview ? { class: cls, forReview } : { class: cls });

export const SETTING_KEY_CLASSES: Readonly<Record<string, KeyClass>> = Object.freeze({
  // Clinic identity printed on every report (owner decision on report identity).
  "clinic.name": k("operational", "Report identity: confirm delegates may edit it, or make it owner-only."),
  "clinic.lead_doctor": k("operational", "Report identity: confirm delegates may edit it, or make it owner-only."),
  "clinic.lead_doctor_title": k("operational", "Report identity: confirm delegates may edit it, or make it owner-only."),
  "clinic.lead_doctor_credentials": k("operational", "Report identity: confirm delegates may edit it, or make it owner-only."),
  "clinic.phone": k("operational"),
  "clinic.address": k("operational"),
  "display.tagline": k("operational"),
  // Hours, capacity and scheduling.
  "clinic.day_start": k("operational"), "clinic.day_end": k("operational"),
  "clinic.shift2_start": k("operational"), "clinic.shift2_end": k("operational"),
  "clinic.chairs": k("operational"),
  "scheduling.max_days_ahead": k("operational"), "scheduling.emergency_reserve_minutes": k("operational"),
  "scheduling.new_patient_daily_limit": k("operational"), "scheduling.waiting_list_hold_days": k("operational"),
  "scheduling.near_capacity_percent": k("operational"), "lab.default_days": k("operational"),
  // Patient workflow, reception and waiting-room display.
  "patients.referral_sources": k("operational"), "patients.flags": k("operational"),
  "followup.proposal_days": k("operational"), "recall.lapse_weeks": k("operational"), "ops.follow_up_lookback_days": k("operational"),
  "display.privacy_mode": k("operational", "Waiting-room privacy: confirm delegates may relax it."),
  "display.voice_uri": k("operational"), "display.voice_rate": k("operational"), "display.voice_pause_ms": k("operational"),
  "display.voice": k("operational"), "display.delay_notice": k("operational"), "display.show_ortho": k("operational"),
  "display.announcements": k("operational"),
  "ops.late_tolerance_minutes": k("operational"), "ops.wait_warning_minutes": k("operational"), "ops.wait_critical_minutes": k("operational"),
  "ops.require_clearance_before_call": k("operational"),
  "reception.balance_warning_minor": k("finance"),
  // Clinical working references.
  "clinical.phrases_complaint": k("operational"), "clinical.phrases_exam": k("operational"),
  "clinical.phrases_diagnosis": k("operational"), "clinical.phrases_next": k("operational"),
  "plans.specialty_templates": k("operational"), "ortho.adjustment_service_ids": k("finance"),
  "clinical.medical_history_review_months": k("operational"), "documents.max_megabytes": k("operational"),
  "inventory.expiry_soon_days": k("operational"),
  // Finance.
  "finance.base_currency": k("finance"), "finance.rate.SAR": k("finance"), "finance.rate.USD": k("finance"),
  "finance.rate_max_age_days": k("finance"), "finance.locked_before": k("finance"),
  "finance.commission_material_rate": k("finance"), "billing.max_discount_percent": k("finance"),
  "documents.invoice_prefix": k("finance"), "documents.receipt_prefix": k("finance"),
  "documents.voucher_prefix": k("finance"), "documents.reversal_prefix": k("finance"),
  // Authority semantics: the value decides who may do what.
  "workflow.doctor_financial_view": k("authority"),
  "finance.reception_adds_opening_balance": k("authority"),
  // Owner decision 6629149113: who besides the owner may waive an outside-contract ortho adjustment.
  "ortho.case_doctor_no_charge": k("authority"),
  // Integrations: the value sends data out of the clinic.
  // Main adds external/public identity controls. Keep the existing owner-only
  // integration boundary; a generic operational grant must not publish identity.
  // Photo keys are additionally systemLocked and use their held dedicated route.
  "lab.patient_identity_mode": k("integration"),
  "clinic.login_photo_asset": k("integration"), "clinic.login_photo_visible": k("integration"),
  "reminders.auto_enabled": k("integration"), "messaging.consent_mode": k("integration"),
  "reminders.auto_template": k("integration"), "reminders.auto_language": k("integration"),
  "ai.clinical_external": k("integration"),
  // Backup.
  "backup.enabled": k("backup"), "backup.schedule_enabled": k("backup"), "backup.schedule_time": k("backup"),
  "backup.schedule_timezone": k("backup"), "backup.retention_daily_count": k("backup"),
  "backup.retention_weekly_count": k("backup"), "backup.destination_railway_volume": k("backup"),
  "backup.destination_s3": k("backup"), "backup.destination_google_drive": k("backup"),
});

type Account = { role: string; staffAccessOverrides?: StaffAccessOverrides };
export function mayViewSettings(account: Account) {
  return account.staffAccessOverrides?.["settings.view"] ?? roleCan(account.role, "settings.view");
}
export function settingRights(account: Account, key: string, owner: boolean) {
  const definition = settingDefinition(key);
  if (!definition || !mayViewSettings(account)) return { read: false, write: false };
  const legacyRead = roleCan(account.role, "settings.view");
  const rule = SETTING_KEY_CLASSES[key];
  const group = rule?.class;
  const reserved = group === "authority" || group === "integration" || group === "backup"
    || !group && ["backup","security","integrations","staff","messaging","branding"].includes(definition.category);
  const baseWrite = canManageCategory(account.role, definition.category);
  const action = group === "finance" ? "settings.finance.edit" : "settings.operational.edit";
  const granted = account.staffAccessOverrides?.[action] ?? baseWrite;
  const identified = group === "finance" || group === "operational";
  const safe = identified && !rule?.forReview && definition.sensitivity !== "secret";
  return { read: legacyRead || (safe && (group === "operational" || granted)), write: !definition.systemLocked
    && (reserved ? owner : granted && (safe || baseWrite)) };
}
