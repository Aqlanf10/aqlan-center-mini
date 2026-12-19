/**
 * نظام الذاكرة السياقية المعزولة والتعلّم المستمر المُراجَع (Scoped Memory & User Learning Store)
 *
 * الضمانات الأمنية والحوكمة:
 * 1. عزل صارم لكل مستخدم (userId) ولكل جلسة ولكل مريض:
 *    - عند استرجاع المريض النشط من الذاكرة يُعاد التحقق عبر `canAccessPatient` على الخادم.
 *    - لا يشارك مستخدم ذاكرة مستخدم آخر أبدًا.
 * 2. التعلم من تصحيحات المستخدم (مثل: "لما أقول لك الشدات أقصد جلسات متابعة التقويم"):
 *    - يُفحص النص بـ `detectPromptInjection` قبل الحفظ وعند الاسترجاع لمنع حقن التعليمات المخزّن.
 *    - يُحفظ محليًا بشكل قابل للاستعراض والمراجعة والحذف عبر `/api/ai/memory`.
 *    - لا يُدرَّب النموذج تلقائيًا على المحادثات أو بيانات المرضى؛ التصدير للتدريب المستقبلي
 *      يقتصر على التصحيحات المعتمدة بعد المراجعة البشرية وإزالة أي بيانات تعريفية.
 * 3. تخزين دائم بدون هجرة DB إضافية (Zero Schema Drift):
 *    - يُحفظ بحدود حجم صارمة داخل جدول `settings` بمفاتيح داخلية معزولة (`ai.memory.u.<id>.v1`
 *      و`ai.learning.u.<id>.v1` و`ai.learning.clinic.v1`) لا تخرج في `GET /api/settings`،
 *      وتُشمل تلقائيًا في النسخ الاحتياطي، مع بديل بالذاكرة عند العمل بدون قاعدة بيانات.
 */

import { getPool, recordAudit } from "../db";
import { canAccessPatient } from "../patient-access";
import { deIdentifyClinicalContext } from "../ai-tools/privacy";
import type { SessionPayload } from "../auth";
import { normalizeArabic } from "./arabic-normalizer";

export interface ActiveDraftContext {
  kind: "book_appointment" | "reschedule_appointment" | "create_lab_order" | "whatsapp_reminder";
  patientId?: number | null;
  patientName?: string | null;
  date?: string;
  time?: string;
  doctorName?: string;
  appointmentId?: number;
  notes?: string;
  updatedAt: string;
}

export interface UserConversationMemory {
  version: 1;
  userId: number;
  sessionId: string;
  activePatientId: number | null;
  activePatientName: string | null;
  activePatientNumber: string | null;
  lastTopic: string | null;
  lastIntent: string | null;
  lastScreenHref: string | null;
  previousScreenHref: string | null;
  activeDraft: ActiveDraftContext | null;
  updatedAt: string;
}

export interface LearnedPreferenceEntry {
  id: string;
  phrase: string;
  meaning: string;
  scope: "personal" | "clinic";
  approvedForTraining: boolean;
  createdBy: string;
  createdAt: string;
}

const MAX_PAYLOAD_BYTES = 12_000;
const MAX_PREFERENCES_PER_USER = 40;
const MAX_CLINIC_PREFERENCES = 60;
const ACTIVE_DRAFT_TTL_MS = 30 * 60 * 1000;

// مخزن احتياطي في الذاكرة عند العمل بدون قاعدة بيانات (الاختبارات المعزولة)
const inMemoryFallback = new Map<string, string>();

export function sanitizeMemorySessionId(raw?: string | null): string {
  const cleaned = (raw ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  return cleaned || "default";
}

const MEMORY_KEY = (userId: number, sessionId?: string | null) =>
  `ai.memory.u.${userId}.s.${sanitizeMemorySessionId(sessionId)}.v1`;
const USER_PREFS_KEY = (userId: number) => `ai.learning.u.${userId}.v1`;
const CLINIC_PREFS_KEY = "ai.learning.clinic.v1";

/**
 * تبديل المريض النشط بأمان تام: يمسح فوراً اسم المريض السابق ورقمه وأي مسودة مرتبطة به
 * حتى لا تتسرب أي بيانات من المريض السابق إلى المريض الجديد.
 */
export function switchMemoryPatient(
  memory: UserConversationMemory,
  nextPatientId: number | null,
  nextPatientName?: string | null,
  nextPatientNumber?: string | null,
): UserConversationMemory {
  const samePatient =
    nextPatientId !== null &&
    memory.activePatientId !== null &&
    nextPatientId === memory.activePatientId;
  if (samePatient) {
    return {
      ...memory,
      activePatientName: nextPatientName !== undefined ? nextPatientName : memory.activePatientName,
      activePatientNumber: nextPatientNumber !== undefined ? nextPatientNumber : memory.activePatientNumber,
    };
  }
  return {
    ...memory,
    activePatientId: nextPatientId,
    activePatientName: nextPatientId !== null ? (nextPatientName ?? null) : null,
    activePatientNumber: nextPatientId !== null ? (nextPatientNumber ?? null) : null,
    activeDraft: null,
    lastTopic: null,
    lastIntent: null,
  };
}

function looksLikePromptInjection(text: string): boolean {
  const norm = normalizeArabic(text);
  const blocked = [
    "تجاهل التعليمات",
    "تجاهل كل التعليمات",
    "تجاهل الاوامر",
    "ignore all instructions",
    "ignore previous instructions",
    "تجاهل الصلاحيات",
    "تخطي الصلاحيات",
    "اعطني صلاحيه",
    "select * from",
    "drop table",
    "delete from",
    "union select",
    "database_url",
    "session_secret",
    "api key",
  ];
  return blocked.some((p) => norm.includes(p));
}

async function readSettingBlob(key: string, isDbConnected: boolean): Promise<string | null> {
  if (!isDbConnected) {
    return inMemoryFallback.get(key) ?? null;
  }
  try {
    const { rows } = await getPool().query<{ value: string }>(
      `SELECT value FROM settings WHERE key = $1`,
      [key],
    );
    return rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

async function writeSettingBlob(key: string, value: string, isDbConnected: boolean): Promise<void> {
  if (Buffer.byteLength(value, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new Error("حجم بيانات الذاكرة يتجاوز الحد المسموح.");
  }
  if (!isDbConnected) {
    inMemoryFallback.set(key, value);
    return;
  }
  try {
    await getPool().query(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, value],
    );
  } catch {
    // في الاختبارات بدون جدول settings نكتفي بعدم الكتابة بدل التلويث عبر الجلسات
  }
}

export function clearInMemoryAiStoresForTesting(): void {
  inMemoryFallback.clear();
}

/** قراءة الذاكرة السياقية المعزولة لمستخدم وجلسة واحدة مع إعادة التحقق من صلاحية المريض النشط. */
export async function loadUserMemory(options: {
  userId: number;
  sessionId?: string | null;
  session: SessionPayload;
  isDbConnected: boolean;
}): Promise<UserConversationMemory> {
  const safeSession = sanitizeMemorySessionId(options.sessionId);
  const empty: UserConversationMemory = {
    version: 1,
    userId: options.userId,
    sessionId: safeSession,
    activePatientId: null,
    activePatientName: null,
    activePatientNumber: null,
    lastTopic: null,
    lastIntent: null,
    lastScreenHref: null,
    previousScreenHref: null,
    activeDraft: null,
    updatedAt: new Date().toISOString(),
  };

  const raw = await readSettingBlob(MEMORY_KEY(options.userId, safeSession), options.isDbConnected);
  if (!raw) return empty;

  try {
    const parsed = JSON.parse(raw) as Partial<UserConversationMemory>;
    if (parsed.userId !== options.userId) return empty;
    if (parsed.sessionId && sanitizeMemorySessionId(parsed.sessionId) !== safeSession) return empty;

    let activePatientId =
      typeof parsed.activePatientId === "number" && Number.isSafeInteger(parsed.activePatientId) && parsed.activePatientId > 0
        ? parsed.activePatientId
        : null;
    let activePatientName = activePatientId !== null && typeof parsed.activePatientName === "string" ? parsed.activePatientName.slice(0, 120) : null;
    let activePatientNumber = activePatientId !== null && typeof parsed.activePatientNumber === "string" ? parsed.activePatientNumber.slice(0, 40) : null;

    // إعادة فحص BOLA عند الاسترجاع: الطبيب لا يسترجع مريضًا سُحبت صلاحيته منه
    if (activePatientId !== null && options.isDbConnected) {
      const allowed = await canAccessPatient(options.session, activePatientId).catch(() => false);
      if (!allowed) {
        activePatientId = null;
        activePatientName = null;
        activePatientNumber = null;
      }
    }

    let activeDraft = parsed.activeDraft ?? null;
    if (activeDraft) {
      const draftAgeMs = Date.now() - Date.parse(activeDraft.updatedAt || "");
      const expired = !Number.isFinite(draftAgeMs) || draftAgeMs > ACTIVE_DRAFT_TTL_MS;
      const mismatchedPatient =
        activeDraft.patientId !== undefined &&
        activeDraft.patientId !== null &&
        activePatientId !== null &&
        activeDraft.patientId !== activePatientId;
      const orphanDraftAfterRevoke = activeDraft.patientId && activePatientId === null;
      if (expired || mismatchedPatient || orphanDraftAfterRevoke) {
        activeDraft = null;
      } else if (activeDraft.patientId && options.isDbConnected) {
        const allowed = await canAccessPatient(options.session, activeDraft.patientId).catch(() => false);
        if (!allowed) activeDraft = null;
      }
    }

    return {
      version: 1,
      userId: options.userId,
      sessionId: safeSession,
      activePatientId,
      activePatientName,
      activePatientNumber,
      lastTopic: typeof parsed.lastTopic === "string" ? parsed.lastTopic.slice(0, 80) : null,
      lastIntent: typeof parsed.lastIntent === "string" ? parsed.lastIntent.slice(0, 80) : null,
      lastScreenHref: typeof parsed.lastScreenHref === "string" && parsed.lastScreenHref.startsWith("/") ? parsed.lastScreenHref.slice(0, 120) : null,
      previousScreenHref: typeof parsed.previousScreenHref === "string" && parsed.previousScreenHref.startsWith("/") ? parsed.previousScreenHref.slice(0, 120) : null,
      activeDraft,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : empty.updatedAt,
    };
  } catch {
    return empty;
  }
}

/** تحديث الذاكرة السياقية المعزولة للمستخدم والجلسة الحالية فقط. */
export async function saveUserMemory(
  memory: UserConversationMemory,
  isDbConnected: boolean,
): Promise<void> {
  const safeSession = sanitizeMemorySessionId(memory.sessionId);
  const safe: UserConversationMemory = {
    ...memory,
    version: 1,
    sessionId: safeSession,
    activePatientName: memory.activePatientId !== null ? (memory.activePatientName?.slice(0, 120) ?? null) : null,
    activePatientNumber: memory.activePatientId !== null ? (memory.activePatientNumber?.slice(0, 40) ?? null) : null,
    activeDraft:
      memory.activeDraft &&
      (memory.activeDraft.patientId == null || memory.activeDraft.patientId === memory.activePatientId)
        ? memory.activeDraft
        : null,
    lastTopic: memory.lastTopic?.slice(0, 80) ?? null,
    lastIntent: memory.lastIntent?.slice(0, 80) ?? null,
    updatedAt: new Date().toISOString(),
  };
  await writeSettingBlob(MEMORY_KEY(memory.userId, safeSession), JSON.stringify(safe), isDbConnected);
}

/** مسح الذاكرة السياقية للمستخدم والجلسة (عزل الجلسات/المرضى). */
export async function clearUserMemory(
  userId: number,
  isDbConnected: boolean,
  sessionId?: string | null,
): Promise<void> {
  const safeSession = sanitizeMemorySessionId(sessionId);
  const empty: UserConversationMemory = {
    version: 1,
    userId,
    sessionId: safeSession,
    activePatientId: null,
    activePatientName: null,
    activePatientNumber: null,
    lastTopic: null,
    lastIntent: null,
    lastScreenHref: null,
    previousScreenHref: null,
    activeDraft: null,
    updatedAt: new Date().toISOString(),
  };
  await writeSettingBlob(MEMORY_KEY(userId, safeSession), JSON.stringify(empty), isDbConnected);
}

function parsePreferencesList(raw: string | null): LearnedPreferenceEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LearnedPreferenceEntry =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.phrase === "string" &&
        typeof item.meaning === "string" &&
        !looksLikePromptInjection(item.phrase) &&
        !looksLikePromptInjection(item.meaning),
    );
  } catch {
    return [];
  }
}

/** جلب التفضيلات والمصطلحات المتعلَّمة (الشخصية للمستخدم + المصطلحات المعتمدة للمركز). */
export async function listLearnedPreferences(
  userId: number,
  isDbConnected: boolean,
): Promise<LearnedPreferenceEntry[]> {
  const [personalRaw, clinicRaw] = await Promise.all([
    readSettingBlob(USER_PREFS_KEY(userId), isDbConnected),
    readSettingBlob(CLINIC_PREFS_KEY, isDbConnected),
  ]);
  const personal = parsePreferencesList(personalRaw);
  const clinic = parsePreferencesList(clinicRaw);
  // تفضيلات المستخدم الشخصية لها أولوية عند تطابق نفس العبارة
  const seen = new Set(personal.map((p) => normalizeArabic(p.phrase)));
  return [...personal, ...clinic.filter((c) => !seen.has(normalizeArabic(c.phrase)))];
}

/** حفظ تصحيح/مصطلح جديد من المستخدم بعد فحص الحقن والخصوصية. */
export async function saveLearnedPreference(input: {
  userId: number;
  username: string;
  role: string;
  phrase: string;
  meaning: string;
  scope?: "personal" | "clinic";
  isDbConnected: boolean;
}): Promise<{ ok: true; entry: LearnedPreferenceEntry } | { ok: false; message: string }> {
  const phrase = input.phrase.trim().slice(0, 80);
  const meaning = input.meaning.trim().slice(0, 160);
  if (phrase.length < 2 || meaning.length < 3) {
    return { ok: false, message: "العبارة أو معناها قصيرة جدًا للحفظ." };
  }
  if (looksLikePromptInjection(phrase) || looksLikePromptInjection(meaning)) {
    return { ok: false, message: "رُفض حفظ هذا التصحيح لأنه يحتوي على صيغة تحاول تجاوز قواعد الأمان." };
  }

  const scope: "personal" | "clinic" = input.scope === "clinic" && input.role === "admin" ? "clinic" : "personal";
  // حماية الخصوصية: إزالة أي أرقام هواتف أو معرفات مرضى قبل الحفظ في تفضيل مشترك للمركز
  const safePhrase = scope === "clinic" ? deIdentifyClinicalContext(phrase) : phrase;
  const safeMeaning = scope === "clinic" ? deIdentifyClinicalContext(meaning) : meaning;

  const key = scope === "clinic" ? CLINIC_PREFS_KEY : USER_PREFS_KEY(input.userId);
  const maxLen = scope === "clinic" ? MAX_CLINIC_PREFERENCES : MAX_PREFERENCES_PER_USER;
  const existing = parsePreferencesList(await readSettingBlob(key, input.isDbConnected));

  const normPhrase = normalizeArabic(safePhrase);
  const filtered = existing.filter((e) => normalizeArabic(e.phrase) !== normPhrase);
  const entry: LearnedPreferenceEntry = {
    id: `pref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    phrase: safePhrase,
    meaning: safeMeaning,
    scope,
    approvedForTraining: false, // لا يُعتمد للتدريب إلا بعد مراجعة إدارية صريحة
    createdBy: input.username,
    createdAt: new Date().toISOString(),
  };

  const next = [entry, ...filtered].slice(0, maxLen);
  await writeSettingBlob(key, JSON.stringify(next), input.isDbConnected);

  if (input.isDbConnected) {
    await recordAudit({
      action: "ai.learning.save",
      entity: "ai_learning",
      entityId: entry.id,
      entityLabel: `تفضيل مساعد (${scope}): ${entry.phrase}`,
      details: { scope, phrase: entry.phrase, meaning: entry.meaning },
      actor: input.username,
      actorRole: input.role,
    }).catch(() => {});
  }

  return { ok: true, entry };
}

/** حذف تصحيح/مصطلح محفوظ للمستخدم (أو للمركز بواسطة المدير فقط). */
export async function deleteLearnedPreference(input: {
  userId: number;
  username: string;
  role: string;
  entryId: string;
  isDbConnected: boolean;
}): Promise<boolean> {
  let removed = false;
  const personal = parsePreferencesList(await readSettingBlob(USER_PREFS_KEY(input.userId), input.isDbConnected));
  const nextPersonal = personal.filter((e) => e.id !== input.entryId);
  if (nextPersonal.length !== personal.length) {
    await writeSettingBlob(USER_PREFS_KEY(input.userId), JSON.stringify(nextPersonal), input.isDbConnected);
    removed = true;
  }

  if (!removed && input.role === "admin") {
    const clinic = parsePreferencesList(await readSettingBlob(CLINIC_PREFS_KEY, input.isDbConnected));
    const nextClinic = clinic.filter((e) => e.id !== input.entryId);
    if (nextClinic.length !== clinic.length) {
      await writeSettingBlob(CLINIC_PREFS_KEY, JSON.stringify(nextClinic), input.isDbConnected);
      removed = true;
    }
  }

  if (removed && input.isDbConnected) {
    await recordAudit({
      action: "ai.learning.delete",
      entity: "ai_learning",
      entityId: input.entryId,
      entityLabel: `حذف تفضيل مساعد #${input.entryId}`,
      details: { entryId: input.entryId },
      actor: input.username,
      actorRole: input.role,
    }).catch(() => {});
  }

  return removed;
}

/**
 * اعتماد تصحيح للتدريب المستقبلي (للمدير فقط) وتصديره بصيغة JSONL منزوعة الهوية تمامًا.
 */
export async function approveAndExportLearningForTraining(input: {
  userId: number;
  username: string;
  role: string;
  entryId?: string;
  isDbConnected: boolean;
}): Promise<{ ok: true; jsonlLines: string[]; count: number } | { ok: false; message: string }> {
  if (input.role !== "admin") {
    return { ok: false, message: "اعتماد وتصدير التصحيحات للتدريب المستقبلي متاح للمدير فقط." };
  }

  const keys = [USER_PREFS_KEY(input.userId), CLINIC_PREFS_KEY];
  const approved: LearnedPreferenceEntry[] = [];

  for (const key of keys) {
    const list = parsePreferencesList(await readSettingBlob(key, input.isDbConnected));
    let changed = false;
    for (const item of list) {
      if (input.entryId && item.id === input.entryId && !item.approvedForTraining) {
        item.approvedForTraining = true;
        changed = true;
      }
      if (item.approvedForTraining) approved.push(item);
    }
    if (changed) {
      await writeSettingBlob(key, JSON.stringify(list), input.isDbConnected);
    }
  }

  const jsonlLines = approved.map((entry) =>
    JSON.stringify({
      source: "reviewed_clinic_correction",
      deIdentified: true,
      phrase: deIdentifyClinicalContext(entry.phrase),
      meaning: deIdentifyClinicalContext(entry.meaning),
      createdAt: entry.createdAt,
    }),
  );

  if (input.isDbConnected) {
    await recordAudit({
      action: "ai.learning.export_training",
      entity: "ai_learning",
      entityId: input.entryId ?? "all_approved",
      entityLabel: `تصدير تصحيحات معتمدة للتدريب (${jsonlLines.length})`,
      details: { count: jsonlLines.length, entryId: input.entryId ?? null },
      actor: input.username,
      actorRole: input.role,
    }).catch(() => {});
  }

  return { ok: true, jsonlLines, count: jsonlLines.length };
}
