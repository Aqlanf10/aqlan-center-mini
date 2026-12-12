import { describe, expect, it } from "vitest";
import { clinicalWorkspaceAccess } from "@/lib/ortho-privacy";
import { filterWorkspaceByPrivacy } from "@/lib/ortho-workspace-store";
import { createDefaultOrthoWorkspace, type OrthoWorkspaceRecord } from "@/lib/ortho-workspace-types";
import {
  applyOrthoCoreCaseToWorkspace,
  buildOrthoCorePatientCase,
} from "@/components/ortho/orthocore/utils/caseAdapter";

function open(record: OrthoWorkspaceRecord, status = "active") {
  return buildOrthoCorePatientCase({
    patientId: 7,
    patientName: "Synthetic Patient",
    patientCode: "",
    record,
    liveCase: { id: 11, status },
  });
}

describe("clinical case projections", () => {
  it("saves a complaint without recording a treatment, examination or retention delivery", () => {
    const record = createDefaultOrthoWorkspace(7, 11);
    record.retention.debondDate = "2026-10-14";
    record.updatedAt = "2026-10-15T10:00:00Z";
    record.updatedBy = "Synthetic Editor";
    const displayed = open(record);
    expect(displayed.treatmentPlan.mechanotherapy.applianceType).toBeUndefined();
    expect(displayed.treatmentPlan.mechanotherapy).toMatchObject({ bracketSlot: "", wireSequence: [] });
    expect(displayed.clinicalExam).toMatchObject({ examDate: "", examiner: "" });
    expect(displayed.retention).toMatchObject({ debondDate: "2026-10-14", deliveryDate: "" });

    const saved = applyOrthoCoreCaseToWorkspace(record, { ...displayed, chiefComplaintPatientWords: "Synthetic complaint" }, displayed);
    expect(saved.orthoCoreCase).toEqual({ chiefComplaintPatientWords: "Synthetic complaint" });
    expect(saved.questionnaire.chiefComplaint).toBe("Synthetic complaint");
    for (const key of ["clinicalExam", "treatmentPlan", "retention", "diagnosisSummary", "approvedAnalyses"] as const) {
      expect(saved[key]).toBe(record[key]);
    }
    const reopened = open(saved);
    expect(reopened.treatmentPlan.mechanotherapy.wireSequence).toEqual([]);
    const cleared = applyOrthoCoreCaseToWorkspace(saved, { ...reopened, chiefComplaintPatientWords: "" }, reopened);
    expect(cleared.questionnaire.chiefComplaint).toBe("");
    expect(open(cleared).chiefComplaintPatientWords).toBe("");
  });

  it("retains previously recorded appliance, wires, delivery and unprojected media on unrelated edits", () => {
    const record = createDefaultOrthoWorkspace(7, 11);
    const displayed = open(record);
    const treatmentPlan = {
      ...displayed.treatmentPlan,
      mechanotherapy: { ...displayed.treatmentPlan.mechanotherapy, applianceType: "fixed_self_ligating", bracketSlot: "0.018", wireSequence: ["Recorded wire"] },
    };
    const retention = { ...displayed.retention, deliveryDate: "2026-10-20" };
    const media = [{ id: "doc-23", editorState: { cropRatio: "1:1" } }];
    record.orthoCoreCase = { treatmentPlan, retention, media, legacyExtension: "preserve" };
    const reopened = open(record);
    expect(reopened.media).toEqual([]);
    const saved = applyOrthoCoreCaseToWorkspace(record, { ...reopened, chiefComplaintPatientWords: "Edited" }, reopened);
    expect(saved.orthoCoreCase).toEqual({ ...record.orthoCoreCase, chiefComplaintPatientWords: "Edited" });
    expect(open(saved).treatmentPlan).toEqual(treatmentPlan);
    expect(open(saved).retention.deliveryDate).toBe("2026-10-20");
  });

  it.each([
    ["active", "active_treatment"], ["retention", "retention"], ["completed", "completed"], ["discontinued", "discontinued"],
  ])("reflects native %s even when a previous snapshot had a different stage", (status, expectedStage) => {
    const record = createDefaultOrthoWorkspace(7, 11);
    record.orthoCoreCase = { stage: "planning" };
    expect(open(record, status).stage).toBe(expectedStage);
  });
});

describe("unified analysis privacy", () => {
  it("projects each modality with its own section grant, not any measurement grant", () => {
    const record = createDefaultOrthoWorkspace(7, 11);
    const analyses = ["cephalometric", "mixed_dentition", "cast_bolton", "photo_analysis", "model3d_mesh", "cbct_3d", "unknown"]
      .map(analysisType => ({ id: analysisType, analysisType }));
    record.orthoCoreCase = { analyses, cephAnalyses: [{ id: "prior" }] };
    const access = clinicalWorkspaceAccess("doctor", {
      canEditPatient: true, canViewXrays: true, canUploadXrays: false, canViewPlans: true, canEditPlans: false,
    });
    access.sections.media = false;
    access.sections.ceph = false;
    access.sections.measurements = true;
    expect(filterWorkspaceByPrivacy(record, access).filtered.orthoCoreCase).toMatchObject({
      analyses: [analyses[1], analyses[2]], cephAnalyses: [],
    });
    access.sections.measurements = false;
    access.sections.ceph = true;
    expect(filterWorkspaceByPrivacy(record, access).filtered.orthoCoreCase).toMatchObject({
      analyses: [analyses[0]], cephAnalyses: [{ id: "prior" }],
    });
    access.permissions["photos.view"] = false;
    expect(filterWorkspaceByPrivacy(record, access).filtered.orthoCoreCase).toMatchObject({
      analyses: [], cephAnalyses: [],
    });
    expect(record.orthoCoreCase).toEqual({ analyses, cephAnalyses: [{ id: "prior" }] });
  });
});
