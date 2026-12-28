export const UPPER_ARCH_TEETH = ["16", "15", "14", "13", "12", "11", "21", "22", "23", "24", "25", "26"] as const;
export const LOWER_ARCH_TEETH = ["46", "45", "44", "43", "42", "41", "31", "32", "33", "34", "35", "36"] as const;
export const TOOTH_CODES = [1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6].map((t) => String(q * 10 + t)));
export const INCISORS = ["12", "11", "21", "22", "42", "41", "31", "32"] as const;
export const FL_CODES = ["42", "41", "31", "32"] as const;
export const LITTLE_CONTACT_PAIRS = ["43–42", "42–41", "41–31", "31–32", "32–33"] as const;

export const CAST_DIMENSIONS = [
  ["overjet", "البروز الأفقي (Overjet)"],
  ["overbite", "التراكب العمودي (Overbite)"],
  ["intercanineU", "المسافة بين النابين العلويين"],
  ["intercanineL", "المسافة بين النابين السفليين"],
  ["intermolarU", "المسافة بين الأرحاء العلوية"],
  ["intermolarL", "المسافة بين الأرحاء السفلية"],
] as const;

export const PERMANENT_CALIPER_ROWS = [
  ["intercanineU", "عرض بين الأنياب العلوي (3-3 U)", "Cusp tips 13–23"],
  ["intercanineL", "عرض بين الأنياب السفلي (3-3 L)", "Cusp tips 43–33"],
  ["interpremolarU", "عرض الضواحك العلوي (4-4 Pont)", "Distal pit 14–24"],
  ["premolarDiameterPmdU", "قطر الضواحك العلوي (Ashley–Howe PMD)", "Buccal cusp tips 14–24"],
  ["intermolarU", "عرض الأضراس العلوي (6-6 Pont)", "Mesial pit 16–26"],
  ["intermolarL", "عرض الأضراس السفلي (6-6 L)", "Central fossa 46–36"],
  ["anteriorArchLenU", "طول القوس الأمامي العلوي Lu (Korkhaus)", "11/21 labial ⊥ 4-4 line"],
  ["premolarBasalWidthU", "العرض القاعدي عند الضواحك (PMBAW)", "Canine fossa above 14–24"],
  ["curveOfSpee", "عمق منحنى سبي (Carey / Spee)", "Max cusp-to-plane depth"],
  ["overjet", "البروز الأفقي (Overjet)", "Labial U1 – Labial L1"],
  ["overbite", "التراكب العمودي (Overbite)", "Vertical overlap U1/L1"],
] as const;

export const PERMANENT_DIMENSIONS = [
  ["interpremolarU", "عرض القوس عند الضواحك العلوية"],
  ["premolarDiameterPmdU", "قطر الضواحك العلوية (PMD)"],
  ["premolarBasalWidthU", "العرض القاعدي عند الضواحك العلوية (PMBAW)"],
  ["anteriorArchLenU", "طول القوس الأمامي العلوي"],
  ["curveOfSpee", "عمق منحنى سبي"],
] as const;

export const CAST_QUADS = [
  ["UR", "علوي أيمن"],
  ["UL", "علوي أيسر"],
  ["LR", "سفلي أيمن"],
  ["LL", "سفلي أيسر"],
] as const;

export const CAST_QUADRANTS = [
  ["space", "المسافة المتاحة"],
  ["primaryCde", "مجموع عرض الأسنان اللبنية CDE"],
  ["castRefTooth", "عرض السن المرجعي على القالب"],
  ["xrayRefTooth", "عرض السن المرجعي على الأشعة"],
  ["xrayCanine", "عرض الناب على الأشعة"],
  ["xrayPm", "مجموع عرض الضاحكين على الأشعة"],
] as const;

export const MIXED_DETAIL_KEYS = [
  "archPerimeterU",
  "archPerimeterL",
  "primaryUpperIncisorsSum",
  "primaryLowerIncisorsSum",
  "xrayMagFactor",
  ...INCISORS.map((t) => `w${t}`),
  ...CAST_QUADRANTS.flatMap(([key]) => CAST_QUADS.map(([q]) => `${key}${q}`)),
];

export const PERMANENT_OPTIONS_EMPTY = { sex: "", confidence: "", spaceMode: "", canineSource: "" };
