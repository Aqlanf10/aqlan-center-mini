import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AdjustmentPhotoCapturePanel,
  type AdjustmentMediaRecord,
  type StagedAdjustmentPhoto,
} from "@/components/ortho/orthocore/components/AdjustmentPhotoCapturePanel";
import {
  AdjustmentCompareModal,
  type ComparableSession,
} from "@/components/ortho/orthocore/components/AdjustmentCompareModal";

const baseMedia = (overrides: Partial<AdjustmentMediaRecord> = {}): AdjustmentMediaRecord => ({
  id: "doc-101",
  title: "صورة أمامية",
  mediaKind: "photo",
  stage: "T1",
  viewType: "intraoral_frontal",
  captureDate: "2026-12-10",
  uploadDate: "2026-12-10",
  source: "chairside_adjustment",
  notes: "تحسّن الإطباق الأمامي",
  originalUrl: "/api/documents/101",
  calibration: { isCalibrated: false, pixelsPerMm: null, source: "uncalibrated", unit: "mm" },
  editorState: {
    rotationDeg: 0,
    tiltDeg: 0,
    brightness: 100,
    contrast: 100,
    anonymizeBar: { enabled: false, yPct: 24, hPct: 10 },
    annotations: [],
  },
  sessionId: "adj-1",
  capturePhase: "after_procedure",
  capturedAt: "2026-12-10T10:30:00.000Z",
  capturedByName: "د. تجريبي",
  ...overrides,
});

const baseSession = (overrides: Partial<ComparableSession> = {}): ComparableSession => ({
  id: "adj-1",
  visitNumber: 1,
  date: "2026-12-10",
  clinician: "د. تجريبي",
  progressNotes: "",
  proceduresDone: "",
  archwireUpper: "0.016 NiTi",
  archwireLower: "0.014 NiTi",
  alignerStage: "",
  activationDetails: "",
  elasticsInstructed: "",
  symptomsOrBreakages: "",
  changesFromPrevious: "",
  nextVisitPlan: "",
  suggestedNextDate: "",
  photoIds: ["doc-101"],
  performingDoctor: "د. تجريبي",
  visitId: 77,
  ...overrides,
});

describe("AdjustmentPhotoCapturePanel UI", () => {
  const dummyDraft = vi.fn(async () => ({ adjustmentId: 1, visitId: 77, performingDoctor: "د. تجريبي" }));

  it("renders nothing when employee lacks both capture and upload permissions", () => {
    const html = renderToStaticMarkup(
      <AdjustmentPhotoCapturePanel
        patientId="10"
        stage="T1"
        lang="ar"
        actorName="موظف تجريبي"
        ensureDraftAdjustment={dummyDraft}
        canCapture={false}
        canUpload={false}
        canEditPhoto={false}
        stagedPhotos={[]}
        onChangeStaged={() => {}}
      />,
    );
    expect(html).toBe("");
  });

  it("renders phase buttons, clinical view selector, draft badge, and staged photo statuses", () => {
    const staged: StagedAdjustmentPhoto[] = [
      {
        localId: "l1",
        clientUploadKey: "k1",
        file: new File([new Uint8Array([1, 2, 3])], "a.jpg", { type: "image/jpeg" }),
        previewUrl: "blob:synthetic-1",
        capturePhase: "before_procedure",
        viewType: "intraoral_frontal",
        notes: "قبل الشدّ",
        capturedAt: "2026-12-20T09:00:00.000Z",
        status: "uploaded",
        adjustmentId: 5,
        documentId: 201,
        visitId: 88,
        mediaRecord: baseMedia({ id: "doc-201" }),
      },
      {
        localId: "l2",
        clientUploadKey: "k2",
        file: new File([new Uint8Array([1, 2, 3])], "b.jpg", { type: "image/jpeg" }),
        previewUrl: "blob:synthetic-2",
        capturePhase: "after_procedure",
        viewType: "overjet_view",
        notes: "",
        capturedAt: "2026-12-20T09:15:00.000Z",
        status: "failed",
        errorMsg: "انقطع الاتصال",
      },
    ];
    const html = renderToStaticMarkup(
      <AdjustmentPhotoCapturePanel
        patientId="10"
        stage="T1"
        lang="ar"
        actorName="د. تجريبي"
        draftAdjustmentId={5}
        ensureDraftAdjustment={dummyDraft}
        canCapture={true}
        canUpload={true}
        canEditPhoto={true}
        stagedPhotos={staged}
        onChangeStaged={() => {}}
        onOpenEditor={() => {}}
      />,
    );
    expect(html).toContain("مسودة شدّة #5");
    expect(html).toContain("قبل الإجراء");
    expect(html).toContain("أثناء الإجراء");
    expect(html).toContain("بعد الإجراء");
    expect(html).toContain("مؤكدة في الخادم");
    expect(html).toContain("انقطع الاتصال");
    expect(html).toContain("إعادة محاولة كل الصور الفاشلة");
    expect(html).toContain("Visit #88");
  });
});

describe("AdjustmentCompareModal UI", () => {
  it("renders nothing when closed and renders side-by-side sessions with view/phase tags when open", () => {
    const closed = renderToStaticMarkup(
      <AdjustmentCompareModal open={false} sessions={[]} media={[]} lang="ar" onClose={() => {}} />,
    );
    expect(closed).toBe("");

    const s1 = baseSession({ id: "adj-1", visitNumber: 1, date: "2026-11-01", photoIds: ["doc-101"] });
    const s2 = baseSession({
      id: "adj-2",
      visitNumber: 2,
      date: "2026-12-10",
      archwireUpper: "0.017x0.025 SS",
      photoIds: ["doc-102"],
    });
    const media = [
      baseMedia({ id: "doc-101", sessionId: "adj-1", capturePhase: "before_procedure" }),
      baseMedia({
        id: "doc-102",
        sessionId: "adj-2",
        originalUrl: "/api/documents/102",
        capturePhase: "after_procedure",
        notes: "تقدّم إغلاق الفراغ",
      }),
    ];
    const html = renderToStaticMarkup(
      <AdjustmentCompareModal
        open={true}
        sessions={[s1, s2]}
        media={media}
        initialLeftSessionId="adj-1"
        lang="ar"
        onClose={() => {}}
      />,
    );
    expect(html).toContain("مقارنة صور الشدّات بين جلستين");
    expect(html).toContain("0.016 NiTi");
    expect(html).toContain("0.017x0.025 SS");
    expect(html).toContain("قبل الإجراء");
    expect(html).toContain("بعد الإجراء");
    expect(html).toContain("تقدّم إغلاق الفراغ");
    expect(html).toContain("Visit #77");
  });
});
