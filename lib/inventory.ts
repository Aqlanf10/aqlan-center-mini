/**
 * المخزون والمستهلكات السنية — المنطق الخالص.
 *
 * دستور هذه الوحدة بندان من المرحلة التاسعة، لا يُمسّان:
 *
 * ١) **الرصيد اشتقاقٌ رياضي من الحركات.** ما يُخزَّن حركةٌ ما — إدخالٌ أو صرفٌ أو
 *    تسوية — والرصيد مجموعها الموقَّع في أي لحظة. لا حقلَ رصيدٍ في القاعدة يُعدَّل،
 *    وتعديلُه كحقل رقمي محظور دستوريًا (ZONE_D): المواد تضيع في العيادات لا بسرقة
 *    كبيرة، بل بحقلٍ يُحرَّر يدويًا بلا حركةٍ يشهد عليها.
 *
 * ٢) **كل تسوية مبرَّرها موثَّق.** التسوية هي الحركة الوحيدة التي تُغيّر الرصيد بلا
 *    ورقة شراء ولا وصفة صرف، فلولاه صارت بابًا خلفيًا أنظف من السرقة: تصفير
 *    النقص كله بضغطة، والجرد يبدو سليمًا وهو مُزوَّر.
 *
 * صلاحيات الدفعات: الإدخال يحمل تاريخ صلاحية (دفعة)، والصرف يستهلك الدفعات
 * بالأقرب انتهاءً (FEFO) — القاعدة العملية في مستهلكات الأسنان قبل أن تنتهي
 * مادة على الرف ويُكتشف ذلك يوم الحاجة إليها.
 */

import { CLINIC_ZONE_FALLBACK } from "./clinicZone";
import { quantityAtoms, quantityText } from "./inventory-domain/quantities";

export type MovementKind = "in" | "out" | "adjust";

export const MOVEMENT_KINDS: MovementKind[] = ["in", "out", "adjust"];

export const MOVEMENT_LABEL: Record<MovementKind, string> = {
  in: "إدخال (شراء/استلام)",
  out: "صرف استهلاك",
  adjust: "تسوية جرد",
};

export function isMovementKind(value: unknown): value is MovementKind {
  return typeof value === "string" && (MOVEMENT_KINDS as string[]).includes(value);
}

export interface MovementLike {
  kind: MovementKind;
  /** موجبٌ للحركات؛ التسوية تحمل إشارتها (جمع أو نقص) في القيمة نفسها. */
  qty: number;
}

/** أثر حركة واحدة على الرصيد — الإدخال يزيد والصرف ينقص والتسوية كما وُقّعت. */
export function signedQty(kind: MovementKind, qty: number): number {
  if (kind === "out") return -Math.abs(qty);
  if (kind === "adjust") return qty;
  return Math.abs(qty);
}

/**
 * الرصيد المشتق: مجموع الحركات الموقَّع.
 *
 * هذا هو «الاشتقاق الرياضي» نصًّا في معيار القبول — والقاعدة تحسبه بجملة SUM
 * واحدة داخل المعاملة عند كل حركة، فلا يظهر رصيدٌ في شاشةٍ وخلافه في أخرى.
 */
export function deriveBalance(movements: MovementLike[]): number {
  return movements.reduce((sum, m) => sum + signedQty(m.kind, m.qty), 0);
}

export interface MovementCheck {
  ok: boolean;
  message?: string;
}

/**
 * فحص حركة قبل كتابتها — تُعاد الفحوص نفسها داخل معاملة القاعدة بعد قفل صفّ
 * البند، لأن موظفين اثنين يصرفان آخر علبتين في اللحظة نفسها كان سيُنقص أحدهما
 * رصيدًا لا يكفيه لو فُحص الرصيد خارج القفل.
 */
export function validateMovement(
  kind: MovementKind,
  qty: number,
  reason: string | null,
  balance: number,
): MovementCheck {
  if (!Number.isFinite(qty)) return { ok: false, message: "الكمية رقمٌ غير منطقي." };
  // Match NUMERIC(12,3) exactly, without rounding a quantity after its value or
  // stock availability has already been checked. Decimal text avoids rejecting
  // valid values such as 1.001 because of binary multiplication noise.
  try {
    quantityAtoms(String(Math.abs(qty)), 3, true);
  } catch {
    return { ok: false, message: "الكمية تتجاوز المدى المدعوم أو ثلاث منازل عشرية." };
  }
  if (kind === "adjust") {
    if (qty === 0) {
      return { ok: false, message: "التسوية الصفرية لا معنى لها — إن صحّ الجرد فلا حركة." };
    }
    if (!reason || !reason.trim()) {
      return { ok: false, message: "سبب التسوية إلزامي — لا تسوية بلا مبرر موثَّق." };
    }
    /* (INV-AUDIT) تسوية النقص لا تتجاوز ما على الرف: الجرد يعدّ ما هو موجود، ولا يجد
       رصيدًا سالبًا — نقصٌ أكبر من الرصيد خطأ إدخال لا جرد. */
    if (qty < 0 && balance + qty < 0) {
      return { ok: false, message: `النقص (${-qty}) أكبر من الرصيد الحالي (${balance}) — التسوية تنزل بالرصيد إلى الصفر على الأكثر.` };
    }
    return { ok: true };
  }
  if (qty <= 0) return { ok: false, message: "الكمية يجب أن تكون أكبر من صفر." };
  if (kind === "out" && qty > balance) {
    return { ok: false, message: `الرصيد الحالي (${balance}) لا يكفي صرف ${qty}.` };
  }
  return { ok: true };
}

export type StockStatus = "out" | "low" | "ok";

/**
 * موضع البند من حد الطلب: «منتهي» شامل الصفر والسالب (سالبٌ يعني نقصًا مسجَّلًا
 * بالحركات — يُصحَّح بتسوية موثَّقة لا بحذف حركة)، و«وصل حد الطلب» عند بلوغه أو النزول عنه.
 */
export function stockStatus(balance: number, minLevel: number): StockStatus {
  if (balance <= 0) return "out";
  if (minLevel > 0 && balance <= minLevel) return "low";
  return "ok";
}

export const STOCK_STATUS_LABEL: Record<StockStatus, string> = {
  out: "منتهي",
  low: "وصل حد الطلب",
  ok: "متوفر",
};

/** الدفعة «قريبة الانتهاء» ضمن هذا العدد من الأيام — شهرٌ مهلة طلب البديل. */
/** الافتراضيّ — يُقرأ من الإعداد `inventory.expiry_soon_days`. */
export const EXPIRY_SOON_DAYS = 30;

export type ExpiryState = "expired" | "soon" | "ok";

export function expiryState(
  expiryDate: string,
  today: string,
  expirySoonDays: number = EXPIRY_SOON_DAYS,
): ExpiryState {
  /* عددٌ فاسد يعود إلى الافتراضي: صنفٌ يُعلَن «يقارب الانتهاء» بلا سببٍ يُفقد
     التنبيهَ معناه، وصنفٌ لا يُعلَن ينتهي في الرفّ. */
  const soonDays = Number.isFinite(expirySoonDays) && expirySoonDays > 0
    ? expirySoonDays
    : EXPIRY_SOON_DAYS;
  const e = new Date(`${expiryDate}T00:00:00Z`).getTime();
  const t = new Date(`${today}T00:00:00Z`).getTime();
  if (!Number.isFinite(e) || !Number.isFinite(t)) return "ok";
  const days = Math.round((e - t) / 86400000);
  if (days < 0) return "expired";
  if (days <= soonDays) return "soon";
  return "ok";
}

export interface BatchLike extends MovementLike {
  id: number;
  createdAt: string;
  expiryDate: string | null;
  /** Server-authored, immutable forward issue witness; old rows have null/no field. */
  legacyIssueAllocation?: unknown;
}

export interface BatchRemaining {
  id: number;
  expiryDate: string | null;
  inQty: number;
  remaining: number;
}

export interface BatchResult {
  batches: BatchRemaining[];
  /** صافي التسويات غير المغطّاة بدفعات: يُضاف إلى بقايا الدفعات فيساوي الرصيد بالضبط. */
  adjustTotal: number;
}

export interface LegacyIssueAllocation {
  version: 1;
  issuedOn: string;
  clinicZone: string;
  requiresExpiry: boolean;
  sources: Array<{ movementId: number; quantity: string }>;
}

export interface LegacyInventoryAvailability {
  /** The signed accounting balance is still returned independently as item.balance. */
  usable: number | null;
  expired: number | null;
  undated: number | null;
  /** Items that have dated inputs cannot silently issue an unverified, undated portion. */
  unavailableUndated: number | null;
  state: "legacy" | "tracked" | "unverified";
  asOf: string;
}

type LegacySource = {
  id: number;
  expiryDate: string | null;
  createdAt: string;
  original: bigint;
  remaining: bigint;
  isBatch: boolean;
};

function isoDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validClinicZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 100 || !value) return false;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: value }).format(new Date(0)); return true; }
  catch { return false; }
}

function dateAtZone(timestamp: string, clinicZone: string): string {
  const instant = new Date(timestamp);
  witnessInvariant(Number.isFinite(instant.getTime()));
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: clinicZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const part = (type: "year" | "month" | "day") => parts.find(p => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function witnessInvariant(condition: unknown): asserts condition {
  if (!condition) throw new Error("legacy_inventory_allocation_invalid");
}

/** Strict parsing of newly written server evidence. Refuse missing/malformed evidence
 * rather than falling back to the old aggregate consumption algorithm. */
export function parseLegacyIssueAllocation(value: unknown): LegacyIssueAllocation {
  witnessInvariant(value && typeof value === "object" && !Array.isArray(value));
  const doc = value as Record<string, unknown>;
  witnessInvariant(doc.version === 1 && isoDay(doc.issuedOn) && validClinicZone(doc.clinicZone) && typeof doc.requiresExpiry === "boolean" && Array.isArray(doc.sources) && doc.sources.length > 0);
  const seen = new Set<number>();
  const sources = doc.sources.map((entry: unknown) => {
    witnessInvariant(entry && typeof entry === "object" && !Array.isArray(entry));
    const line = entry as Record<string, unknown>;
    witnessInvariant(typeof line.movementId === "number" && Number.isSafeInteger(line.movementId) && line.movementId > 0 && !seen.has(line.movementId));
    seen.add(line.movementId);
    witnessInvariant(typeof line.quantity === "string");
    // Ensure quantity is a positive exact NUMERIC(12,3) amount.
    witnessInvariant(quantityAtoms(line.quantity) > 0n);
    return { movementId: line.movementId, quantity: line.quantity };
  });
  return { version: 1, issuedOn: doc.issuedOn, clinicZone: doc.clinicZone, requiresExpiry: doc.requiresExpiry, sources };
}

const compareSources = (a: LegacySource, b: LegacySource): number =>
  (a.expiryDate ?? "9999-12-31").localeCompare(b.expiryDate ?? "9999-12-31")
  || a.createdAt.localeCompare(b.createdAt) || a.id - b.id;

function atomsNumber(atoms: bigint): number {
  witnessInvariant(atoms >= -BigInt(Number.MAX_SAFE_INTEGER) && atoms <= BigInt(Number.MAX_SAFE_INTEGER));
  return Number(atoms) / 1000;
}

function takeFrom(sources: LegacySource[], wanted: bigint): bigint {
  let need = wanted;
  for (const source of sources) {
    if (need === 0n) break;
    const take = source.remaining < need ? source.remaining : need;
    source.remaining -= take;
    need -= take;
  }
  return need;
}

function sourceEligible(source: LegacySource, today: string, sawDatedInput: boolean) {
  return source.expiryDate === null
    ? !sawDatedInput
    : isoDay(source.expiryDate) && source.expiryDate >= today;
}

/**
 * Replay NULL historical rows using the old FEFO semantics, including negative
 * adjustments and any residual quantity reported through positive stocktake
 * adjustments. Never reinterpret an old issue as a verified lot consumption.
 *
 * Once a forward issue marker exists on an item, serialize subsequent rows by
 * movement ID (the item lock makes the inserted ID the causal order). The old
 * history before that first marker retains its prior createdAt/ID order: a
 * transaction that waited for the item lock may have an earlier NOW() timestamp
 * than the inlet it consumed. Its explicit source IDs, not today's date, decide
 * the subsequent remainder. Marked rows can only consume their recorded sources.
 */
function replayLegacyInventory(movements: BatchLike[]) {
  let firstWitnessId = Infinity;
  for (const movement of movements) {
    if (movement.legacyIssueAllocation != null) firstWitnessId = Math.min(firstWitnessId, movement.id);
  }
  const ordered = [...movements].sort((a, b) => {
    if (a.id >= firstWitnessId || b.id >= firstWitnessId) return a.id - b.id;
    return a.createdAt.localeCompare(b.createdAt) || a.id - b.id;
  });
  const batchSources: LegacySource[] = [];
  const adjustments: LegacySource[] = [];
  const byId = new Map<number, LegacySource>();
  const seen = new Set<number>();
  let uncoveredDebt = 0n;
  let total = 0n;
  let sawDatedInput = false;

  for (const movement of ordered) {
    witnessInvariant(Number.isSafeInteger(movement.id) && movement.id > 0 && !seen.has(movement.id));
    seen.add(movement.id);
    const magnitude = quantityAtoms(String(Math.abs(movement.qty)));
    const incoming = movement.kind === "in" || (movement.kind === "adjust" && movement.qty > 0);

    if (incoming) {
      witnessInvariant(movement.legacyIssueAllocation == null);
      const isBatch = movement.kind === "in";
      // Positive stocktake adjustments have no verified expiry or inbound lot.
      const expiryDate = isBatch ? movement.expiryDate : null;
      if (expiryDate !== null) sawDatedInput = true;
      const source: LegacySource = { id: movement.id, expiryDate, createdAt: movement.createdAt, original: magnitude, remaining: magnitude, isBatch };
      byId.set(movement.id, source);
      total += magnitude;
      if (isBatch) {
        batchSources.push(source);
        batchSources.sort(compareSources);
      } else {
        // Old aggregate semantics: otherwise-uncovered historical outflows may
        // offset a later positive adjustment, not a later inbound batch.
        const cover = uncoveredDebt < magnitude ? uncoveredDebt : magnitude;
        uncoveredDebt -= cover;
        source.remaining -= cover;
        adjustments.push(source);
      }
      continue;
    }

    witnessInvariant(movement.kind === "out" || (movement.kind === "adjust" && movement.qty < 0));
    total -= magnitude;
    if (movement.legacyIssueAllocation != null) {
      witnessInvariant(movement.kind === "out" && uncoveredDebt === 0n);
      const witness = parseLegacyIssueAllocation(movement.legacyIssueAllocation);
      witnessInvariant(dateAtZone(movement.createdAt, witness.clinicZone) === witness.issuedOn && (!sawDatedInput || witness.requiresExpiry));
      let allocated = 0n;
      for (const line of witness.sources) {
        const source = byId.get(line.movementId);
        const quantity = quantityAtoms(line.quantity);
        witnessInvariant(source && source.id < movement.id && sourceEligible(source, witness.issuedOn, witness.requiresExpiry) && source.remaining >= quantity);
        source.remaining -= quantity;
        allocated += quantity;
      }
      witnessInvariant(allocated === magnitude);
      continue;
    }

    // Historical unmarked source and reason are NOT retroactive proof of use.
    const residual = takeFrom(batchSources, magnitude);
    uncoveredDebt += takeFrom(adjustments, residual);
  }

  const adjustmentRemaining = adjustments.reduce((sum, source) => sum + source.remaining, 0n) - uncoveredDebt;
  const batchRemainingAtoms = batchSources.reduce((sum, source) => sum + source.remaining, 0n);
  witnessInvariant(batchRemainingAtoms + adjustmentRemaining === total);
  return { batchSources, adjustments, uncoveredDebt, total, adjustmentRemaining, sawDatedInput };
}

export function batchRemaining(movements: BatchLike[]): BatchResult {
  const state = replayLegacyInventory(movements);
  return {
    batches: state.batchSources.map(source => ({
      id: source.id, expiryDate: source.expiryDate,
      inQty: atomsNumber(source.original), remaining: atomsNumber(source.remaining),
    })),
    adjustTotal: atomsNumber(state.adjustmentRemaining),
  };
}

export function unavailableLegacyInventory(today: string, state: "tracked" | "unverified"): LegacyInventoryAvailability {
  return { usable: null, expired: null, undated: null, unavailableUndated: null, state, asOf: today };
}

function projectLegacyReplay(state: ReturnType<typeof replayLegacyInventory>, today: string, explicitRequiresExpiry: boolean): BatchResult & { availability: LegacyInventoryAvailability; total: number } {
  witnessInvariant(isoDay(today));
  const batches = state.batchSources.map(source => ({
    id: source.id, expiryDate: source.expiryDate,
    inQty: atomsNumber(source.original), remaining: atomsNumber(source.remaining),
  }));
  const sources = [...state.batchSources, ...state.adjustments];
  if (state.uncoveredDebt !== 0n || sources.some(source => source.remaining > 0n && source.expiryDate !== null && !isoDay(source.expiryDate))) {
    return { batches, adjustTotal: atomsNumber(state.adjustmentRemaining), total: atomsNumber(state.total), availability: unavailableLegacyInventory(today, "unverified") };
  }
  const requiresExpiry = state.sawDatedInput || explicitRequiresExpiry;
  const usable = sources.filter(source => sourceEligible(source, today, requiresExpiry)).reduce((sum, source) => sum + source.remaining, 0n);
  const expired = sources.filter(source => source.expiryDate !== null && source.expiryDate < today).reduce((sum, source) => sum + source.remaining, 0n);
  const undated = sources.filter(source => source.expiryDate === null).reduce((sum, source) => sum + source.remaining, 0n);
  witnessInvariant(usable + expired + (requiresExpiry ? undated : 0n) === state.total);
  return {
    batches, adjustTotal: atomsNumber(state.adjustmentRemaining), total: atomsNumber(state.total),
    availability: {
      usable: atomsNumber(usable), expired: atomsNumber(expired), undated: atomsNumber(undated),
      unavailableUndated: atomsNumber(requiresExpiry ? undated : 0n), state: "legacy", asOf: today,
    },
  };
}

export function projectLegacyStock(movements: BatchLike[], today: string, explicitRequiresExpiry = false): BatchResult & { availability: LegacyInventoryAvailability; total: number } {
  return projectLegacyReplay(replayLegacyInventory(movements), today, explicitRequiresExpiry);
}

/** Called only after acquiring the item row lock. A refusal is a business
 * result and never emits partial movement evidence. The historical ledger
 * remains untouched. Undated-only legacy items retain their present policy but
 * are explicitly labelled; evidence records an allocation, not clinical proof. */
export function planLegacyIssue(movements: BatchLike[], today: string, quantity: string, expectedAccountingTotal?: number, clinicZone = CLINIC_ZONE_FALLBACK, explicitRequiresExpiry = false):
  { ok: true; allocation: LegacyIssueAllocation } | { ok: false; available: number | null } {
  const state = replayLegacyInventory(movements);
  witnessInvariant(validClinicZone(clinicZone));
  const projection = projectLegacyReplay(state, today, explicitRequiresExpiry);
  const magnitude = quantityAtoms(quantity);
  if (projection.availability.usable === null || (expectedAccountingTotal !== undefined && projection.total !== expectedAccountingTotal)) return { ok: false, available: null };
  const requiresExpiry = state.sawDatedInput || explicitRequiresExpiry;
  const eligible = [...state.batchSources.filter(source => sourceEligible(source, today, requiresExpiry)),
    ...state.adjustments.filter(source => sourceEligible(source, today, requiresExpiry))];
  let need = magnitude;
  const sources: LegacyIssueAllocation["sources"] = [];
  for (const source of eligible) {
    if (need === 0n) break;
    const take = source.remaining < need ? source.remaining : need;
    if (take > 0n) sources.push({ movementId: source.id, quantity: quantityText(take) });
    need -= take;
  }
  return need === 0n
    ? { ok: true, allocation: { version: 1, issuedOn: today, clinicZone, requiresExpiry, sources } }
    : { ok: false, available: projection.availability.usable };
}

/** تصنيفات البنود — قائمة مفتوحة نصًّا لكن هذه هي المدخلات المتعارفة. */
export const ITEM_CATEGORY_LABEL: Record<string, string> = {
  anesthesia: "مخدر",
  filling: "حشوات",
  impression: "مواد طبع",
  ortho: "مستلزمات تقويم",
  surgical: "جراحة",
  hygiene: "تعقيم ونظافة",
  lab_supply: "توريد معمل",
  office: "قرطاسية ومكتب",
  other: "أخرى",
};

export function itemCategoryLabel(category: string): string {
  return ITEM_CATEGORY_LABEL[category] ?? category;
}

/* ────────────────────────── قوالب المواد السنية ومؤشرات صحة المخزون ────────────────────────── */

export interface DentalSupplyPreset {
  name: string;
  category: string;
  unit: string;
  minLevel: number;
  description: string;
}

export const DENTAL_SUPPLY_PRESETS: DentalSupplyPreset[] = [
  { name: "كاربولات بنج ليدوكايين 2% مع أدرينالين", category: "anesthesia", unit: "علبة (50 كاربولة)", minLevel: 2, description: "تخدير موضعي جراحي مع مضيق أوعية" },
  { name: "بنج أرتيكائين 4% (سيبتوكائين)", category: "anesthesia", unit: "علبة (50 كاربولة)", minLevel: 2, description: "تخدير موضعي نافذ للعمليات المعقدة" },
  { name: "إبر بنج قصيرة 30G (للفك العلوي)", category: "anesthesia", unit: "علبة (100 إبرة)", minLevel: 2, description: "إبر تخدير معقمة للاستخدام لمرة واحدة" },
  { name: "إبر بنج طويلة 27G (لبلوك الفك السفلي)", category: "anesthesia", unit: "علبة (100 إبرة)", minLevel: 2, description: "إبر حصر العصب السنخي السفلي" },
  { name: "كمبوزيت راتنجي تجميلي لون A2", category: "filling", unit: "حقنة (4g)", minLevel: 3, description: "حشوة ضوئية تجميلية للأسنان الأمامية والخلفية" },
  { name: "كمبوزيت راتنجي تجميلي لون A3", category: "filling", unit: "حقنة (4g)", minLevel: 3, description: "حشوة ضوئية للمناطق الطبيعية والداكنة" },
  { name: "حمض تخريش فوسفوري 37% (Etchant Gel)", category: "filling", unit: "حقنة", minLevel: 2, description: "جل تخريش الميناء والعاج" },
  { name: "مادة لاصقة للأسنان (Bonding Agent)", category: "filling", unit: "عبوة (5ml)", minLevel: 2, description: "مادة ربط وحشو ضوئي" },
  { name: "مبارد إندو دوارة لعلاج الجذور (Rotary Files)", category: "filling", unit: "طقم", minLevel: 3, description: "مبارد نيكل تيتانيوم لتوسيع القنوات" },
  { name: "أقماع كوتا بيركا ومعجون حشو قنوات", category: "filling", unit: "علبة", minLevel: 2, description: "سد وحشو قنوات العصب الدائم" },
  { name: "بودرة طبعات الألجينات (Alginate)", category: "impression", unit: "كيس (500g)", minLevel: 4, description: "مادة طبعات مطاطية أولية للتشخيص والمقاسات" },
  { name: "سيليكون إضافة للطبعات الدقيقة (Putty/Light)", category: "impression", unit: "طقم", minLevel: 2, description: "طبعات دقيقة لتركيبات الزيركون والجسور" },
  { name: "أسلاك تقويم نيكل تيتانيوم مقاسات متعددة", category: "ortho", unit: "علبة (10 أسلاك)", minLevel: 5, description: "أسلاك تقويم مرنة للمراحل الأولى" },
  { name: "مطاط تقويم ملون (Ligature Ties)", category: "ortho", unit: "كيس (1000 حلقة)", minLevel: 3, description: "تثبيت أسلاك التقويم على الحاصرات" },
  { name: "خيوط جراحية حريرية أو نايلون 3-0 مع إبرة", category: "surgical", unit: "علبة (12 خيط)", minLevel: 2, description: "خياطة جراحية بعد خلع الأسنان والعمليات" },
  { name: "إسفنج جيلاتيني مرقئ للنزيف (Gelatamp)", category: "surgical", unit: "علبة", minLevel: 2, description: "إيقاف النزيف وتحفيز التجلط في التجويف السني" },
  { name: "قفازات فحص طبية نيتريل خالية من البودرة", category: "hygiene", unit: "كرتون (100 قفاز)", minLevel: 5, description: "حماية وتعقيم سريري خالي من مسببات الحساسية" },
  { name: "كمامات طبية ثلاثية الطبقات معقمة", category: "hygiene", unit: "علبة (50 كمامة)", minLevel: 4, description: "وقاية شخصية للطبيب والمساعد والمريض" },
  { name: "رولات قطن طبي وشاش معقم للأسنان", category: "hygiene", unit: "كيس كبير", minLevel: 3, description: "عزل اللعاب وامتصاص الإفرازات السريرية" },
];

export interface InventoryHealthSummary {
  totalItems: number;
  totalBalance: number;
  outOfStockCount: number;
  lowStockCount: number;
  expiredCount: number;
  soonExpiringCount: number;
  healthScore: number; // 0 - 100%
}

export function calculateInventoryHealth(
  items: { balance: number; minLevel: number }[],
  expiredBatchesCount: number,
  soonBatchesCount: number,
): InventoryHealthSummary {
  const totalItems = items.length;
  if (totalItems === 0) {
    return {
      totalItems: 0,
      totalBalance: 0,
      outOfStockCount: 0,
      lowStockCount: 0,
      expiredCount: 0,
      soonExpiringCount: 0,
      healthScore: 100,
    };
  }

  let totalBalance = 0;
  let outOfStockCount = 0;
  let lowStockCount = 0;

  for (const item of items) {
    totalBalance += Math.max(0, item.balance);
    const status = stockStatus(item.balance, item.minLevel);
    if (status === "out") outOfStockCount++;
    else if (status === "low") lowStockCount++;
  }

  const penalty = (outOfStockCount * 15) + (lowStockCount * 5) + (expiredBatchesCount * 20) + (soonBatchesCount * 5);
  const healthScore = Math.max(0, Math.min(100, 100 - penalty));

  return {
    totalItems,
    totalBalance,
    outOfStockCount,
    lowStockCount,
    expiredCount: expiredBatchesCount,
    soonExpiringCount: soonBatchesCount,
    healthScore,
  };
}
