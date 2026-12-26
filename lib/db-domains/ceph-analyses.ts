import { computeAll, isCephLandmarkCode, type LandmarkCode, type LandmarkMap } from "../ceph";
import { ensureSchema, getPool, recordAudit } from "../db";

/* ═══════════════════════════════ السيفالومتري ═══════════════════════════════
 *
 * التحليل السيفالومتري دراسةٌ على شععة موجودة في المستندات — لا نسخةً منها. ودورة
 * حياته: مسودة تُوضَع فيها المعالم وتُعايَر الشععة، ثم اعتمادٌ يختم القياسات لقطةً
 * واحدة ويقفل التحليل. والتصحيح بعده لا يلمس المعتمد: يُفتَح عنه نسخة جديدة.
 *
 * والاعتماد عملُ الطبيب وحده — هنا لا زرَّ «اقتراح» يُنفِّذ شيئًا. والقياسات تُحسَب
 * من دوالّ `lib/ceph.ts` الخالصة نفسها التي تُظهرها الشاشة حيًّا، فلا يُعتمَد
 * رقمٌ على الشاشة ويُختم في القاعدة غيره.
 */

export type CephPhase = "pretreatment" | "during" | "posttreatment" | "followup";

export const CEPH_PHASES: { value: CephPhase; label: string }[] = [
  { value: "pretreatment", label: "قبل العلاج" },
  { value: "during", label: "أثناء العلاج" },
  { value: "posttreatment", label: "بعد العلاج" },
  { value: "followup", label: "متابعة" },
];

export interface CephAnalysisRow {
  id: number;
  patientId: number;
  documentId: number;
  status: "draft" | "completed" | "discarded";
  orthoCaseId: number | null;
  phase: CephPhase;
  xrayDate: string | null;
  device: string | null;
  refSet: string;
  calibration: { x1: number; y1: number; x2: number; y2: number; mm: number } | null;
  mmPerPixel: number | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
  completedBy: string | null;
  completedAt: string | null;
  /** أهم نتائج اللقطة للمعتمد — تُقرأ من ceph_measurements لا حسابًا. */
  findings: { anb: number | null; fma: number | null; wits: number | null } | null;
}

export interface CephAnalysisDbRow {
  id: number;
  patient_id: number;
  document_id: number;
  status: string;
  ortho_case_id: number | null;
  phase: string | null;
  xray_date: Date | string | null;
  device: string | null;
  ref_set: string | null;
  cal_x1: number | null; cal_y1: number | null;
  cal_x2: number | null; cal_y2: number | null;
  cal_mm: number | null;
  mm_per_pixel: number | null;
  note: string | null;
  created_by: string;
  created_at: Date;
  completed_by: string | null;
  completed_at: Date | null;
}

// Read DATE as text: pg parses it at local midnight, PGlite at UTC midnight.
// Neither driver-specific Date representation should change the calendar day.
export type CephAnalysisReadRow = CephAnalysisDbRow & { xray_date_text: string | null };

export function mapCephAnalysis(row: CephAnalysisReadRow): CephAnalysisRow {
  const calibrated = row.cal_x1 != null && row.cal_y1 != null && row.cal_x2 != null
    && row.cal_y2 != null && row.cal_mm != null;
  return {
    id: row.id,
    patientId: row.patient_id,
    documentId: row.document_id,
    status: row.status as CephAnalysisRow["status"],
    orthoCaseId: row.ortho_case_id,
    phase: (row.phase ?? "pretreatment") as CephPhase,
    xrayDate: row.xray_date_text,
    device: row.device,
    refSet: row.ref_set ?? "builtin_default",
    calibration: calibrated ? {
      x1: row.cal_x1 as number, y1: row.cal_y1 as number,
      x2: row.cal_x2 as number, y2: row.cal_y2 as number,
      mm: row.cal_mm as number,
    } : null,
    mmPerPixel: row.mm_per_pixel,
    note: row.note,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    completedBy: row.completed_by,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    findings: null,
  };
}

/** يفتح مسودة تحليل على شععة موجودة للمريض نفسه — الصورة مرجعٌ لا نسخة. */
export async function createCephAnalysis(input: {
  patientId: number;
  documentId: number;
  createdBy: string;
  orthoCaseId?: number | null;
  phase?: CephPhase;
  xrayDate?: string | null;
  device?: string | null;
  refSet?: string | null;
}): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // الشععة تُنتمي للمريض نفسه: تحليلٌ على شععة غيره يضع قياسات مريضٍ في ملف آخر.
    const { rows: docs } = await client.query<{ id: number; mime_type: string; removed_at: Date | null }>(
      `SELECT id, mime_type, removed_at FROM patient_documents WHERE id = $1 AND patient_id = $2`,
      [input.documentId, input.patientId],
    );
    const doc = docs[0];
    if (!doc) {
      await client.query("ROLLBACK");
      return { ok: false, message: "المستند غير موجود لهذا المريض." };
    }
    if (doc.removed_at) {
      await client.query("ROLLBACK");
      return { ok: false, message: "المستند مخفيّ — أظهره أولًا أو اختر شععة أخرى." };
    }
    if (!doc.mime_type.startsWith("image/")) {
      await client.query("ROLLBACK");
      return { ok: false, message: "التحليل السيفالومتري على صورة — اختر شععة أو صورة من المستندات." };
    }
    // حالة التقويم المرتبطة إن ذُكرت — لا يصل دراسةٌ لحالة تقويم مريضٍ آخر.
    if (input.orthoCaseId != null) {
      const { rows: cases } = await client.query<{ id: number }>(
        `SELECT id FROM ortho_cases WHERE id = $1 AND patient_id = $2`,
        [input.orthoCaseId, input.patientId],
      );
      if (!cases[0]) {
        await client.query("ROLLBACK");
        return { ok: false, message: "حالة التقويم غير موجودة لهذا المريض." };
      }
    }
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO ceph_analyses
           (patient_id, document_id, created_by, ortho_case_id, phase, xray_date, device, ref_set)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          input.patientId, input.documentId, input.createdBy,
          input.orthoCaseId ?? null,
          input.phase ?? "pretreatment",
          input.xrayDate ?? null,
          input.device?.trim() || null,
          input.refSet?.trim() || "builtin_default",
        ],
      );
      await client.query("COMMIT");
      await recordAudit({
        action: "ceph.create", entity: "ceph_analysis", entityId: String(rows[0].id),
        entityLabel: `على المستند #${input.documentId} — مرحلة ${input.phase ?? "pretreatment"}`,
        actor: input.createdBy,
      });
      return { ok: true, id: rows[0].id };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      // مسودة واحدة لكل مريض: فتحَ ثانية يعني وضعين لنفس المعالم بأيدي مختلفة.
      if ((error as { code?: string }).code === "23505") {
        return { ok: false, message: "للمريض مسودة تحليل مفتوحة — أكملها أو أرفضها قبل فتح أخرى." };
      }
      throw error;
    }
  } finally {
    client.release();
  }
}

/** تحليلات المريض بترتيبها — الأحدث أولًا، والمسودة أولى من ذلك، ومعتمدها بأهم نتائجه. */
export async function listPatientCephAnalyses(patientId: number): Promise<CephAnalysisRow[]> {
  await ensureSchema();
  const { rows } = await getPool().query<CephAnalysisReadRow>(
    `SELECT *, xray_date::text AS xray_date_text FROM ceph_analyses
     WHERE patient_id = $1 AND status <> 'discarded'
     ORDER BY (status = 'draft') DESC, created_at DESC`,
    [patientId],
  );
  const analyses = rows.map(mapCephAnalysis);
  const stampedIds = analyses.filter((a) => a.status === "completed").map((a) => a.id);
  if (stampedIds.length > 0) {
    // لقطةٌ لا حساب: ANB وFMA وWITS كما خُتمت يوم الاعتماد.
    const { rows: ms } = await getPool().query<{ analysis_id: number; code: string; value: number }>(
      `SELECT analysis_id, code, value FROM ceph_measurements
       WHERE analysis_id = ANY($1) AND code IN ('ANB','FMA','WITS')`,
      [stampedIds],
    );
    for (const a of analyses) {
      if (a.status !== "completed") continue;
      const own = ms.filter((m) => m.analysis_id === a.id);
      if (own.length === 0) continue;
      const pick = (code: string) => own.find((m) => m.code === code)?.value ?? null;
      a.findings = { anb: pick("ANB"), fma: pick("FMA"), wits: pick("WITS") };
    }
  }
  return analyses;
}

export interface CephLandmarkRow {
  code: LandmarkCode;
  x: number;
  y: number;
  source: "manual" | "suggested";
  confirmedBy: string;
}

export interface CephDiagnosisRow {
  skeletal: string | null;
  dental: string | null;
  softTissue: string | null;
  note: string | null;
  finalDx: string;
  createdBy: string;
  updatedAt: string;
}

export interface CephAnalysisForCompare {
  id: number;
  patientId: number;
  documentId: number;
  phase: string;
  xrayDate: string | null;
  createdAt: string;
  status: "draft" | "completed" | "discarded";
  mmPerPixel: number | null;
  /** المعالم ببكسل الصورة — للتراكب. */
  points: LandmarkMap;
  /** القياسات القابلة للمقارنة — اللقطة المختومة إن اعتُمدت، وإلا الحساب الحي. */
  measurements: { code: string; name: string; unit: string; value: number; mean: number | null }[];
  /** أبعاد شععة المستند — أو null لما رُفع قبل تخزين الأبعاد. */
  documentWidth: number | null;
  documentHeight: number | null;
}

/**
 * تحليلٌ جاهز للمقارنة أو التراكب — البيانات نفسها التي تعمل في مساحة الرسم.
 *
 * للمعتمد تُقرأ القياسات من لقطته المختومة لا حسابًا: الأرقام التي خُتمت يوم
 * الاعتماد هي التي تُقارن، فلو تغيّر كود الحساب لاحقًا لم تتغيّر المقارنة.
 */
export async function getCephAnalysisForCompare(id: number): Promise<CephAnalysisForCompare | null> {
  await ensureSchema();
  const { rows } = await getPool().query<CephAnalysisReadRow & {
    width: number | null; height: number | null;
  }>(
    `SELECT a.*, a.xray_date::text AS xray_date_text, d.width, d.height
       FROM ceph_analyses a JOIN patient_documents d ON d.id = a.document_id
      WHERE a.id = $1 AND a.status <> 'discarded'`,
    [id],
  );
  if (!rows[0]) return null;
  const row = rows[0];

  const { rows: lm } = await getPool().query<{ code: string; x: number; y: number }>(
    `SELECT code, x, y FROM ceph_landmarks WHERE analysis_id = $1 ORDER BY confirmed_at`,
    [id],
  );
  const points: LandmarkMap = {};
  for (const point of lm) {
    if (isCephLandmarkCode(point.code)) {
      points[point.code as LandmarkCode] = { x: point.x, y: point.y };
    }
  }

  const { rows: ms } = await getPool().query<{ code: string; value: number }>(
    `SELECT code, value FROM ceph_measurements WHERE analysis_id = $1`,
    [id],
  );
  const sealed = row.status === "completed" && ms.length > 0
    ? new Map(ms.map((measurement) => [measurement.code, measurement.value]))
    : null;
  const live = computeAll(points, row.mm_per_pixel ?? NaN);

  const measurements: CephAnalysisForCompare["measurements"] = [];
  for (const result of live) {
    const value = sealed ? (sealed.get(result.code) ?? null) : result.value;
    if (value == null || !Number.isFinite(value)) continue;
    measurements.push({
      code: result.code,
      name: result.ar,
      unit: result.unit,
      value,
      mean: Number.isFinite(result.mean) ? result.mean : null,
    });
  }

  return {
    id: row.id,
    patientId: row.patient_id,
    documentId: row.document_id,
    phase: row.phase ?? "pretreatment",
    xrayDate: row.xray_date_text,
    createdAt: row.created_at.toISOString(),
    status: row.status as CephAnalysisForCompare["status"],
    mmPerPixel: row.mm_per_pixel,
    points,
    measurements,
    documentWidth: row.width ?? null,
    documentHeight: row.height ?? null,
  };
}

