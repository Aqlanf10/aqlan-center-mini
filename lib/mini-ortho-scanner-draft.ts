import { randomUUID } from "node:crypto";
import type { DbClient } from "./db";
import { readFileByKey } from "./files";
import { parseStlOrObjBuffer } from "./mini-ortho-mesh";
import { isScannerDraft, measureScannerEntry, scannerStage, type ScannerEntry, type ScannerValue } from "./mini-ortho-scanner";

type Scope = { patientId: number; caseId: number };
type Source = { id: number; photo_stage: string; mime_type: string; storage_key: string };
const activeSource = `patient_id=$1 AND ortho_case_id=$2 AND removed_at IS NULL
  AND parent_document_id IS NULL AND mime_type IN ('model/stl','model/obj')`;

// The ordinary model3d section stays closed. Only these new drafts can be projected,
// using the current document rows instead of the editable media snapshot.
export async function scannerDocuments(db: Pick<DbClient, "query">, scope: Scope) {
  const { rows } = await db.query<Pick<Source, "id" | "photo_stage" | "mime_type">>(
    `SELECT id, photo_stage, mime_type FROM patient_documents WHERE ${activeSource}`, [scope.patientId, scope.caseId]);
  return {
    stages: new Map(rows.map(row => [`doc-${row.id}`, scannerStage(row.photo_stage)])),
    formats: new Map(rows.map(row => [`doc-${row.id}`, row.mime_type === "model/stl" ? "STL" as const : "OBJ" as const])),
  };
}

export async function scannerSources(db: Pick<DbClient, "query">, scope: Scope) {
  return (await scannerDocuments(db, scope)).stages;
}

export async function prepareScannerDraft(client: DbClient, scope: Scope, current: Record<string, unknown> | null | undefined,
  input: unknown, actor: string) {
  const invalid = { ok: false, status: 422, code: "SCANNER_INPUT", message: "راجع مصدر النموذج والمرحلة والمعايرة والقياس." } as const;
  const command = input as { documentId: number; stage: string; entry: ScannerEntry };
  if (!command || !Number.isSafeInteger(command.documentId) || command.documentId < 1 || command.documentId > 2147483647 ||
    !command.entry || typeof command.entry !== "object") return invalid;
  const { rows: [doc] } = await client.query<Source>(
    `SELECT id, photo_stage, mime_type, storage_key FROM patient_documents WHERE ${activeSource} AND id=$3 FOR SHARE`,
    [scope.patientId, scope.caseId, command.documentId]);
  const stage = scannerStage(doc?.photo_stage);
  if (!doc || !stage || command.stage !== stage) return invalid;
  const bytes = await readFileByKey(doc.storage_key);
  if (!bytes) return { ok: false, status: 404, message: "ملف النموذج غير متاح." } as const;
  let mesh;
  try {
    mesh = parseStlOrObjBuffer(Uint8Array.from(bytes).buffer, doc.mime_type === "model/obj" ? "model.obj" : "model.stl");
  } catch { return invalid; }

  const linkedMediaId = `doc-${doc.id}`;
  const analyses: unknown[] = Array.isArray(current?.analyses) ? current.analyses : [];
  const prior = analyses.filter(isScannerDraft).filter(d => d.linkedMediaId === linkedMediaId && d.stage === stage);
  const version = prior.reduce((max, d) => Math.max(max, d.version), 0) + 1;
  if (!Number.isSafeInteger(version)) return invalid;
  const { entry } = command;
  const value = measureScannerEntry(mesh, entry, prior);
  if (!value) return invalid;
  const previous = prior.find(d => d.id === entry.previousId);
  if (entry.previousId !== undefined && !previous) return invalid;
  const scannerValues: ScannerValue[] = previous ? [...previous.scannerValues] : [];
  const index = entry.replaceIndex;
  if (index !== undefined) {
    if (!Number.isSafeInteger(index) || !scannerValues[index]) return invalid;
    scannerValues[index] = value;
  } else scannerValues.push(value);


  const metrics = scannerValues.map((v, i) => ({
    key: `SCAN_${v.kind.toUpperCase()}_${i + 1}`, labelAr: v.label, labelEn: v.label,
    value: v.valueMm, unit: "mm", requiresCalibration: true,
    interpretation: v.source === "mesh" ? "من النموذج المعاير" : "إدخال يدوي",
    formulaDesc: v.source === "mesh" ? "Calibrated 3D path length" : "Manual entry",
  }));
  const draft = {
    id: `mini-scanner-${randomUUID()}`, scannerSchema: 1, analysisType: "model3d_mesh",
    version, stage, linkedMediaId, ...(previous ? { previousId: previous.id } : {}),
    scannerValues, metrics, examiner: actor, createdAt: new Date().toISOString(),
    approvalStatus: "draft", templateName: "قياسات النموذج ثلاثي الأبعاد", calibrationValid: true,
    calibrationSource: "مرجع معلوم على النموذج", normSource: "STL / OBJ", landmarks: {},
  };
  return { ok: true, orthoCoreCase: { ...current, analyses: [draft, ...analyses] }, draftId: draft.id } as const;
}
