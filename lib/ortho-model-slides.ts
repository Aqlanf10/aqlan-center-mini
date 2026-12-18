import type { SavedMiniCastDraft } from "./mini-ortho-cast-draft";
import type { ScannerDraft } from "./mini-ortho-scanner";

type Mixed = Extract<SavedMiniCastDraft["input"], { stage: "mixed" }>["measurements"];
type Table = { heading: string; headers: string[]; rows: string[][]; widths: number[] };
const cell = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? String(v) : "—";

// Read saved inputs independently of computed results. Perimeter is a whole
// arch measurement; never present half of it as an observed quadrant.
export function mixedTables(m: Mixed, rtl: boolean): Table[] {
  const tr = (ar: string, en: string) => rtl ? ar : en;
  const quadrants = ["UR","UL","LR","LL"] as const;
  const sides = [tr("علوي أيمن","Upper right"),tr("علوي أيسر","Upper left"),tr("سفلي أيمن","Lower right"),tr("سفلي أيسر","Lower left")];
  const rows: string[][] = [];
  function field(label: string, value: unknown, unit = "mm") {
    if (cell(value) !== "—") rows.push([label, cell(value), unit]);
  }
  const mode = m.spaceMode === "quadrant" ? tr("قياس الأرباع","Quadrant") : tr("محيط القوس","Arch perimeter");
  rows.push([tr("طريقة المساحة","Space method"),mode,"—"]);
  if (m.spaceMode === "arch_perimeter") {
    field(tr("محيط القوس العلوي","Upper perimeter"),m.archPerimeterU);
    field(tr("محيط القوس السفلي","Lower perimeter"),m.archPerimeterL);
  }
  field(tr("مجموع القواطع اللبنية العلوية","Primary upper incisor sum"),m.primaryUpperIncisorsSum);
  field(tr("مجموع القواطع اللبنية السفلية","Primary lower incisor sum"),m.primaryLowerIncisorsSum);
  field(tr("معامل التكبير المسجل","Recorded magnification factor"),m.xrayMagFactor,"×");
  const inputs: string[][] = [];
  for (const [i, pair] of [[12,11],[21,22],[42,41],[31,32]].entries()) {
    const teeth=pair.map(t=>[t,cell(m[`w${t}` as keyof Mixed])] as const).filter(([,v])=>v!=="—");
    if(teeth.length) inputs.push([sides[i],...teeth.map(([t,v])=>t+" · "+v),...Array(2-teeth.length).fill("—")]);
  }
  const perQuarter = quadrants.map((q,i) => [sides[i], ...(m.spaceMode==="quadrant"?[cell(m[`space${q}`])]:[]),
    cell(m[`primaryCde${q}`]),cell(m[`castRefTooth${q}`]),cell(m[`xrayRefTooth${q}`]),
    cell(m[`xrayCanine${q}`]),cell(m[`xrayPm${q}`])]).filter(row=>row.slice(1).some(v=>v!=="—"));
  const headers=[tr("الربع","Quadrant"),...(m.spaceMode==="quadrant"?[tr("المتاح","Space")]:[]),
    "CDE",tr("مرجع القالب","Cast reference"),tr("مرجع الأشعة","X-ray reference"),
    tr("الناب بالأشعة","X-ray canine"),tr("الضاحكان بالأشعة","X-ray premolars")];
  return [
    {heading:tr("الأسنان المختلطة · المدخلات","Mixed dentition · Inputs"),headers:[tr("البند","Item"),tr("المسجل","Recorded"),tr("الوحدة","Unit")],rows,widths:[6,4,2]},
    {heading:tr("عروض القواطع الدائمة","Permanent incisor widths"),headers:[tr("الربع","Quadrant"),"FDI · mm","FDI · mm"],rows:inputs,widths:[4,4,4]},
    {heading:tr("قياسات الأرباع المسجلة","Recorded quadrants")+" · mm",headers,rows:perQuarter,widths:headers.map(()=>12/headers.length)},
  ].filter(t=>t.rows.length);
}

// A manual value can carry the calibration of the preceding mesh session.
// It was not computed with that scale. Never attribute the ruler to it.
export function scannerTable(draft: ScannerDraft, rtl: boolean): Table {
  const tr = (ar: string, en: string) => rtl ? ar : en;
  const length = (v?: number) => v && Number.isFinite(v) && v>0 ? String(Number(v.toPrecision(12))) : "—";
  const rows: string[][] = [];
  for (const v of draft.scannerValues) {
    if (!v || !Number.isFinite(v.valueMm) || v.valueMm <= 0) continue;
    const mesh = v.source === "mesh";
    if (!mesh && v.source !== "manual") continue;
    const cal = mesh ? v.calibration : undefined;
    if (mesh && [cal?.rawLength,cal?.knownMm,cal?.mmPerUnit,v.rawLength].some(n=>length(n)==="—")) continue;
    rows.push([v.label, v.fdi || "—", mesh ? tr("من النموذج المعاير","Calibrated mesh") : tr("إدخال يدوي","Manual entry"),
      length(cal?.rawLength),length(cal?.knownMm),length(cal?.mmPerUnit),mesh ? length(v.rawLength) : "—",cell(v.valueMm)]);
  }
  return {heading:tr("النموذج ثلاثي الأبعاد","3D model"),
    headers:[tr("القياس","Measure"),"FDI",tr("الطريقة","Method"),tr("مرجع بوحدة النموذج","Reference units"),
      tr("مرجع بالملليمتر","Reference mm"),"mm/unit",tr("المسار بوحدة النموذج","Path units"),tr("الطول","Length")+" mm"],
    rows,widths:[2.2,.8,1.85,1.45,1.45,1.5,1.5,1.25]};
}
