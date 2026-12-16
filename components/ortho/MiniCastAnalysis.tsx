"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import { calculateMiniCastDraft } from "@/lib/mini-ortho-cast-input";
import {
  EDUCATIONAL_EXAMPLE_MIXED_INPUTS,
  EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
  EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE,
  EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS,
} from "@/lib/orthocore/orthoMath";

type Stage = "permanent" | "mixed" | "primary" | null;
const upperArchTeeth = ["16", "15", "14", "13", "12", "11", "21", "22", "23", "24", "25", "26"] as const;
const lowerArchTeeth = ["46", "45", "44", "43", "42", "41", "31", "32", "33", "34", "35", "36"] as const;
const dimensions = [
  ["overjet", "البروز الأفقي (Overjet)"], ["overbite", "التراكب العمودي (Overbite)"],
  ["intercanineU", "المسافة بين النابين العلويين"], ["intercanineL", "المسافة بين النابين السفليين"],
  ["intermolarU", "المسافة بين الأرحاء العلوية"], ["intermolarL", "المسافة بين الأرحاء السفلية"],
] as const;
const permanentDimensions = [
  ["interpremolarU", "عرض القوس عند الضواحك العلوية"], ["premolarDiameterPmdU", "قطر الضواحك العلوية (PMD)"],
  ["premolarBasalWidthU", "العرض القاعدي عند الضواحك العلوية (PMBAW)"],
  ["anteriorArchLenU", "طول القوس الأمامي العلوي"], ["curveOfSpee", "عمق منحنى سبي"],
] as const;
const quads = [["UR", "علوي أيمن"], ["UL", "علوي أيسر"], ["LR", "سفلي أيمن"], ["LL", "سفلي أيسر"]] as const;
const quadrants = [
  ["space", "المسافة المتاحة"], ["primaryCde", "مجموع عرض الأسنان اللبنية CDE"],
  ["castRefTooth", "عرض السن المرجعي على القالب"], ["xrayRefTooth", "عرض السن المرجعي على الأشعة"],
  ["xrayCanine", "عرض الناب على الأشعة"], ["xrayPm", "مجموع عرض الضاحكين على الأشعة"],
] as const;
const toothCodes = [1, 2, 3, 4].flatMap(q => [1, 2, 3, 4, 5, 6].map(t => String(q * 10 + t)));
const incisors = ["12", "11", "21", "22", "42", "41", "31", "32"];
const flCodes = ["42", "41", "31", "32"] as const;
const mixedDetail = ["archPerimeterU", "archPerimeterL", "primaryUpperIncisorsSum", "primaryLowerIncisorsSum", "xrayMagFactor",
  ...incisors.map(t => `w${t}`), ...quadrants.flatMap(([key]) => quads.map(([q]) => `${key}${q}`))];
const decimal = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 21 });
const permanentOptions = { sex: "", confidence: "75", spaceMode: "quadrant", canineSource: "predicted" };

function formFromDraft(input: SavedMiniCastDraft["input"]) {
  const values: Record<string, string> = {};
  const copy = (key: string, value: unknown) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const text = String(value);
    values[key] = /e/i.test(text) ? decimal.format(value) : text;
  };
  const measurements = input.measurements as Record<string, unknown>;
  for (const [key] of dimensions) copy(key, measurements[key]);
  if (input.stage === "permanent") {
    const detail = input.measurements as { flWidths?: Partial<Record<(typeof flCodes)[number], number | null>>; littleContacts?: readonly (number | null)[] };
    for (const [key] of permanentDimensions) copy(key, measurements[key]);
    for (const key of toothCodes) copy(`tooth${key}`, input.toothWidths[key]);
    for (const key of flCodes) copy(`fl${key}`, detail.flWidths?.[key]);
    for (let index = 0; index < 5; index++) copy(`little${index}`, detail.littleContacts?.[index]);
    copy("spaceU", input.spaceAvailableUpper);
    copy("spaceL", input.spaceAvailableLower);
    return { values, ...permanentOptions };
  }
  for (const key of mixedDetail) copy(key, measurements[key]);
  return {
    values,
    sex: typeof measurements.sex === "string" ? measurements.sex : "",
    confidence: String(measurements.moyersConfidence),
    spaceMode: String(measurements.spaceMode),
    canineSource: String(measurements.canineSource),
  };
}

const permanentResults = [
  ["pontPremolarIdeal", "عرض الضواحك المرجعي (Pont)", "مم"], ["pontMolarIdeal", "عرض الأرحاء المرجعي (Pont)", "مم"],
  ["pontPremolarDiff", "فرق عرض الضواحك (Pont)", "مم"], ["pontMolarDiff", "فرق عرض الأرحاء (Pont)", "مم"],
  ["linderPremolarDiff", "فرق الضواحك (Linder–Harth)", "مم"], ["linderMolarDiff", "فرق الأرحاء (Linder–Harth)", "مم"],
  ["korkhausDiff", "فرق طول القوس الأمامي (Korkhaus)", "مم"],
  ["ashleyHowePct", "مؤشر قاعدة القوس (Ashley–Howe)", "%"],
  ["ashleyExpansionDiff", "فرق العرض القاعدي والقطر (Ashley–Howe)", "مم"],
  ["littleSum", "مؤشر عدم الانتظام (Little)", "مم"], ["careyNetLower", "فرق المسافة السفلي (Carey)", "مم"],
  ["peck41", "نسبة Peck & Peck للسن 41", "%"], ["peck31", "نسبة Peck & Peck للسن 31", "%"],
  ["peck42", "نسبة Peck & Peck للسن 42", "%"], ["peck32", "نسبة Peck & Peck للسن 32", "%"],
] as const;
const mixedResults = [
  ["moyersUpperQuad", "Moyers · تقدير الربع العلوي"], ["moyersLowerQuad", "Moyers · تقدير الربع السفلي"],
  ["tjUpperQuad", "Tanaka–Johnston · تقدير الربع العلوي"], ["tjLowerQuad", "Tanaka–Johnston · تقدير الربع السفلي"],
  ["nanceRadTotalUpperDisc", "Nance · فرق المسافة العلوي"], ["nanceRadTotalLowerDisc", "Nance · فرق المسافة السفلي"],
  ["huckabaTotalUpperDisc", "Huckaba · فرق المسافة العلوي"], ["huckabaTotalLowerDisc", "Huckaba · فرق المسافة السفلي"],
  ["totalUpperLeeway", "Leeway · العلوي"], ["totalLowerLeeway", "Leeway · السفلي"],
  ["upperIncisorLiability", "فرق عرض القواطع العلوية"], ["lowerIncisorLiability", "فرق عرض القواطع السفلية"],
  ["hixonPredLR", "Hixon–Oldfather · سفلي أيمن"], ["hixonPredLL", "Hixon–Oldfather · سفلي أيسر"],
  ["staleyPredLR", "Staley–Kerber · سفلي أيمن"], ["staleyPredLL", "Staley–Kerber · سفلي أيسر"],
] as const;

function classifyCastMetric(key: string, value: number): { tone: string; badge?: string } {
  if (key === "boltonAnterior") {
    if (value >= 75.5 && value <= 78.9) return { tone: "border-emerald-200 bg-emerald-50/70", badge: "طبيعي (77.2% ± 1.65)" };
    return { tone: "border-amber-200 bg-amber-50/80", badge: value > 78.9 ? "زيادة سفلية أمامية" : "زيادة علوية أمامية" };
  }
  if (key === "boltonOverall") {
    if (value >= 89.4 && value <= 93.2) return { tone: "border-emerald-200 bg-emerald-50/70", badge: "طبيعي (91.3% ± 1.91)" };
    return { tone: "border-amber-200 bg-amber-50/80", badge: value > 93.2 ? "زيادة سفلية كلية" : "زيادة علوية كلية" };
  }
  if (key === "upperSpace" || key === "lowerSpace" || key === "careyNetLower" || key.endsWith("Disc")) {
    if (value < -4) return { tone: "border-rose-200 bg-rose-50/80", badge: "ازدحام شديد" };
    if (value < 0) return { tone: "border-amber-200 bg-amber-50/80", badge: "عجز مسافة / ازدحام" };
    if (value > 2) return { tone: "border-sky-200 bg-sky-50/80", badge: "فراغات / زيادة مسافة" };
    return { tone: "border-emerald-200 bg-emerald-50/70", badge: "مسافة متوازنة" };
  }
  if (key === "littleSum") {
    if (value <= 1) return { tone: "border-emerald-200 bg-emerald-50/70", badge: "انتظام مثالي" };
    if (value <= 3.5) return { tone: "border-sky-200 bg-sky-50/80", badge: "عدم انتظام طفيف" };
    if (value <= 6.5) return { tone: "border-amber-200 bg-amber-50/80", badge: "عدم انتظام متوسط" };
    return { tone: "border-rose-200 bg-rose-50/80", badge: "عدم انتظام شديد" };
  }
  if (key === "ashleyHowePct") {
    if (value >= 44) return { tone: "border-emerald-200 bg-emerald-50/70", badge: "ملائم دون خلع (≥44%)" };
    if (value <= 37) return { tone: "border-rose-200 bg-rose-50/80", badge: "حالة حدّية / تميل للخلع (≤37%)" };
    return { tone: "border-amber-200 bg-amber-50/80", badge: "حالة حدّية (37–44%)" };
  }
  return { tone: "border-slate-200 bg-slate-50/70" };
}

function DraftResults({ draft }: { draft: SavedMiniCastDraft }) {
  const result = draft.computed as Record<string, unknown>;
  const values: [string, string, unknown, string][] = draft.input.stage === "permanent"
    ? permanentResults.map(([key, label, unit]) => [key, label, result[key], unit])
    : mixedResults.map(([key, label]) => [key, label, result[key], "مم"]);
  if (draft.input.stage === "permanent" && result.bolton && typeof result.bolton === "object") {
    const bolton = result.bolton as Record<string, unknown>;
    const antArchLabel = bolton.anteriorExcessArch === "lower" ? "سفلي" : bolton.anteriorExcessArch === "upper" ? "علوي" : "";
    const ovArchLabel = bolton.overallExcessArch === "lower" ? "سفلي" : bolton.overallExcessArch === "upper" ? "علوي" : "";
    const boltonExtra: [string, string, unknown, string][] = [
      ["boltonAnterior", "بولتون الأمامي", bolton.anteriorRatio, "%"],
      ["boltonOverall", "بولتون الكلي", bolton.overallRatio, "%"],
    ];
    if (typeof bolton.anteriorExcess === "number" && Number.isFinite(bolton.anteriorExcess)) {
      boltonExtra.push([
        "boltonAnteriorExcess",
        antArchLabel ? `فائض بولتون الأمامي (${antArchLabel})` : "فائض بولتون الأمامي",
        bolton.anteriorExcess,
        "مم",
      ]);
    }
    if (typeof bolton.overallExcess === "number" && Number.isFinite(bolton.overallExcess)) {
      boltonExtra.push([
        "boltonOverallExcess",
        ovArchLabel ? `فائض بولتون الكلي (${ovArchLabel})` : "فائض بولتون الكلي",
        bolton.overallExcess,
        "مم",
      ]);
    }
    boltonExtra.push(
      ["upperSpace", "فرق المسافة في القوس العلوي", bolton.upperDiscrepancy, "مم"],
      ["lowerSpace", "فرق المسافة في القوس السفلي", bolton.lowerDiscrepancy, "مم"],
    );
    values.unshift(...boltonExtra);
  }
  const available = values.filter(([, , value]) => typeof value === "number" && Number.isFinite(value));
  return <>
    {draft.input.stage === "mixed" && result.incisorRangeValid === false && typeof result.incisorRangeWarningAr === "string" &&
      <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{result.incisorRangeWarningAr}</p>}
    {available.length === 0 ? <p className="mt-2 text-sm text-slate-600">المدخلات الحالية لا تكفي لحساب مؤشر.</p> :
      <dl className="mt-3 grid grid-cols-2 gap-2.5 text-sm sm:grid-cols-4">{available.map(([key, label, value, unit]) => {
        const num = Number(value);
        const visual = classifyCastMetric(key, num);
        return (
          <div key={key} className={`rounded-xl border p-2.5 ${visual.tone}`}>
            <dt className="text-xs font-medium text-slate-700">{label}</dt>
            <dd className="mt-1 text-base font-bold text-slate-950"><bdi>{String(value)}</bdi> <span className="text-xs font-semibold text-slate-600">{unit}</span></dd>
            {visual.badge && <p className="mt-1 text-[11px] font-semibold text-slate-700">{visual.badge}</p>}
          </div>
        );
      })}</dl>}
  </>;
}

function readNumber(text: string): number | null {
  if (!text) return null;
  const raw = text.trim().replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0)).replace("٫", ".");
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) || !Number.isFinite(Number(raw))) {
    throw new Error("أدخل قياسًا رقميًا، مثل 4.5 أو ٤٫٥.");
  }
  return Number(raw);
}

export function MiniCastAnalysis({ stage, drafts, canEdit, onSave, registerGuard, scannerToothWidths, onSelectStage }: {
  stage: Stage;
  drafts: readonly SavedMiniCastDraft[];
  canEdit: boolean;
  onSave: (value: unknown) => Promise<void>;
  registerGuard: (guard: () => boolean) => () => void;
  scannerToothWidths?: Readonly<Record<string, number>>;
  onSelectStage?: (nextStage: "permanent" | "mixed") => Promise<void> | void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [sex, setSex] = useState("");
  const [confidence, setConfidence] = useState("75");
  const [spaceMode, setSpaceMode] = useState("quadrant");
  const [canineSource, setCanineSource] = useState("predicted");
  const [dirty, setDirty] = useState(false);
  const [isExamplePreview, setIsExamplePreview] = useState(false);
  const [switchingStage, setSwitchingStage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resumed, setResumed] = useState(false);
  const startLock = useRef(false);
  useEffect(() => registerGuard(() => !startLock.current && (!dirty ||
    window.confirm("قياسات القالب لم تُحفظ. هل تريد مغادرة القياسات؟"))), [dirty, registerGuard]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);

  const get = (key: string) => readNumber(values[key]?.trim() ?? "");

  // Real-time live calculation preview using Mini's single calculation engine before saving
  const livePreview = useMemo(() => {
    if (!dirty || (stage !== "permanent" && stage !== "mixed")) return null;
    try {
      const safeNum = (k: string) => readNumber(values[k]?.trim() ?? "");
      const common = Object.fromEntries(dimensions.map(([key]) => [key, safeNum(key)]));
      const raw =
        stage === "permanent"
          ? {
              stage,
              toothWidths: Object.fromEntries(toothCodes.map((key) => [key, safeNum(`tooth${key}`)])),
              measurements: {
                ...common,
                ...Object.fromEntries(permanentDimensions.map(([key]) => [key, safeNum(key)])),
                flWidths: Object.fromEntries(flCodes.map((key) => [key, safeNum(`fl${key}`)])),
                littleContacts: Array.from({ length: 5 }, (_, i) => safeNum(`little${i}`)),
              },
              spaceAvailableUpper: safeNum("spaceU"),
              spaceAvailableLower: safeNum("spaceL"),
            }
          : {
              stage,
              measurements: {
                ...common,
                ...Object.fromEntries(mixedDetail.map((key) => [key, safeNum(key)])),
                sex: sex || "male",
                moyersConfidence: Number(confidence),
                spaceMode,
                canineSource,
              },
            };
      const checked = calculateMiniCastDraft(raw, stage);
      if (!checked.ok) return null;
      return { ...checked, id: "live-preview", createdAt: "", status: "draft" as const } as SavedMiniCastDraft;
    } catch {
      return null;
    }
  }, [dirty, stage, values, sex, confidence, spaceMode, canineSource]);
  const field = (key: string, label: string, unit = "مم") => (
    <label key={key} className="block min-w-0 text-xs font-medium text-slate-700">{label} ({unit})
      <input value={values[key] ?? ""} onChange={e => { setIsExamplePreview(false); setDirty(true); setValues(prev => ({ ...prev, [key]: e.target.value })); }}
        inputMode="decimal" dir="ltr" className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm font-mono text-slate-900" />
    </label>
  );
  const grid = (children: React.ReactNode) => <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">{children}</div>;

  async function handleSwitchStage(nextStage: "permanent" | "mixed") {
    if (!onSelectStage || switchingStage || nextStage === stage) return;
    const hasUnsavedValues = Object.values(values).some((v) => v.trim().length > 0);
    if (dirty && hasUnsavedValues && !isExamplePreview && !window.confirm("تبديل مرحلة الأسنان سيستبدل القيم غير المحفوظة هنا. هل تريد المتابعة؟")) return;
    setSwitchingStage(true);
    setError("");
    try {
      await onSelectStage(nextStage);
      setValues({});
      setDirty(false);
      setIsExamplePreview(false);
      setResumed(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر تحديث مرحلة الأسنان في الحالة.");
    } finally {
      setSwitchingStage(false);
    }
  }

  function loadEducationalExample() {
    if (stage !== "permanent" && stage !== "mixed") return;
    const next: Record<string, string> = {};
    if (stage === "permanent") {
      for (const [k, v] of Object.entries(EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS)) next[`tooth${k}`] = String(v);
      next.spaceU = String(EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE.upper);
      next.spaceL = String(EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE.lower);
      for (const [k] of [...dimensions, ...permanentDimensions]) {
        const val = EDUCATIONAL_EXAMPLE_PERMANENT_CAST[k as keyof typeof EDUCATIONAL_EXAMPLE_PERMANENT_CAST];
        if (typeof val === "number") next[k] = String(val);
      }
      for (const k of flCodes) {
        const val = EDUCATIONAL_EXAMPLE_PERMANENT_CAST.flWidths?.[k];
        if (typeof val === "number") next[`fl${k}`] = String(val);
      }
      (EDUCATIONAL_EXAMPLE_PERMANENT_CAST.littleContacts ?? []).forEach((v, idx) => {
        if (typeof v === "number") next[`little${idx}`] = String(v);
      });
    } else {
      for (const [k] of dimensions) {
        const val = EDUCATIONAL_EXAMPLE_MIXED_INPUTS[k as keyof typeof EDUCATIONAL_EXAMPLE_MIXED_INPUTS];
        if (typeof val === "number") next[k] = String(val);
      }
      for (const k of mixedDetail) {
        const val = EDUCATIONAL_EXAMPLE_MIXED_INPUTS[k as keyof typeof EDUCATIONAL_EXAMPLE_MIXED_INPUTS];
        if (typeof val === "number") next[k] = String(val);
      }
      setSex(EDUCATIONAL_EXAMPLE_MIXED_INPUTS.sex ?? "male");
      setConfidence(String(EDUCATIONAL_EXAMPLE_MIXED_INPUTS.moyersConfidence ?? 75));
      setSpaceMode(EDUCATIONAL_EXAMPLE_MIXED_INPUTS.spaceMode ?? "quadrant");
      setCanineSource(EDUCATIONAL_EXAMPLE_MIXED_INPUTS.canineSource ?? "predicted");
    }
    setValues(next);
    setDirty(true);
    setIsExamplePreview(true);
    setResumed(false);
    setError("");
  }

  function clearForm() {
    setValues({});
    setDirty(false);
    setIsExamplePreview(false);
    setResumed(false);
    setError("");
  }
  function resume(draftId: string) {
    const draft = drafts.find(entry => entry.id === draftId);
    if (!canEdit || startLock.current || !draft || draft.input.stage !== stage) return;
    if (dirty && !window.confirm("عند متابعة مسودة محفوظة ستُستبدل القياسات غير المحفوظة هنا. هل تريد المتابعة؟")) return;
    const previous = formFromDraft(draft.input);
    setValues(previous.values);
    setSex(previous.sex);
    setConfidence(previous.confidence);
    setSpaceMode(previous.spaceMode);
    setCanineSource(previous.canineSource);
    setDirty(false);
    setIsExamplePreview(false);
    setError("");
    setResumed(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (isExamplePreview) {
      setError("هذا مثال تعليمي للمعاينة فقط ولا يُحفظ في ملف المريض. عدّل القيم بقياسات المريض الفعلية أو امسح المثال.");
      return;
    }
    if (!dirty || !canEdit || startLock.current || (stage !== "permanent" && stage !== "mixed")) return;
    startLock.current = true;
    setBusy(true);
    setError("");
    try {
      const common = Object.fromEntries(dimensions.map(([key]) => [key, get(key)]));
      if (stage === "permanent") {
        const toothWidths = Object.fromEntries(toothCodes.map(key => [key, get(`tooth${key}`)]));
        const measurements = {
          ...common, ...Object.fromEntries(permanentDimensions.map(([key]) => [key, get(key)])),
          flWidths: Object.fromEntries(flCodes.map(key => [key, get(`fl${key}`)])),
          littleContacts: Array.from({ length: 5 }, (_, i) => get(`little${i}`)),
        };
        await onSave({ stage, toothWidths, measurements, spaceAvailableUpper: get("spaceU"), spaceAvailableLower: get("spaceL") });
      } else {
        const measurements = { ...common, ...Object.fromEntries(mixedDetail.map(key => [key, get(key)])),
          sex, moyersConfidence: Number(confidence), spaceMode, canineSource };
        await onSave({ stage, measurements });
      }
      setValues({});
      setDirty(false);
      setResumed(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر حفظ مسودة القالب.");
    } finally {
      startLock.current = false;
      setBusy(false);
    }
  }

  const scannerWidthEntries = useMemo(() => {
    if (!scannerToothWidths) return [] as Array<[string, number]>;
    return Object.entries(scannerToothWidths).filter(
      ([fdi, mmVal]) => toothCodes.includes(fdi) && typeof mmVal === "number" && Number.isFinite(mmVal) && mmVal > 0,
    );
  }, [scannerToothWidths]);

  const applyScannerToothWidths = () => {
    if (!canEdit || stage !== "permanent" || scannerWidthEntries.length === 0) return;
    setValues((prev) => {
      const next = { ...prev };
      for (const [fdi, mmVal] of scannerWidthEntries) {
        next[`tooth${fdi}`] = decimal.format(Number(mmVal.toFixed(2)));
      }
      return next;
    });
    setDirty(true);
    setError("");
  };

  return <section aria-labelledby="mini-cast-title" data-testid="mini-cast-workstation" className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
    {/* Classic Unified Model Analysis Control Ribbon */}
    <div className="bg-navy-900 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 id="mini-cast-title" className="text-sm font-bold text-white">
          مختبر تحليل قياسات النماذج والقوالب اليدوية (الأسنان الدائمة والمختلطة)
        </h3>
        <p className="text-[11px] text-navy-200 mt-0.5">
          Bolton (6/12) · المسافة · Pont · Linder–Harth · Korkhaus · Ashley–Howe · Little · Carey · Peck · Moyers · Tanaka–Johnston · Nance · Huckaba · Leeway
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {onSelectStage && canEdit && (
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-navy-700 bg-navy-950/80 p-1 text-xs">
            <button
              type="button"
              data-testid="cast-stage-btn-permanent"
              disabled={switchingStage || busy}
              onClick={() => void handleSwitchStage("permanent")}
              className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                stage === "permanent" ? "bg-brand-orange text-navy-950 font-bold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              01 · الأسنان الدائمة (8 تحاليل)
            </button>
            <button
              type="button"
              data-testid="cast-stage-btn-mixed"
              disabled={switchingStage || busy}
              onClick={() => void handleSwitchStage("mixed")}
              className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                stage === "mixed" ? "bg-brand-orange text-navy-950 font-bold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              02 · الأسنان المختلطة (7 تحاليل)
            </button>
          </div>
        )}
        {(stage === "permanent" || stage === "mixed") && canEdit && (
          <>
            <button
              type="button"
              data-testid="cast-load-example-btn"
              onClick={loadEducationalExample}
              className="rounded-lg border border-sky-400/50 bg-sky-900/50 px-2.5 py-1.5 text-[11px] font-semibold text-sky-100 hover:bg-sky-800"
            >
              مثال تعليمي للتجربة
            </button>
            {dirty && (
              <button
                type="button"
                onClick={clearForm}
                className="rounded-lg border border-navy-600 bg-navy-800 px-2.5 py-1.5 text-[11px] font-semibold text-navy-200 hover:bg-navy-700"
              >
                مسح القيم
              </button>
            )}
          </>
        )}
      </div>
    </div>

    <div className="p-4 space-y-4">
    <p className="text-xs text-slate-600">مسودات حسابية يراجعها الطبيب. لا تغيّر التشخيص أو خطة العلاج.</p>
    {isExamplePreview && (
      <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
        معاينة مثال تعليمي فقط (لا يمكن حفظه كما هو). عدّل أي حقل بقياسات المريض الحقيقية أو اضغط «مسح القيم».
      </p>
    )}
    {(stage === "permanent" || stage === "mixed") ? <form onSubmit={save} className="space-y-4">
      <p className="text-xs text-slate-700">المرحلة النشطة المسجلة بالحالة: <strong>{stage === "permanent" ? "الأسنان الدائمة (8 تحاليل قياس نماذج)" : "الأسنان المختلطة (7 تحاليل تنبؤ مسافة)"}</strong></p>
      {stage === "permanent" && scannerWidthEntries.length > 0 && canEdit && (
        <div data-testid="mini-cast-scanner-sync-banner" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-950">
          <span>
            تتوفر <strong>{scannerWidthEntries.length}</strong> قياسات معايرة لعرض الأسنان من الماسح ثلاثي الأبعاد (
            <span dir="ltr" className="font-mono">{scannerWidthEntries.map(([fdi, mmVal]) => `#${fdi}: ${mmVal}mm`).join(" · ")}</span>).
          </span>
          <button
            type="button"
            data-testid="mini-cast-import-scanner-btn"
            onClick={applyScannerToothWidths}
            className="rounded-md bg-teal-700 px-2.5 py-1 font-semibold text-white hover:bg-teal-800"
          >
            تعبئة عروض الأسنان من الماسح 3D
          </button>
        </div>
      )}
      {resumed && <p role="status" className="text-sm text-slate-700">عُبّئت القياسات من المسودة المحفوظة. أي حفظ بعد التعديل ينشئ مسودة جديدة ويترك الأصل كما هو.</p>}
      <fieldset disabled={!canEdit || busy} className="space-y-4">
        {/* Common Arch & Occlusal Dimensions */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
          <h4 className="text-xs font-bold text-navy-900">1) القياسات الإطباقية والعرضية الأساسية (Overjet / Overbite / Intercanine / Intermolar)</h4>
          {grid(dimensions.map(([key, label]) => field(key, label)))}
        </div>

        {stage === "permanent" ? <>
          {/* Permanent Section A: Tooth Widths & Bolton / Arch Space */}
          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-3">
            <h4 className="text-xs font-bold text-navy-900 border-b border-slate-100 pb-1.5">
              2) عروض الأسنان الفردية (FDI) وتحليل بولتون والمسافة (Bolton 6/12 & Arch Length Discrepancy)
            </h4>
            <div className="space-y-2">
              <p className="text-[11px] font-bold text-sky-900">القوس العلوي (Upper Arch: 16–11 | 21–26)</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-12" dir="ltr">
                {upperArchTeeth.map((t) => field(`tooth${t}`, `عرض السن ${t}`))}
              </div>
            </div>
            <div className="space-y-2">
              <p className="text-[11px] font-bold text-teal-900">القوس السفلي (Lower Arch: 46–41 | 31–36)</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-12" dir="ltr">
                {lowerArchTeeth.map((t) => field(`tooth${t}`, `عرض السن ${t}`))}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 pt-1">
              {field("spaceU", "المسافة العلوية المتاحة")}
              {field("spaceL", "المسافة السفلية المتاحة")}
            </div>
          </div>

          {/* Permanent Section B: Transverse, Sagittal, Curve of Spee, Little & Peck */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 space-y-3">
            <h4 className="text-xs font-bold text-navy-900 border-b border-slate-200 pb-1.5">
              3) مؤشرات عرض وطول القوس وعدم الانتظام (Pont · Linder–Harth · Korkhaus · Ashley–Howe · Carey · Little · Peck & Peck)
            </h4>
            {grid(permanentDimensions.map(([key, label]) => field(key, label)))}
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold text-slate-700">العرض الشفوي اللساني للقواطع السفلية (Peck & Peck Index)</p>
              {grid(["42", "41", "31", "32"].map(t => field(`fl${t}`, `العرض الشفوي اللساني للسن ${t}`)))}
            </div>
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold text-slate-700">انزياح نقاط التماس الأمامية السفلية (Little&apos;s Irregularity Index)</p>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                {["43–42", "42–41", "41–31", "31–32", "32–33"].map((pair, i) => field(`little${i}`, `انزياح نقطة التماس ${pair}`))}
              </div>
            </div>
          </div>
        </> : <>
          {/* Mixed Dentition Section A: Moyers & Protocol Controls */}
          <div className="rounded-xl border border-slate-200 bg-sky-50/40 p-3 space-y-3">
            <h4 className="text-xs font-bold text-navy-900 border-b border-sky-200 pb-1.5">
              2) إعدادات تحليل الأسنان المختلطة (Moyers · Tanaka–Johnston · Nance · Huckaba · Leeway · Hixon · Staley)
            </h4>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
              <label className="font-medium text-slate-700">الجنس لجدول Moyers
                <select required value={sex} onChange={e => { setIsExamplePreview(false); setDirty(true); setSex(e.target.value); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                  <option value="">اختر</option><option value="female">أنثى</option><option value="male">ذكر</option>
                </select>
              </label>
              <label className="font-medium text-slate-700">النسبة في Moyers
                <select value={confidence} onChange={e => { setIsExamplePreview(false); setDirty(true); setConfidence(e.target.value); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                  {[50, 75, 85, 95].map(n => <option key={n} value={n}>{n}%</option>)}
                </select>
              </label>
              <label className="font-medium text-slate-700">طريقة المسافة
                <select value={spaceMode} onChange={e => { setIsExamplePreview(false); setDirty(true); setSpaceMode(e.target.value); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                  <option value="quadrant">كل ربع</option><option value="arch_perimeter">محيط القوس</option>
                </select>
              </label>
              <label className="font-medium text-slate-700">مصدر قياس الناب
                <select value={canineSource} onChange={e => { setIsExamplePreview(false); setDirty(true); setCanineSource(e.target.value); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                  <option value="predicted">تقديري</option><option value="radiographic">قياس الأشعة</option>
                </select>
              </label>
            </div>
          </div>

          {/* Mixed Dentition Section B: Incisors & Arch Perimeter */}
          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
            <h4 className="text-xs font-bold text-navy-900 border-b border-slate-100 pb-1.5">
              3) عروض القواطع الدائمة (12–22 و42–32) والقواطع اللبنية ومحيط القوس
            </h4>
            {grid([...incisors.map(t => field(`w${t}`, `عرض السن ${t}`)), field("archPerimeterU", "محيط القوس العلوي"), field("archPerimeterL", "محيط القوس السفلي"),
              field("primaryUpperIncisorsSum", "مجموع عرض القواطع اللبنية العلوية"), field("primaryLowerIncisorsSum", "مجموع عرض القواطع اللبنية السفلية")])}
          </div>

          {/* Mixed Dentition Section C: Quadrants & Radiographic Nance/Huckaba */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 space-y-3">
            <h4 className="text-xs font-bold text-navy-900 border-b border-slate-200 pb-1.5">
              4) قياسات الأرباع الأربعة والأشعة (Nance · Huckaba · Leeway · Hixon–Oldfather · Staley–Kerber)
            </h4>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {quads.map(([q, name]) => (
                <div key={q} className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
                  <p className="text-xs font-bold text-teal-900">{name} ({q})</p>
                  <div className="grid grid-cols-2 gap-2">
                    {quadrants.map(([key, label]) => field(`${key}${q}`, `${label} · ${name}`))}
                  </div>
                </div>
              ))}
            </div>
            <div className="max-w-xs">
              {field("xrayMagFactor", "معامل التكبير", "بلا وحدة")}
            </div>
          </div>
        </>}
        {livePreview && (
          <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3 space-y-1" aria-label="معاينة حسابية فورية لقياسات القوالب">
            <p className="text-xs font-bold text-teal-900">معاينة حسابية فورية قبل الحفظ (تحسب تلقائيًا مع الإدخال):</p>
            <DraftResults draft={livePreview} />
          </div>
        )}
        {canEdit && <button type="submit" disabled={!dirty || isExamplePreview || (stage === "mixed" && !sex)} className="rounded-lg bg-navy-900 hover:bg-navy-800 px-4 py-2 text-xs font-bold text-white disabled:opacity-40">{busy ? "جارٍ التحقق من الحفظ…" : "حفظ مسودة القالب"}</button>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </form> : (
      <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-4 space-y-3">
        <p className="text-sm font-semibold text-amber-950">
          {stage === "primary"
            ? "الحالة مسجلة كأسنان لبنية؛ هذا المختبر يحسب مؤشرات الأسنان الدائمة أو المختلطة."
            : "لم تُحدّد مرحلة الأسنان بعد لهذه الحالة. اختر مرحلة الأسنان هنا مباشرة لفتح مختبر قياسات النماذج الكامل (دائم أو مختلط):"}
        </p>
        {onSelectStage && canEdit && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={switchingStage}
              onClick={() => void handleSwitchStage("permanent")}
              className="rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-navy-800 disabled:opacity-50"
            >
              تفعيل الأسنان الدائمة (8 تحاليل: بولتون، Pont، Korkhaus، Little، Carey...)
            </button>
            <button
              type="button"
              disabled={switchingStage}
              onClick={() => void handleSwitchStage("mixed")}
              className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50"
            >
              تفعيل الأسنان المختلطة (7 تحاليل: Moyers، Tanaka–Johnston، Nance، Huckaba، Leeway...)
            </button>
          </div>
        )}
      </div>
    )}
    <ul aria-label="مسودات القوالب المحفوظة" className="mt-4 space-y-3">
      {drafts.map((draft, i) => <li key={draft.id} className="rounded border border-slate-200 p-3">
        <details open={i === 0}>
          <summary className="cursor-pointer font-semibold">مسودة {draft.input.stage === "permanent" ? "الأسنان الدائمة" : "الأسنان المختلطة"} · <time dateTime={draft.createdAt}>{draft.createdAt.slice(0, 10)}</time></summary>
          <dl className="mt-2 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {dimensions.flatMap(([key, label]) => {
              const value = (draft.input.measurements as Record<string, unknown>)[key];
              return typeof value === "number" ? [<div key={key}><dt>{label}</dt><dd><bdi>{value}</bdi> مم</dd></div>] : [];
            })}
          </dl>
          <DraftResults draft={draft} />
          {canEdit && stage === draft.input.stage &&
            <button type="button" disabled={busy} onClick={() => resume(draft.id)}
              className="mt-3 rounded border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50">
              متابعة من هذه المسودة
            </button>}
        </details>
      </li>)}
    </ul>
    </div>
  </section>;
}
