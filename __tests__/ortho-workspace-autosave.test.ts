import { describe, expect, it } from "vitest";
import { createDefaultOrthoWorkspace } from "@/lib/ortho-workspace-types";
import { rebaseQueuedOrthoWorkspace } from "@/lib/ortho-workspace-autosave";

const stamp = { revision: 2, updatedAt: "2026-12-25T18:30:00.000Z", updatedBy: "synthetic-doctor" };
function sent() {
  const record = createDefaultOrthoWorkspace(11, 22);
  return { ...record, revision: 1,
    questionnaire: { ...record.questionnaire, chiefComplaint: "ملاحظة أولى" },
    orthoCoreCase: {
      chiefComplaintPatientWords: "ملاحظة أولى",
      media: [{ id: "doc-1", originalUrl: "/api/documents/1", editorState: { annotation: "keep" } }],
      analyses: [{ id: "mini-ceph-1", calibrationPoints: [{ x: 4, y: 5 }], approvedBy: "doctor" }],
      diagnosis: { clinicalInterpretation: "diagnosis", approvedBy: "server-doctor", approvedAt: "2026-12-23" },
    },
  };
}

describe("queued orthodontic workspace saves", () => {
  it("keeps post-submit Arabic typing, and server-owned revision, approval, calibration and media", () => {
    const base = sent();
    const queued = { ...base, questionnaire: { ...base.questionnaire, chiefComplaint: "ملاحظة أولى مستمرة" },
      orthoCoreCase: { ...base.orthoCoreCase, chiefComplaintPatientWords: "ملاحظة أولى مستمرة" } };
    // Server confirmed an earlier snapshot, normalizing approval metadata and
    // deriving information unavailable in the client's original JSON shape.
    const acknowledged = { ...base, ...stamp, orthoCoreCase: {
      ...base.orthoCoreCase, diagnosis: { ...base.orthoCoreCase.diagnosis, approvedAt: "2026-12-23T12:00:00Z" },
      analyses: [{ ...base.orthoCoreCase.analyses[0], serverId: 7 }],
    } };
    const result = rebaseQueuedOrthoWorkspace(base, queued, acknowledged);
    expect(result).toEqual({ ...acknowledged, questionnaire: queued.questionnaire, orthoCoreCase: {
      ...acknowledged.orthoCoreCase, chiefComplaintPatientWords: "ملاحظة أولى مستمرة",
    } });
    expect(base.questionnaire.chiefComplaint).toBe("ملاحظة أولى");
    expect(result?.orthoCoreCase?.media).toEqual(acknowledged.orthoCoreCase.media);
    expect(result?.orthoCoreCase?.analyses).toEqual(acknowledged.orthoCoreCase.analyses);
  });

  it("merges independent changes within a clinical section without replacing normalized approval identity", () => {
    const base = sent();
    const queued = { ...base, orthoCoreCase: { ...base.orthoCoreCase,
      diagnosis: { ...base.orthoCoreCase.diagnosis, clinicalInterpretation: "مراجعة" } } };
    const confirmed = { ...base, ...stamp, orthoCoreCase: { ...base.orthoCoreCase,
      diagnosis: { ...base.orthoCoreCase.diagnosis, approvedBy: "authoritative", approvedAt: "canonical" } } };
    expect(rebaseQueuedOrthoWorkspace(base, queued, confirmed)?.orthoCoreCase?.diagnosis).toEqual({
      clinicalInterpretation: "مراجعة", approvedBy: "authoritative", approvedAt: "canonical",
    });
    // The server's existing immutable-approval guard still governs the PUT.
  });

  it("fails closed if the acknowledgement and queued edit disagree on the same leaf or array", () => {
    const base = sent();
    const local = { ...base, questionnaire: { ...base.questionnaire, chiefComplaint: "queued" } };
    const remote = { ...base, ...stamp, questionnaire: { ...base.questionnaire, chiefComplaint: "different" } };
    expect(rebaseQueuedOrthoWorkspace(base, local, remote)).toBeNull();
    const localArray = { ...base, orthoCoreCase: { ...base.orthoCoreCase, analyses: [] } };
    const remoteArray = { ...base, ...stamp, orthoCoreCase: { ...base.orthoCoreCase,
      analyses: [{ ...base.orthoCoreCase.analyses[0], approvedBy: "authority" }] } };
    expect(rebaseQueuedOrthoWorkspace(base, localArray, remoteArray)).toBeNull();
  });

  it("does not merge across patient, case, or unacknowledged revision boundaries", () => {
    const base = sent(), confirmed = { ...base, ...stamp };
    expect(rebaseQueuedOrthoWorkspace(base, { ...base, patientId: 99 }, confirmed)).toBeNull();
    expect(rebaseQueuedOrthoWorkspace(base, base, { ...confirmed, orthoCaseId: 99 })).toBeNull();
    expect(rebaseQueuedOrthoWorkspace(base, base, { ...confirmed, revision: 3 })).toBeNull();
    expect(rebaseQueuedOrthoWorkspace(base, { ...base, revision: 2 }, confirmed)).toBeNull();
  });

  it("handles JSONB key order and omitted undefined, and does not schedule a redundant write after a revert", () => {
    const base = sent();
    const queued = { ...base, orthoCoreCase: { ...base.orthoCoreCase, optional: undefined } };
    const confirmed = { ...base, ...stamp, orthoCoreCase: {
      diagnosis: { ...base.orthoCoreCase.diagnosis },
      analyses: base.orthoCoreCase.analyses,
      media: base.orthoCoreCase.media,
      chiefComplaintPatientWords: base.orthoCoreCase.chiefComplaintPatientWords,
    } };
    expect(rebaseQueuedOrthoWorkspace(base, queued, confirmed)).toBe(confirmed);
  });
});
