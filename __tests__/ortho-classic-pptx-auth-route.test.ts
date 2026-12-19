import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  evaluateOrthoPermission: vi.fn(),
  getPatient: vi.fn(),
  getSettingsSafe: vi.fn(),
  listPatientOrthoCases: vi.fn(),
  loadOrthoWorkspaceRecord: vi.fn(),
  filterWorkspaceByPrivacy: vi.fn(),
  listPatientDocuments: vi.fn(),
  insertAuditRow: vi.fn(),
  getPool: vi.fn(() => ({})),
}));

vi.mock("@/lib/session", () => ({
  requireSession: mocks.requireSession,
}));

vi.mock("@/lib/ortho-privacy-server", () => ({
  evaluateOrthoPermission: mocks.evaluateOrthoPermission,
  NO_STORE_HEADERS: { "Cache-Control": "no-store" },
  orthoForbiddenResponse: (message = "غير مصرّح.") =>
    new Response(JSON.stringify({ message }), { status: 403, headers: { "Content-Type": "application/json" } }),
}));

vi.mock("@/lib/ortho-workspace-store", () => ({
  loadOrthoWorkspaceRecord: mocks.loadOrthoWorkspaceRecord,
  filterWorkspaceByPrivacy: mocks.filterWorkspaceByPrivacy,
}));

vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  getDocumentForDownload: vi.fn(),
  getPatient: mocks.getPatient,
  getSettingsSafe: mocks.getSettingsSafe,
  listPatientDocuments: mocks.listPatientDocuments,
  listPatientOrthoCases: mocks.listPatientOrthoCases,
  getPool: mocks.getPool,
  insertAuditRow: mocks.insertAuditRow,
}));

import { POST } from "@/app/api/ortho/presentation/[patientId]/route";

function makeReq(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/ortho/presentation/9001", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/ortho/presentation/[patientId] (classic_pptx_authorize)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPatient.mockResolvedValue({
      id: 9001,
      fullName: "مريض اصطناعي",
      patientNumber: "SYN-9001",
      birthDate: "2008-05-10",
      gender: "female",
    });
    mocks.getSettingsSafe.mockResolvedValue({ "clinic.name": "مركز عقلان التجريبي" });
    mocks.listPatientOrthoCases.mockResolvedValue([
      { id: 12, status: "active", responsibleDoctorName: "د. اختبار", adjustments: [] },
    ]);
    mocks.loadOrthoWorkspaceRecord.mockResolvedValue({ revision: 3, orthoCoreCase: { media: [] } });
    mocks.filterWorkspaceByPrivacy.mockImplementation((raw: unknown) => ({ filtered: raw }));
    mocks.listPatientDocuments.mockResolvedValue([
      { id: 101, orthoCaseId: 12, isImage: true, removedAt: null },
      { id: 202, orthoCaseId: 99, isImage: true, removedAt: null },
    ]);
    mocks.insertAuditRow.mockResolvedValue(undefined);
  });

  it("rejects unauthorized roles (receptionist) with 403 and writes no audit row", async () => {
    mocks.requireSession.mockResolvedValue({ id: 5, username: "recep", role: "receptionist" });
    const res = await POST(
      makeReq({ format: "classic_pptx_authorize", orthoCaseId: 12 }),
      { params: Promise.resolve({ patientId: "9001" }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.insertAuditRow).not.toHaveBeenCalled();
  });

  it("rejects doctor when evaluateOrthoPermission denies presentation.create with 403", async () => {
    mocks.requireSession.mockResolvedValue({ id: 7, username: "dr1", role: "doctor" });
    mocks.evaluateOrthoPermission.mockResolvedValue({ allowed: false, reason: "denied" });
    const res = await POST(
      makeReq({ format: "classic_pptx_authorize", orthoCaseId: 12 }),
      { params: Promise.resolve({ patientId: "9001" }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.insertAuditRow).not.toHaveBeenCalled();
  });

  it("authorizes doctor/admin, scopes allowedMediaIds to active case, and writes audit row", async () => {
    mocks.requireSession.mockResolvedValue({ id: 7, username: "dr1", role: "doctor" });
    mocks.evaluateOrthoPermission.mockResolvedValue({
      allowed: true,
      access: {
        sections: { media: true, sessions: true, reports: true },
        permissions: { "presentation.create": true, "reports.export": true, "photos.view": true },
        fields: { previousPhotos: true, identityFields: true, clinicalNotes: true, internalNotes: false },
      },
    });

    const res = await POST(
      makeReq({
        format: "classic_pptx_authorize",
        orthoCaseId: 12,
        expectedRevision: 3,
        approvedOnly: false,
        excludeInternalNotes: true,
        anonymize: false,
        selectedSlideIds: ["cover", "ceph_analysis"],
        selectedMediaIds: ["doc-101", "doc-202"],
      }),
      { params: Promise.resolve({ patientId: "9001" }) },
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.authorized).toBe(true);
    expect(json.allowedMediaIds).toEqual(["doc-101"]);
    expect(json.clinicSettings?.clinicNameAr).toBe("مركز عقلان التجريبي");
    expect(mocks.insertAuditRow).toHaveBeenCalledTimes(1);
    expect(mocks.insertAuditRow.mock.calls[0][1]).toMatchObject({
      action: "ortho.presentation_export",
      entity: "patient",
      entityId: "9001",
      details: expect.objectContaining({
        الصيغة: "classic_conference_pptx",
        عدد_الصور_المصرحة: 1,
      }),
      actor: "dr1",
      actorRole: "doctor",
    });
  });

  it("blocks anonymized exports from returning any media IDs", async () => {
    mocks.requireSession.mockResolvedValue({ id: 1, username: "admin1", role: "admin" });
    mocks.evaluateOrthoPermission.mockResolvedValue({
      allowed: true,
      access: {
        sections: { media: true, sessions: true, reports: true },
        permissions: { "presentation.create": true, "reports.export": true, "photos.view": true },
        fields: { previousPhotos: true, identityFields: true, clinicalNotes: true, internalNotes: true },
      },
    });

    const res = await POST(
      makeReq({
        format: "classic_pptx_authorize",
        orthoCaseId: 12,
        anonymize: true,
        selectedMediaIds: ["doc-101"],
      }),
      { params: Promise.resolve({ patientId: "9001" }) },
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.allowedMediaIds).toEqual([]);
    expect(mocks.insertAuditRow).toHaveBeenCalledTimes(1);
    expect(mocks.insertAuditRow.mock.calls[0][1].details).toMatchObject({
      الصيغة: "classic_conference_pptx",
      إخفاء_الهوية: true,
      عدد_الصور_المصرحة: 0,
    });
  });
});
