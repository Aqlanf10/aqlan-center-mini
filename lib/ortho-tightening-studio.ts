import type { ElasticClass, SlotSize } from "@/lib/ortho";
import type { PhotoView } from "@/lib/ortho-photos";

export interface TighteningTemplate {
  id: string;
  nameAr: string;
  proceduresAr: string;
  upperWire?: string;
  lowerWire?: string;
  elastics?: ElasticClass;
  elasticNote?: string;
  nextWeeks: number;
}

export const TIGHTENING_SESSION_TEMPLATES: readonly TighteningTemplate[] = [
  {
    id: "initial_align",
    nameAr: "ترصيف أولي (0.014 NiTi)",
    proceduresAr: "تثبيت أسلاك الترصيف الأولية وربط الأربطة ومراجعة تعليمات النظافة والغذاء.",
    upperWire: "0.014 NiTi",
    lowerWire: "0.014 NiTi",
    elastics: "none",
    nextWeeks: 4,
  },
  {
    id: "step_up_niti",
    nameAr: "ترقية سلك الترصيف (0.016 NiTi)",
    proceduresAr: "إزالة السلك السابق، تنظيف حول الحاصرات، وترقية أسلاك الترصيف.",
    upperWire: "0.016 NiTi",
    lowerWire: "0.016 NiTi",
    nextWeeks: 4,
  },
  {
    id: "rect_niti",
    nameAr: "سلك عمل مستطيل (0.016×0.022 NiTi)",
    proceduresAr: "الانتقال إلى الأسلاك المستطيلة للتحكم بالعزم والتسوية.",
    upperWire: "0.016x0.022 NiTi",
    lowerWire: "0.016x0.022 NiTi",
    nextWeeks: 4,
  },
  {
    id: "space_closure",
    nameAr: "إغلاق فراغات (Power Chain + 17×25 SS)",
    proceduresAr: "تفعيل سلسلة مطاطية (Power Chain) لإغلاق الفراغات والتحقق من الإرساء.",
    upperWire: "0.017x0.025 SS",
    lowerWire: "0.017x0.025 SS",
    nextWeeks: 4,
  },
  {
    id: "finishing_elastics",
    nameAr: "إنهاء وتطابق إطباق (19×25 SS + مطاطات)",
    proceduresAr: "تعديلات إنهاء وتفصيل الإطباق مع شرح ارتداء المطاطات التكميلية.",
    upperWire: "0.019x0.025 SS",
    lowerWire: "0.019x0.025 SS",
    elastics: "vertical",
    elasticNote: "3/16 متوسطة — ليلًا",
    nextWeeks: 3,
  },
  {
    id: "routine_no_wire_change",
    nameAr: "شدّ وتنشيط بدون تغيير أسلاك",
    proceduresAr: "تبديل الأربطة المطاطية وفحص ثبات الحاصرات ومتابعة حركة الأسنان.",
    nextWeeks: 4,
  },
  {
    id: "emergency_rebond",
    nameAr: "طوارئ: إعادة لصق حاصرة / قص طرف سلك",
    proceduresAr: "إعادة لصق حاصرة منفصلة وقص الطرف الزائد من السلك وإعادة الربط.",
    nextWeeks: 2,
  },
] as const;

export const TIGHTENING_AUX_CHIPS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "Power Chain", label: "سلسلة مطاطية (Power Chain)" },
  { id: "Open Coil", label: "نابض مفتوح (Open Coil)" },
  { id: "Closed Coil", label: "نابض مغلق (Closed Coil)" },
  { id: "Bite Turbos", label: "رافعات عضة أمامية (Turbos)" },
  { id: "Bite Blocks", label: "كتل عضة خلفية" },
  { id: "TAD", label: "تفعيل زراعة تقويمية (TAD)" },
  { id: "Laceback", label: "ربط خلفي (Laceback)" },
  { id: "IPR", label: "برد مينا (IPR)" },
  { id: "Rebond", label: "إعادة لصق حاصرة" },
  { id: "Ligature", label: "تبديل الأربطة المطاطية" },
] as const;

export const TIGHTENING_COOPERATION_CHIPS: ReadonlyArray<{ id: string; label: string; tone: string }> = [
  { id: "coop_good", label: "تعاون ممتاز بالمطاطات والنظافة", tone: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  { id: "coop_mid", label: "تعاون متوسط — تم التوجيه", tone: "border-sky-200 bg-sky-50 text-sky-800" },
  { id: "hygiene_warn", label: "تنبيه: تحتاج تحسين نظافة الفم", tone: "border-amber-200 bg-amber-50 text-amber-900" },
  { id: "breakage", label: "ملاحظة: كسر حاصرة / بروز سلك", tone: "border-rose-200 bg-rose-50 text-rose-800" },
] as const;

export const TIGHTENING_GUIDED_PHOTO_SLOTS: ReadonlyArray<{ view: PhotoView; label: string }> = [
  { view: "intraoral_frontal", label: "أمامي فموي" },
  { view: "intraoral_right", label: "يمين إطباقي" },
  { view: "intraoral_left", label: "يسار إطباقي" },
  { view: "upper_occlusal", label: "إطباقي علوي" },
  { view: "lower_occlusal", label: "إطباقي سفلي" },
  { view: "smile", label: "الابتسامة" },
] as const;

const WIRE_PROGRESSION_022 = [
  "0.012 NiTi",
  "0.014 NiTi",
  "0.016 NiTi",
  "0.018 NiTi",
  "0.016x0.022 NiTi",
  "0.017x0.025 NiTi",
  "0.019x0.025 NiTi",
  "0.016x0.022 SS",
  "0.017x0.025 SS",
  "0.019x0.025 SS",
];

const WIRE_PROGRESSION_018 = [
  "0.012 NiTi",
  "0.014 NiTi",
  "0.016 NiTi",
  "0.016x0.016 NiTi",
  "0.016x0.022 NiTi",
  "0.016x0.022 SS",
  "0.017x0.025 SS",
];

function normWire(code: string): string {
  return code.toLowerCase().replace(/×/g, "x").replace(/\s+/g, " ").trim();
}

/**
 * Advisory next-wire suggestion based on slot & clinic wire catalog.
 * Strictly advisory: never auto-advances without explicit clinician click.
 */
export function suggestNextArchwire(
  slot: SlotSize,
  currentWire: string | null | undefined,
  catalogCodes: readonly string[],
): string | null {
  const sequence = slot === "018" ? WIRE_PROGRESSION_018 : WIRE_PROGRESSION_022;
  const resolveInCatalog = (target: string): string => {
    const tNorm = normWire(target);
    const exact = catalogCodes.find((c) => normWire(c) === tNorm);
    return exact ?? target;
  };
  if (!currentWire || !currentWire.trim()) {
    return resolveInCatalog(sequence[1]);
  }
  const curNorm = normWire(currentWire);
  const idx = sequence.findIndex((w) => normWire(w) === curNorm);
  if (idx >= 0 && idx + 1 < sequence.length) {
    return resolveInCatalog(sequence[idx + 1]);
  }
  const catIdx = catalogCodes.findIndex((c) => normWire(c) === curNorm);
  if (catIdx >= 0 && catIdx + 1 < catalogCodes.length) {
    return catalogCodes[catIdx + 1];
  }
  return null;
}

export function daysSinceDateIso(fromIso: string | null | undefined, todayIso: string): number | null {
  if (!fromIso || !todayIso) return null;
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 86_400_000);
}
