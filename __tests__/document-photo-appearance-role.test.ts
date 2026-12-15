import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getDocumentForDownload: vi.fn(),
  getDocumentAppearance: vi.fn(),
  saveDocumentAppearance: vi.fn(),
  canAccessPatient: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/db", () => ({
  getDocumentForDownload: mocks.getDocumentForDownload,
  getDocumentAppearance: mocks.getDocumentAppearance,
  saveDocumentAppearance: mocks.saveDocumentAppearance,
}));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.canAccessPatient }));
import { GET, PUT } from "@/app/api/documents/[id]/appearance/route";

describe("document appearance role responses", () => {
  beforeEach(() => vi.resetAllMocks());
  const url = "http://localhost/api/documents/12/appearance";
  const context = { params: Promise.resolve({ id: "12" }) };

  it.each([["anonymous", null, 401], ["reception", { role: "reception" }, 403],
    ["cashier", { role: "cashier" }, 403]] as const)(
    "refuses %s before retrieving a document or writing its appearance", async (_, session, status) => {
      mocks.requireSession.mockResolvedValue(session);
      const read = await GET(new Request(url), context);
      const write = await PUT(new Request(url, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: 0, state: null }),
      }), context);
      for (const response of [read, write]) {
        expect(response.status).toBe(status);
        expect(response.headers.get("Cache-Control")).toBe("private, no-store");
        expect((await response.json()).message).toMatch(/[\u0600-\u06ff]/);
      }
      expect(mocks.getDocumentForDownload).not.toHaveBeenCalled();
      expect(mocks.canAccessPatient).not.toHaveBeenCalled();
      expect(mocks.getDocumentAppearance).not.toHaveBeenCalled();
      expect(mocks.saveDocumentAppearance).not.toHaveBeenCalled();
    },
  );

  it.each([[400, "{"], [413, "x".repeat(64 * 1024 + 1)]] as const)(
    "keeps rejected authenticated writes private and non-cacheable (status %i)", async (status, body) => {
      mocks.requireSession.mockResolvedValue({ role: "doctor" });
      mocks.getDocumentForDownload.mockResolvedValue({
        document: { id: 12, patientId: 42, isImage: true, mimeType: "image/png", removedAt: null },
      });
      mocks.canAccessPatient.mockResolvedValue(true);
      const response = await PUT(new Request(url, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body,
      }), context);
      expect(response.status).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(mocks.saveDocumentAppearance).not.toHaveBeenCalled();
    },
  );

  it("keeps not-found handling for an eligible role", async () => {
    mocks.requireSession.mockResolvedValue({ role: "doctor" });
    mocks.getDocumentForDownload.mockResolvedValue(null);
    expect((await GET(new Request(url), context)).status).toBe(404);
    expect(mocks.getDocumentForDownload).toHaveBeenCalledWith(12);
    expect(mocks.getDocumentAppearance).not.toHaveBeenCalled();
  });
});
