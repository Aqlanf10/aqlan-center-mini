import type { EmbeddedSlideTable, PresentationMediaAsset, PresentationSlideContent as Slide } from "./ortho-case-presentation";

const emu = (inch: number) => Math.round(inch * 914400);
const views = {
  frontal: ["الوجه الأمامي", "Frontal"], profile: ["الجانب", "Profile"], smile: ["الابتسامة", "Smile"],
  intraoral_right: ["داخل الفم · يمين", "Right buccal"], intraoral_frontal: ["داخل الفم · أمامي", "Frontal occlusion"],
  intraoral_left: ["داخل الفم · يسار", "Left buccal"], intraoral_upper: ["القوس العلوي", "Upper arch"],
  intraoral_lower: ["القوس السفلي", "Lower arch"], ceph: ["سيفالو جانبي", "Lateral cephalogram"],
  panoramic: ["بانوراما", "Panoramic"],
};
const stages = { T0: ["قبل العلاج","Initial"], T1: ["أثناء العلاج","Progress"], T2: ["نهاية العلاج","Completion"],
  T3: ["التثبيت","Retention"] };

function view(asset: PresentationMediaAsset) {
  return asset.panoramic ? "panoramic" : asset.mode;
}
export function photoLabel(asset: PresentationMediaAsset, rtl: boolean, showView = true) {
  const mode = view(asset), stage = asset.stage as keyof typeof stages;
  return [showView && mode && views[mode]?.[rtl ? 0 : 1],
    Object.hasOwn(stages,stage) && stage + " · " + stages[stage][rtl ? 0 : 1], asset.takenOn].filter(Boolean).join("   /   ");
}

// Arrange only explicitly selected sources. Unknown views and edited derivatives
// retain individual slides but cannot substitute for a same-view comparison.
export function photoBoards(assets: PresentationMediaAsset[], rtl: boolean, footer: string) {
  const result: Slide[] = [];
  const order = Object.keys(views);
  const byStage = assets.filter(a => a.width && a.height && a.stage && Object.hasOwn(stages,a.stage))
    .sort((a,b) => (a.stage ?? "").localeCompare(b.stage ?? "") ||
      (a.takenOn ?? "").localeCompare(b.takenOn ?? ""));
  function board(id: string, title: string, group: PresentationMediaAsset[], compare: boolean) {
    const size = compare ? 4 : 6;
    for (let i=0; i<group.length; i+=size) {
      const slice = group.slice(i,i+size);
      const columns = Math.min(slice.length, compare ? 4 : 3);
      const w = 12.25 / columns, h = slice.length > columns ? 2.55 : 5.1;
      const images = slice.map((a,j) => {
        const col = rtl ? columns - 1 - j % columns : j % columns;
        const scale = Math.min((w-.16)/a.width!, (h-.53)/a.height!);
        const width = a.width!*scale, height = a.height!*scale;
        return {bytes:a.bytes,ext:a.ext, x:emu(.54+col*w+(w-width)/2),
          y:emu(1.47+Math.floor(j/columns)*h+(h-.53-height)/2), cx:emu(width),cy:emu(height),
          caption:photoLabel(a,rtl,!compare) || a.title, captionBox:{
            x:emu(.61+col*w), y:emu(1.47+Math.floor(j/columns)*h+h-.48), cx:emu(w-.14),
          }};
      });
      result.push({id:id+"-"+i,titleAr:title,subtitleAr:"",approvalBadgeAr:"",footerAr:footer,
        rtl,images,photoIds:slice.map(a=>a.docId),bulletsAr:[]});
    }
  }
  for (const stage of Object.keys(stages) as (keyof typeof stages)[]) {
    const group = byStage.filter(a => a.stage === stage && (a.initialPhoto || (a.mode && a.mode !== "ceph")))
      .sort((a,b) => order.indexOf(view(a) ?? "")-order.indexOf(view(b) ?? ""));
    if (group.length>1) board("montage-"+stage, stage==="T0" ? (rtl ? "مجمع الصور الأولية المختارة (T0)" : "Selected initial photos (T0)")
      : stages[stage][rtl ? 0 : 1]+" · "+stage,group,false);
  }
  for (const key of Object.keys(views) as (keyof typeof views)[]) {
    const group = byStage.filter(a=>view(a)===key && !a.derived);
    if (new Set(group.map(a=>a.stage)).size<2) continue;
    // A repeated view at a single stage is ambiguous. Show every original in
    // its own section instead of silently choosing a representative visit.
    if (new Set(group.map(a=>a.stage)).size !== group.length) continue;
    board("comparison-"+key,(rtl?"مقارنة المراحل":"Stage comparison")+" · "+views[key][rtl ? 0 : 1],group,true);
  }
  return result;
}

function split(value: string, limit: number): string[] {
  const chunks: string[] = [];
  let remaining = value;
  while (remaining.length > limit) {
    const end = remaining.lastIndexOf(" ",limit);
    let count = end > limit*.55 ? end : limit;
    if (/[\uD800-\uDBFF]/.test(remaining[count-1])) count--;
    chunks.push(remaining.slice(0,count));
    remaining = remaining.slice(count).trimStart();
  }
  return [...chunks, remaining];
}

function tablePages(table: EmbeddedSlideTable) {
  const font = table.fontSizePt ?? 12;
  const widths = table.colWidths.map(w => Math.max(6,Math.floor((w/914400-.19)*72/(font*.62))));
  const lineBudget = Math.floor(table.cy/914400*72/(font*1.55));
  const lines = (val:string,i:number) => val.split(/\r?\n/).reduce((n,s)=>n+Math.max(1,Math.ceil(s.length/widths[i])),0);
  const headerLines = Math.max(...table.headers.map(lines)) + .55;
  const max = Math.max(2,Math.floor(lineBudget-headerLines-1));
  const pages: EmbeddedSlideTable[] = [];
  let rows: string[][] = [], heights: number[] = [], used = headerLines;
  const flush = () => {
    if (!rows.length) return;
    const scale = table.cy/used;
    pages.push({...table,rows,heights:[headerLines,...heights].map(n=>Math.floor(scale*n))});
    rows=[];heights=[];used=headerLines;
  };
  for (const row of table.rows) {
    const cells = row.map((v,i) => split(String(v ?? "—").replace(/\s+/g," "),widths[i]*max));
    for (let n=0;n<Math.max(...cells.map(c=>c.length));n++) {
      const part = cells.map((c,i)=>c[n] ?? (i===0 && c.length===1 ? c[0] : ""));
      const cost = Math.max(...part.map(lines))+.55;
      if (used+cost>lineBudget) flush();
      rows.push(part);heights.push(cost);used+=cost;
    }
  }
  flush();
  return pages;
}

// Paginate before writing the OOXML relationships, title vector and page count.
export function layoutSlides(input: Slide[]): Slide[] {
  return input.flatMap(slide => {
    let pages: Slide[] = [slide];
    if (slide.tables?.length===1 && !slide.images?.length && !slide.cards?.length) {
      pages=tablePages(slide.tables[0]).map(t=>({...slide,tables:[t]}));
    } else if (!slide.tables?.length && !slide.images?.length && !slide.cards?.length && slide.bulletsAr.length) {
      const limit = slide.id==="cover" ? 38 : 78;
      // A detailed visit often has seven short entries including the recorder.
      // Keep those together. Wrapped notes still use the normal page budget.
      const shortVisit = slide.id.startsWith("sessions_timeline-") && slide.bulletsAr.every(item=>item.length<=limit);
      const budget = slide.id==="cover" ? 6 : shortVisit ? 10.5 : 10;
      pages=[];
      let lines=0;
      for(const item of slide.bulletsAr) {
        for (const part of split(item.replace(/\s+/g," "),limit*3)) {
          const needed=Math.ceil(part.length/limit)+.5;
          if (!pages.length || lines+needed>budget) {
            pages.push({...slide,bulletsAr:[],isCover:slide.id==="cover" && !pages.length});
            lines=0;
          }
          pages[pages.length-1].bulletsAr.push(part);
          lines+=needed;
        }
      }
    }
    return pages.map((page,i)=>({...page,subtitleAr:[page.subtitleAr,pages.length>1 && (i+1)+" / "+pages.length].filter(Boolean).join("   ·   ")}));
  });
}
