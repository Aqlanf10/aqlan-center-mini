/**
 * صلاحيات الإعدادات — فوق نموذج الأدوار القائم لا بديلًا عنه.
 *
 * المشروع يملك ثلاثة أدوار و«صلاحيات طبيب» لكل مستخدم. هذا الملفّ لا يخترع نموذجًا
 * ثانيًا: يترجم الفئة إلى صلاحيةٍ لازمة، ويسأل النموذج القائم هل يملكها الفاعل.
 *
 * والقاعدة التي يفرضها: **الاستقبال التي تفتح «إعدادات عامة» لا تفتح «المالية»**.
 * تدرّجُ الصلاحية بالفئة لا بالشاشة، لأن الشاشة تُتجاوز والمسار لا يُتجاوز.
 */
import type { Role } from "./roles";
import { CATEGORY_LABEL, type SettingCategory, type SettingDefinition, type SettingPermission } from "./settings-definitions";

export type SettingsAction = SettingPermission | "settings.view" | "settings.view_history";

/** الصلاحية اللازمة لإدارة كل فئة. */
export const CATEGORY_PERMISSION: Record<SettingCategory, SettingPermission> = {
  general: "settings.manage",
  hours: "settings.manage",
  scheduling: "settings.manage",
  visit_types: "settings.manage",
  capacity: "settings.manage",
  patient_workflow: "settings.manage",
  clinical: "settings.manage",
  ortho: "settings.manage",
  finance: "settings.manage_finance",
  reception: "settings.manage",
  messaging: "settings.manage",
  complaints: "settings.manage",
  daily_closing: "settings.manage",
  reports: "settings.manage",
  staff: "settings.manage_permissions",
  branding: "settings.manage",
  backup: "settings.manage_backup",
  integrations: "settings.manage_integrations",
  feature_flags: "settings.manage",
  system: "settings.manage",
};

/**
 * ما يملكه كل دور اليوم.
 *
 * المدير يملك كل شيء — وهذا هو السلوك القائم قبل هذه المرحلة، فلا يُضيَّق عليه.
 * والاستقبال والطبيب يقرآن ولا يكتبان: كانا كذلك فعلًا (المسار يرفض غير المدير)،
 * والجديد أن القراءة صارت صلاحيةً مسمّاة بدل أن تكون «كلّ من يملك جلسة».
 */
const ROLE_ACTIONS: Record<Role, readonly SettingsAction[]> = {
  admin: [
    "settings.view",
    "settings.view_history",
    "settings.manage",
    "settings.manage_finance",
    "settings.manage_permissions",
    "settings.manage_integrations",
    "settings.manage_backup",
  ],
  reception: ["settings.view"],
  doctor: ["settings.view"],
  // (P2-1) الكاشير والمحاسب خارج شاشة الإعدادات كليًّا — الباب يمنعهما منها أصلًا.
  cashier: [],
  accountant: [],
  /* (P0-F) المساعد السريري: لا إعدادات إطلاقًا. */
  assistant: [],
};

export function roleCan(role: string | null | undefined, action: SettingsAction): boolean {
  const actions = ROLE_ACTIONS[(role ?? "") as Role];
  return actions ? actions.includes(action) : false;
}

export function canManageCategory(role: string | null | undefined, category: SettingCategory): boolean {
  return roleCan(role, CATEGORY_PERMISSION[category]);
}

/** رسالة الرفض تسمّي الفئة — «ممنوع» وحدها لا تقول للمستخدم ما يطلبه من مديره. */
export function denialMessage(category: SettingCategory): string {
  return `تعديل إعدادات «${CATEGORY_LABEL[category]}» يحتاج صلاحيةً أعلى.`;
}

/**
 * The staff settings grant is a basic read-only administrative view, not
 * permission to inspect financial policy, backups, integration state or
 * private login-photo metadata. Runtime/reference APIs keep their own guards
 * and continue supplying operational settings independently of this screen.
 * Explicit category allowlists default-deny new sensitive categories.
 */
const BASIC_SETTING_CATEGORIES: ReadonlySet<SettingCategory> = new Set([
  "general", "hours", "scheduling", "visit_types", "capacity",
  "patient_workflow", "reception", "branding",
]);

export const SETTINGS_READER_GRANT_KEYS = [
  "canViewClinicFinance", "canEditFinanceSettings",
  "canEditOperationalSettings", "canExportData", "canManageUsers",
] as const;
export type SettingsReaderGrantKey = typeof SETTINGS_READER_GRANT_KEYS[number];
export type SettingsReaderGrants = Readonly<Partial<Record<SettingsReaderGrantKey, boolean>>>;

/** The live server supplies all flags; omitted flags only preserve the
 * pre-existing admin UI baseline for legacy snapshots. */
export function canReadSettingDefinition(
  role: string | null | undefined,
  definition: SettingDefinition,
  grants: SettingsReaderGrants = {},
): boolean {
  if (role === "admin") {
    const can = (key: SettingsReaderGrantKey) => grants[key] !== false;
    if (definition.category === "finance") {
      if (definition.sensitivity === "secret") return can("canEditFinanceSettings");
      return can("canEditFinanceSettings") || can("canViewClinicFinance");
    }
    if (definition.category === "backup") {
      return can("canExportData") && (definition.sensitivity !== "secret" || can("canEditOperationalSettings"));
    }
    if (definition.category === "staff") return can("canManageUsers") || can("canEditOperationalSettings");
    if (definition.category === "integrations" || definition.category === "feature_flags" ||
        definition.category === "system" || definition.sensitivity === "secret" ||
        definition.key === "clinic.login_photo_asset" || definition.key === "clinic.login_photo_visible") {
      return can("canEditOperationalSettings");
    }
    return true;
  }
  if (role !== "reception" && role !== "doctor") return false;
  if (definition.sensitivity === "secret") return false;
  if (definition.key === "clinic.login_photo_asset" || definition.key === "clinic.login_photo_visible") return false;
  if (BASIC_SETTING_CATEGORIES.has(definition.category)) return true;
  return role === "doctor" && (definition.category === "clinical" || definition.category === "ortho");
}
