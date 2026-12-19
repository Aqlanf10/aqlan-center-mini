/**
 * مكتبة المراجع العلمية والطبية المحلية (Local Clinical & Scientific RAG)
 *
 * يتيح للمالك إضافة كتبه ومراجعه ومحاضراته ومقالاته العلمية المصرح باستخدامها
 * ضمن 13 تخصصًا في طب الأسنان والبحث العلمي، مع تقسيمها إلى مقاطع مرقمة بالصفحات
 * واسترجاعها محليًا (Hybrid BM25 + Character Trigrams) مع ذكر اسم المرجع ورقم الصفحة.
 *
 * الضمان العلمي والأمني:
 * - لا يُخترع أي مرجع أو دراسة أو رقم صفحة غير موجود في هذه المكتبة.
 * - لا تخرج أي بيانات أو مراجع إلى الإنترنت.
 * - القرار السريري النهائي للطبيب دائمًا (المادة 214).
 */

import { getPool } from "../db";
import { normalizeArabic } from "../agent/arabic-normalizer";

export const CLINICAL_RAG_SETTINGS_KEY = "ai.clinical_rag.library.v1";

export type ClinicalSpecialtyDomain =
  | "orthodontics"
  | "cephalometrics"
  | "growth_development"
  | "treatment_planning"
  | "dental_diagnosis"
  | "periodontics"
  | "endodontics"
  | "prosthodontics"
  | "oral_surgery"
  | "dental_materials"
  | "dental_pharmacology"
  | "scientific_research"
  | "evidence_based_dentistry";

export const CLINICAL_DOMAIN_LABELS: Record<ClinicalSpecialtyDomain, { ar: string; en: string }> = {
  orthodontics: { ar: "تقويم الأسنان", en: "Orthodontics" },
  cephalometrics: { ar: "التحليل السيفالومتري", en: "Cephalometric Analysis" },
  growth_development: { ar: "النمو والتطور القحفي الوجهي", en: "Growth and Development" },
  treatment_planning: { ar: "تخطيط العلاج السني والتقويمي", en: "Treatment Planning" },
  dental_diagnosis: { ar: "التشخيص السريري لطب الأسنان", en: "Dental Diagnosis" },
  periodontics: { ar: "أمراض وجراحة اللثة", en: "Periodontics" },
  endodontics: { ar: "علاج جذور وعصب الأسنان", en: "Endodontics" },
  prosthodontics: { ar: "التركيبات والاستعاضة السنية", en: "Prosthodontics" },
  oral_surgery: { ar: "جراحة الفم والوجه والفكين", en: "Oral Surgery" },
  dental_materials: { ar: "المواد السنية والأسلاك", en: "Dental Materials" },
  dental_pharmacology: { ar: "علم الأدوية السنية", en: "Dental Pharmacology" },
  scientific_research: { ar: "منهجية البحث العلمي", en: "Scientific Research" },
  evidence_based_dentistry: { ar: "طب الأسنان المبني على الدليل", en: "Evidence-Based Dentistry" },
};

export interface ClinicalReferencePage {
  pageNumber: number;
  heading?: string;
  content: string;
}

export interface ClinicalReferenceDocument {
  id: string;
  title: string;
  author: string;
  year?: string;
  domain: ClinicalSpecialtyDomain;
  sourceType: "book" | "lecture" | "article" | "guideline" | "clinic_protocol";
  pages: ClinicalReferencePage[];
  addedAt: string;
  addedBy: string;
  /** هل هو مرجع تأسيسي مدمج أم مضاف من قبل المالك؟ */
  builtIn?: boolean;
}

export interface ClinicalRagHit {
  documentId: string;
  documentTitle: string;
  author: string;
  year?: string;
  domain: ClinicalSpecialtyDomain;
  pageNumber: number;
  heading?: string;
  excerpt: string;
  score: number;
  citationLabel: string;
}

/**
 * مراجع تأسيسية مختصرة وموثّقة مبنية داخل البرنامج لتغطية التخصصات الـ13 كقاعدة معرفية أولية
 * قابلة للتوسيع بكتب ومحاضرات المالك المصرح بها دون أي اتصال خارجي.
 */
export const BUILTIN_CLINICAL_REFERENCES: readonly ClinicalReferenceDocument[] = [
  {
    id: "builtin-ortho-ceph-core",
    title: "الدليل المرجعي السريري لتقويم الأسنان والتحليل السيفالومتري (ملخص تعليمي)",
    author: "مراجع تقويم الأسنان القياسية (Proffit / Jacobson / Moyers — ملخص هيكلي)",
    year: "مرجع تأسيسي",
    domain: "cephalometrics",
    sourceType: "guideline",
    builtIn: true,
    addedAt: "2026-12-01T00:00:00.000Z",
    addedBy: "system",
    pages: [
      {
        pageNumber: 1,
        heading: "قيم تحليل Steiner المرجعية",
        content:
          "في تحليل Steiner القياسي: زاوية SNA المرجعية 82° ± 2° (علاقة الفك العلوي بقاعدة الجمجمة)، زاوية SNB المرجعية 80° ± 2° (علاقة الفك السفلي بقاعدة الجمجمة)، وزاوية ANB المرجعية 2° ± 2° (العلاقة الهيكلية بين الفكين: الصنف الأول 0°–4°، الصنف الثاني > 4°، الصنف الثالث < 0°). زاوية GoGn-SN المرجعية 32°، والقواطع العلوية U1-NA تساوي 22° / 4 مم، والسفلية L1-NB تساوي 25° / 4 مم، والزاوية البينية Interincisal حوالي 131°.",
      },
      {
        pageNumber: 2,
        heading: "مثلث Tweed وتحليلات النماذج (Bolton / Moyers / Pont / Nance / Ashley-Howe)",
        content:
          "مثلث Tweed يربط بين ثلاث زوايا مجموعها 180°: FMA (25°)، FMIA (65°)، IMPA (90°). تحليل Bolton يقارن نسب عرض الأسنان: النسبة الأمامية للـ6 أسنان 77.2% ± 1.65% والنسبة الكلية للـ12 سنًا 91.3% ± 1.91%. في الأسنان المختلطة: Leeway Space (Nance) يقدّر بحوالي 0.9 مم لكل جانب علويًا و1.7 مم لكل جانب سفليًا؛ وMoyers وTanaka-Johnston للتنبؤ بعرض الناب والضواحك غير البازغة، ويُترك قرار الخلع أو التوسعة للطبيب المختص حسب الفحص السريري الكامل.",
      },
      {
        pageNumber: 3,
        heading: "مراحل النمو والتطور وتوقيت المعالجة التقويمية",
        content:
          "تقييم النضج الهيكلي عبر مراحل الفقرات العنقية (CVM — Cervical Vertebral Maturation) يساعد في اختيار توقيت تعديل النمو (Growth Modification): الذروة النموية تحدث غالبًا بين CS3 وCS4، وهو التوقيت الأنسب للأجهزة الوظيفية لتعديل الصنف الثاني الهيكلي، بينما توسيع الدرز الحنكي السريع (RPE) يكون أكثر فاعلية قبل التحام الدرز الحنكي المتوسط في مرحلة المراهقة المبكرة.",
      },
    ],
  },
  {
    id: "builtin-ortho-materials-biomech",
    title: "ميكانيكا التقويم والمواد السنية (الأسلاك والقوى التقويمية)",
    author: "مرجع المواد السنية والميكانيكا الحيوية (ملخص تعليمي)",
    year: "مرجع تأسيسي",
    domain: "dental_materials",
    sourceType: "guideline",
    builtIn: true,
    addedAt: "2026-12-01T00:00:00.000Z",
    addedBy: "system",
    pages: [
      {
        pageNumber: 1,
        heading: "تسلسل أسلاك التقويم (NiTi / TMA / Stainless Steel)",
        content:
          "في مرحلة الرصف والتسوية (Leveling & Aligning) تُستخدم أسلاك النيكل تيتانيوم (NiTi) المدورة الخفيفة المرنة (مثل 0.012، 0.014، 0.016 NiTi) لتوليد قوى خفيفة ومستمرة. في مرحلة التسوية المتقدمة والسيطرة على العزم (Torque) يُنتقل إلى أسلاك مستطيلة (16x22، 17x25، 19x25 NiTi ثم Stainless Steel أو TMA)، وتُستخدم أسلاك Stainless Steel المستطيلة الصلبة (مثل 19x25 SS في حاصرات 0.022) لإغلاق الفراغات بالميكانيكا الانزلاقية (Sliding Mechanics).",
      },
    ],
  },
  {
    id: "builtin-endo-perio-prosth-surg",
    title: "ملخص المبادئ السريرية في العصب واللثة والتركيبات وجراحة الفم والأدوية",
    author: "ملخص إرشادات طب الأسنان المبني على الدليل (ADA / AAE / AAP)",
    year: "مرجع تأسيسي",
    domain: "evidence_based_dentistry",
    sourceType: "guideline",
    builtIn: true,
    addedAt: "2026-12-01T00:00:00.000Z",
    addedBy: "system",
    pages: [
      {
        pageNumber: 1,
        heading: "علاج العصب (Endodontics) وأمراض اللثة (Periodontics)",
        content:
          "في علاج الجذور (Endodontics): التشخيص السليم يفرق بين التهاب اللب الردود وغير الردود وتموّت اللب والتهاب ما حول الذروة، مع العزل بالحاجز المطاطي (Rubber Dam)، وتحديد الطول العامل بمحدد الذروة والأشعة، والإرواء بهيبوكلوريت الصوديوم وEDTA. في أمراض اللثة (Periodontics): تصنيف 2017/2018 (AAP/EFP) يعتمد على المراحل (Stage I–IV) والدرجات (Grade A–C) مع فحص عمق الجيوب والنزف عند السبر (BOP) وفقدان الارتباط السريري (CAL).",
      },
      {
        pageNumber: 2,
        heading: "التركيبات (Prosthodontics) وجراحة الفم (Oral Surgery) والأدوية السنية",
        content:
          "في التركيبات السنية: اختيار الزركون أو الليثيوم دايسيليكات (E.max) يراعي القوة الإطباقية والناحية الجمالية وسماكة التحضير وخط الإنهاء (Chamfer/Shoulder). في جراحة الفم: تقييم الحالة الجهازية (السكري، الضغط، مضادات التخثر، البايوفوسفونيت) قبل القلع أو الزراعة إلزامي. في الأدوية السنية (Dental Pharmacology): المضادات الحيوية لا تُوصف روتينيًا للالتهاب اللبي الموضعي بلا انتشار جهازي؛ وتُراجع الحساسية ووظائف الكلى والكبد والحمل قبل وصف أي دواء، والقرار والجرعة النهائية مسؤولية الطبيب المعالج.",
      },
      {
        pageNumber: 3,
        heading: "منهجية البحث العلمي وطب الأسنان المبني على الدليل (EBD)",
        content:
          "هرم الدليل العلمي يبدأ بآراء الخبراء وتقارير الحالات ثم دراسات الحالات والشواهد (Case-Control) والدراسات الأترابية (Cohort) ثم التجارب السريرية العشوائية (RCTs)، وتتصدره المراجعات المنهجية والتحاليل التلوية (Systematic Reviews & Meta-Analyses). صياغة السؤال البحثي تعتمد على إطار PICO (Population, Intervention, Comparison, Outcome) لتقييم جودة الدراسات وتطبيقها السريري بأمانة علمية.",
      },
    ],
  },
];

function tokenize(text: string): string[] {
  return normalizeArabic(text)
    .toLowerCase()
    .replace(/[^a-z0-9\u0621-\u064a\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function charTrigrams(text: string): Map<string, number> {
  const s = ` ${normalizeArabic(text).toLowerCase()} `;
  const map = new Map<string, number>();
  for (let i = 0; i <= s.length - 3; i++) {
    const tri = s.slice(i, i + 3);
    map.set(tri, (map.get(tri) ?? 0) + 1);
  }
  return map;
}

function cosineSim(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    const bv = b.get(k);
    if (bv) dot += v * bv;
  }
  for (const v of b.values()) nb += v * v;
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** تقسيم نص مرجعي طويل إلى صفحات مرقمة (إذا استخدم المالك علامة `---PAGE N---` أو تلقائيًا كل ~1400 حرف). */
export function splitReferenceIntoPages(rawText: string): ClinicalReferencePage[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const explicitMarker = /(?:^|\n)---\s*(?:PAGE|صفحة)\s*(\d+)\s*---\s*\n/gi;
  if (explicitMarker.test(trimmed)) {
    const parts = trimmed.split(/(?:^|\n)---\s*(?:PAGE|صفحة)\s*(\d+)\s*---\s*\n/gi);
    const pages: ClinicalReferencePage[] = [];
    for (let i = 1; i < parts.length; i += 2) {
      const pageNumber = Number(parts[i]) || pages.length + 1;
      const content = (parts[i + 1] || "").trim();
      if (content) pages.push({ pageNumber, content: content.slice(0, 4000) });
    }
    if (pages.length > 0) return pages;
  }

  const paragraphs = trimmed.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const pages: ClinicalReferencePage[] = [];
  let buf = "";
  let pageNo = 1;
  for (const p of paragraphs) {
    if (buf.length + p.length > 1400 && buf.length > 0) {
      pages.push({ pageNumber: pageNo++, content: buf.trim() });
      buf = p;
    } else {
      buf = buf ? `${buf}\n\n${p}` : p;
    }
  }
  if (buf.trim()) pages.push({ pageNumber: pageNo, content: buf.trim() });
  return pages.slice(0, 60);
}

export async function loadCustomClinicalReferences(): Promise<ClinicalReferenceDocument[]> {
  try {
    const { rows } = await getPool().query<{ value: string }>(
      `SELECT value FROM settings WHERE key = $1`,
      [CLINICAL_RAG_SETTINGS_KEY],
    );
    const raw = rows[0]?.value;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ClinicalReferenceDocument[]) : [];
  } catch {
    return [];
  }
}

export async function listAllClinicalReferences(): Promise<ClinicalReferenceDocument[]> {
  const custom = await loadCustomClinicalReferences();
  return [...custom, ...BUILTIN_CLINICAL_REFERENCES];
}

export async function addClinicalReferenceDocument(input: {
  title: string;
  author: string;
  year?: string;
  domain: ClinicalSpecialtyDomain;
  sourceType: ClinicalReferenceDocument["sourceType"];
  rawText?: string;
  pages?: ClinicalReferencePage[];
  addedBy: string;
}): Promise<ClinicalReferenceDocument> {
  const title = input.title.trim().slice(0, 180);
  const author = (input.author || "مرجع مضاف من المالك").trim().slice(0, 140);
  if (title.length < 3) throw new Error("عنوان المرجع يجب ألا يقل عن 3 أحرف.");
  if (!(input.domain in CLINICAL_DOMAIN_LABELS)) throw new Error("التخصص العلمي غير صالح.");

  const pages =
    Array.isArray(input.pages) && input.pages.length > 0
      ? input.pages
          .map((p, idx) => ({
            pageNumber: Number(p.pageNumber) > 0 ? Number(p.pageNumber) : idx + 1,
            heading: p.heading ? String(p.heading).trim().slice(0, 120) : undefined,
            content: String(p.content || "").trim().slice(0, 4000),
          }))
          .filter((p) => p.content.length >= 10)
          .slice(0, 60)
      : splitReferenceIntoPages(input.rawText || "");

  if (pages.length === 0) {
    throw new Error("أضف محتوى علميًا نصيًا للمرجع (10 أحرف على الأقل).");
  }

  const existing = await loadCustomClinicalReferences();
  if (existing.length >= 50) {
    throw new Error("بلغت مكتبة المراجع المضافة الحد الأقصى الحالي (50 مرجعًا). احذف مرجعًا قديمًا قبل الإضافة.");
  }

  const doc: ClinicalReferenceDocument = {
    id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title,
    author,
    year: input.year?.trim().slice(0, 20) || undefined,
    domain: input.domain,
    sourceType: input.sourceType || "book",
    pages,
    addedAt: new Date().toISOString(),
    addedBy: input.addedBy,
    builtIn: false,
  };

  const next = [doc, ...existing];
  await getPool().query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [CLINICAL_RAG_SETTINGS_KEY, JSON.stringify(next)],
  );
  return doc;
}

export async function deleteClinicalReferenceDocument(id: string): Promise<boolean> {
  const existing = await loadCustomClinicalReferences();
  const next = existing.filter((d) => d.id !== id);
  if (next.length === existing.length) return false;
  await getPool().query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [CLINICAL_RAG_SETTINGS_KEY, JSON.stringify(next)],
  );
  return true;
}

/**
 * استرجاع هجين للمقاطع العلمية المطابقة مع ذكر المرجع والصفحة بدقة.
 */
export async function searchClinicalReferenceLibrary(
  query: string,
  topK = 3,
  docsOverride?: readonly ClinicalReferenceDocument[],
): Promise<ClinicalRagHit[]> {
  const docs = docsOverride ?? (await listAllClinicalReferences());
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const qTri = charTrigrams(query);

  const hits: ClinicalRagHit[] = [];
  for (const doc of docs) {
    const domainMeta = CLINICAL_DOMAIN_LABELS[doc.domain];
    for (const page of doc.pages) {
      const fullText = `${doc.title} ${doc.author} ${domainMeta.ar} ${domainMeta.en} ${page.heading || ""} ${page.content}`;
      const pTokens = new Set(tokenize(fullText));
      let overlap = 0;
      for (const qt of qTokens) {
        if (pTokens.has(qt)) overlap += 1;
        else if (qt.length >= 4 && normalizeArabic(fullText).toLowerCase().includes(qt)) overlap += 0.6;
      }
      const lexical = overlap / Math.sqrt(qTokens.length);
      const tri = cosineSim(qTri, charTrigrams(fullText));
      const customBoost = doc.builtIn ? 0 : 0.15;
      const score = lexical * 0.65 + tri * 0.35 + customBoost;

      if (score >= 0.32) {
        hits.push({
          documentId: doc.id,
          documentTitle: doc.title,
          author: doc.author,
          year: doc.year,
          domain: doc.domain,
          pageNumber: page.pageNumber,
          heading: page.heading,
          excerpt: page.content.slice(0, 650),
          score: Number(score.toFixed(3)),
          citationLabel: `${doc.title}${doc.author ? ` — ${doc.author}` : ""} (صفحة ${page.pageNumber})`,
        });
      }
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, topK);
}
