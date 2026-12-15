import { describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/lib/db";
import { prepareMiniCephDraft } from "@/lib/mini-ortho-ceph-draft";

const scope = { patientId: 7, caseId: 5 };
const raster = { id: 3, patientId: 7, orthoCaseId: 5, kind: "xray", photoView: "lateral_ceph", photoStage: "initial",
  mimeType: "image/png", width: 1200, height: 600, removedAt: null };
const trace = {
  documentId: 3, stage: "T0", system: "steiner", approvedBy: "not the actor",
  landmarks: { S: { x: 0.3, y: 0.3 }, N: { x: 0.5, y: 0.3 }, A: { x: 0.4, y: 0.5 }, B: { x: 0.4, y: 0.7 } },
};

describe("Mini ceph append operation", () => {
  it("locks the selected document within the case and appends only a draft with the true actor", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [raster] });
    const client = { query } as unknown as Pick<DbClient, "query">;
    const existing = {
      analyses: [
        { id: "same", analysisType: "cephalometric", linkedMediaId: "doc-3", stage: "T0", version: 2, approvedBy: "Previous clinician" },
        { id: "other", analysisType: "cephalometric", linkedMediaId: "doc-4", stage: "T0", version: 99 },
      ],
      legacyExtension: { retain: true },
    };
    const result = await prepareMiniCephDraft(client, scope, existing, trace, "Synthetic clinician");
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][0]).toContain("FOR SHARE");
    expect(query.mock.calls[0][1]).toEqual([3, 7, 5]);
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.code);
    expect(result.orthoCoreCase.legacyExtension).toEqual({ retain: true });
    const list = result.orthoCoreCase.analyses as Array<Record<string, unknown>>;
    expect(list[0]).toMatchObject({ id: result.draftId, version: 3, examiner: "Synthetic clinician", approvalStatus: "draft" });
    expect(list[0]).not.toHaveProperty("approvedBy");
    expect(list.slice(1)).toEqual(existing.analyses);
  });

  it("persists early points and calibration-only revisions as drafts", async () => {
    const client = { query: vi.fn().mockResolvedValue({ rows: [raster] }) } as unknown as Pick<DbClient, "query">;
    let current: Record<string, unknown> = {};
    for (const partial of [
      { landmarks: { S: { x: 0.3, y: 0.3 } }, calibration: null },
      { landmarks: {}, calibration: { first: { x: 0.1, y: 0.2 }, second: { x: 0.2, y: 0.2 }, mm: 10 } },
      { landmarks: {}, calibration: null },
    ]) {
      const result = await prepareMiniCephDraft(client, scope, current, { ...trace, ...partial }, "Synthetic clinician");
      if (!result.ok) throw Error(result.code);
      current = result.orthoCoreCase;
      const rows = current.analyses as Array<Record<string, unknown>>;
      expect(rows[0]).toMatchObject({ approvalStatus: "draft", landmarks: partial.landmarks,
        calibrationPoints: partial.calibration, version: rows.length });
      expect(rows[0]).not.toHaveProperty("approvedBy");
    }
  });

  it("fails closed when the case/document link no longer matches and reads nothing for an invalid id", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ ...raster, orthoCaseId: 8 }] });
    const client = { query } as unknown as Pick<DbClient, "query">;
    await expect(prepareMiniCephDraft(client, scope, undefined, trace, "Synthetic clinician"))
      .resolves.toMatchObject({ ok: false, code: "CEPH_SOURCE_UNAVAILABLE" });
    query.mockClear();
    await expect(prepareMiniCephDraft(client, scope, undefined, { ...trace, documentId: "3" }, "Synthetic clinician"))
      .resolves.toMatchObject({ ok: false, code: "CEPH_DOCUMENT_REQUIRED" });
    expect(query).not.toHaveBeenCalled();
  });
});
