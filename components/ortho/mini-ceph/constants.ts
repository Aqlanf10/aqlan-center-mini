import type { CephSystemId } from "@/lib/orthocore/orthoMath";
import type { VerifiedMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";

export const CEPH_SCHOOLS: Record<CephSystemId, string> = {
  all: "التحليل الشامل",
  steiner: "شتاينر (Steiner)",
  tweed: "تويد (Tweed)",
  downs: "داونز (Downs)",
  mcnamara: "ماكنمارا (McNamara)",
  ricketts: "ريكيتس (Ricketts)",
  jarabak: "جاراباك (Jarabak)",
  kim: "كيم (Kim ODI/APDI)",
};

export const CEPH_SCHOOL_CITATIONS: Record<CephSystemId, { titleAr: string; citation: string }> = {
  all: {
    titleAr: "التحليل السيفالومتري الشامل",
    citation: "Steiner (1953), Tweed (1954), Downs (1948), McNamara (1984), Ricketts (1961), Jarabak (1972), Kim (1974).",
  },
  steiner: {
    titleAr: "مرجع شتاينر",
    citation: "Steiner CC. Cephalometrics for you and me. Am J Orthod. 1953;39(10):729–755.",
  },
  tweed: {
    titleAr: "مرجع تويد",
    citation: "Tweed CH. The Frankfort-Mandibular Incisor Angle (FMIA) in orthodontic diagnosis. Angle Orthod. 1954;24:121–169.",
  },
  downs: {
    titleAr: "مرجع داونز",
    citation: "Downs WB. Variations in facial relationships: their significance in treatment and prognosis. Am J Orthod. 1948;34:812–840.",
  },
  mcnamara: {
    titleAr: "مرجع ماكنمارا",
    citation: "McNamara JA Jr. A method of cephalometric evaluation. Am J Orthod. 1984;86(6):449–469.",
  },
  ricketts: {
    titleAr: "مرجع ريكيتس",
    citation: "Ricketts RM. Cephalometric analysis and synthesis. Angle Orthod. 1961;31(3):141–156.",
  },
  jarabak: {
    titleAr: "مرجع جاراباك",
    citation: "Jarabak JR, Fizzell JA. Technique and Treatment with Light-Wire Edgewise Appliances. Mosby; 1972.",
  },
  kim: {
    titleAr: "مرجع كيم",
    citation: "Kim YH. Overbite depth indicator with particular reference to anterior open-bite. Am J Orthod. 1974;65(6):586–611.",
  },
};

export const CEPH_LANDMARK_GROUPS = {
  cranial: "قاعدة الجمجمة",
  skeletal: "الهيكل الفكي",
  dental: "الأسنان والإطباق",
  soft: "الأنسجة الرخوة",
} as const;

export const CEPH_STAGE_AR: Record<VerifiedMiniCephRaster["stage"], string> = {
  T0: "T0 · قبل العلاج",
  T1: "T1 · أثناء العلاج",
  T2: "T2 · بعد إزالة الجهاز",
  T3: "T3 · التثبيت",
};

export const CEPH_LEAVE_WARNING = "عندك تعديلات رسم غير محفوظة. تخرج بدون حفظ؟";

export const CEPH_STAGE_COMPARE_KEYS = [
  "SNA",
  "SNB",
  "ANB",
  "FMA",
  "SN_GOGN",
  "U1_SN",
  "IMPA",
  "INTERINCISAL",
  "WITS_MM",
] as const;

export const CEPH_SUPERIMPOSE_SEGMENTS = [
  ["S", "N"],
  ["N", "A"],
  ["N", "B"],
  ["Go", "Me"],
  ["Go", "Ar"],
  ["U1Apex", "U1Tip"],
  ["L1Apex", "L1Tip"],
  ["Pn", "PogS"],
] as const;

export const CEPH_ANATOMICAL_PLANES = [
  ["S", "N", "#38bdf8", false],
  ["Ba", "S", "#38bdf8", true],
  ["Po", "Or", "#a78bfa", true],
  ["PNS", "ANS", "#2dd4bf", false],
  ["N", "A", "#34d399", false],
  ["N", "B", "#fb923c", false],
  ["N", "Pog", "#4ade80", true],
  ["A", "Pog", "#fb7185", true],
  ["S", "Gn", "#22d3ee", true],
  ["Go", "Me", "#f472b6", false],
  ["Go", "Gn", "#f472b6", true],
  ["Ar", "Go", "#f472b6", false],
  ["OcclP", "OcclA", "#facc15", true],
  ["U1Apex", "U1Tip", "#fb7185", false],
  ["L1Apex", "L1Tip", "#60a5fa", false],
  ["Pn", "PogS", "#22c55e", true],
] as const;

export const CEPH_SOFT_TISSUE_KEYS = ["Pn", "Col", "Sn", "Ls", "Li", "PogS"] as const;
