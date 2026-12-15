import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureSchema, getPool, resetPoolForTesting, saveDocumentAppearance, usesSharedLocalDatabaseConnection } from "../lib/db";
import { createDefaultPhotoEditorState } from "../lib/photo-editor-engine";
import type { SessionPayload } from "../lib/auth";

describe("document appearance revision isolation on real PGlite", () => {
  let patientId: number;
  let documentId: number;
  const originalHash = "a".repeat(64);
  const originalKey = "synthetic-appearance-original";
  beforeAll(async () => {
    vi.stubEnv("USE_LOCAL_DB", "true");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("RAILWAY_PROJECT_ID", "");
    await resetPoolForTesting();
    const pool = getPool();
    if (!usesSharedLocalDatabaseConnection() || !pool.exclusiveLocalTransaction) {
      throw new Error("Synthetic PGlite fixture required");
    }
    await ensureSchema();
    const { rows: [patient] } = await pool.query<{id:number}>(
      "INSERT INTO patients (patient_number, full_name) VALUES ('SYNTHETIC-APPEARANCE', 'Synthetic appearance patient') RETURNING id",
    );
    patientId = patient.id;
    const { rows: [doc] } = await pool.query<{id:number}>(
      `INSERT INTO patient_documents (patient_id, title, mime_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES ($1, 'Synthetic photo', 'image/png', 24, $2, $3, 'synthetic-appearance') RETURNING id`,
      [patientId, originalHash, originalKey],
    );
    documentId = doc.id;
  }, 60000);

  afterAll(async () => {
    await resetPoolForTesting();
    vi.unstubAllEnvs();
  });

  it("allows exactly one of two concurrent saves at the same revision and audits only the winner", async () => {
    const session: SessionPayload = {
      userId: 1, username: "synthetic-appearance", role: "admin", expiresAt: Date.now() + 60000,
    };
    const first = createDefaultPhotoEditorState();
    const second = { ...first, rotationDeg: 90 as const };
    const results = await Promise.all([
      saveDocumentAppearance({ patientId, documentId, expectedRevision: 0, state: first, session }),
      saveDocumentAppearance({ patientId, documentId, expectedRevision: 0, state: second, session }),
    ]);
    expect(results.map(r => r.status).sort()).toEqual(["conflict", "saved"]);
    const winner = results.find(r => r.status === "saved");
    if (!winner || winner.status !== "saved") throw new Error("missing winner");
    expect(winner.result.revision).toBe(1);
    const { rows } = await getPool().query(
      "SELECT presentation_state, sha256, storage_key FROM patient_documents WHERE id = $1", [documentId],
    );
    expect(rows).toEqual([{ presentation_state: winner.result, sha256: originalHash, storage_key: originalKey }]);
    const audit = await getPool().query(
      "SELECT details FROM audit_log WHERE action = 'document.appearance.save' AND entity_id = $1",
      [String(documentId)],
    );
    expect(audit.rows).toEqual([{ details: { revision: 1, reset: false } }]);
  }, 30000);
});
