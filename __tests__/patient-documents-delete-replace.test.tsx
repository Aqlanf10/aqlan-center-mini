import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Patient } from "@/lib/patient";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: new Map<number, readonly unknown[] | undefined>(),
  pendingEffects: [] as Array<() => void>,
  session: { role: "admin" } as { role: string; permissions?: Record<string, boolean> },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    const owner = hooks.values;
    return [
      owner[index],
      (value: unknown) => {
        owner[index] = typeof value === "function" ? (value as (prev: unknown) => unknown)(owner[index]) : value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useCallback: (callback: unknown, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const prev = hooks.values[index] as { callback: unknown; deps?: readonly unknown[] } | undefined;
    const same =
      prev !== undefined &&
      prev.deps !== undefined &&
      deps !== undefined &&
      prev.deps.length === deps.length &&
      prev.deps.every((item, idx) => Object.is(item, deps[idx]));
    if (same) return prev.callback;
    hooks.values[index] = { callback, deps };
    return callback;
  },
  useEffect: (callback: () => void, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.effects.get(index);
    const same =
      previous !== undefined &&
      deps !== undefined &&
      previous.length === deps.length &&
      previous.every((item, idx) => Object.is(item, deps[idx]));
    if (!same) {
      hooks.effects.set(index, deps);
      hooks.pendingEffects.push(callback);
    }
  },
}));

vi.mock("../components/SessionProvider", () => ({ useSession: () => hooks.session }));
vi.mock("../components/ConsentModal", () => ({ ConsentModal: () => null }));
vi.mock("../components/BeforeAfterSlider", () => ({ BeforeAfterSlider: () => null }));
vi.mock("../components/ortho/orthocore/components/SavedPhotoAppearance", () => ({ SavedPhotoAppearance: () => null }));
vi.mock("../components/ortho/orthocore/components/PhotoEditorModal", () => ({ PhotoEditorModal: () => null }));

import { PatientDocuments } from "../components/PatientDocuments";

type Node = ReactElement<Record<string, unknown>>;

const flattenNodes = (node: ReactNode): Node[] =>
  Array.isArray(node)
    ? node.flatMap(flattenNodes)
    : node && typeof node === "object" && "props" in node
      ? [node as Node, ...flattenNodes((node as Node).props.children as ReactNode)]
      : [];

const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && "props" in node) return textOf((node as Node).props.children as ReactNode);
  return "";
};

interface TestDoc {
  id: number;
  visitId: number | null;
  kind: "xray" | "photo" | "consent" | "report" | "other";
  title: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  note: string | null;
  takenOn: string | null;
  uploadedBy: string;
  uploadedAt: string;
  removedAt: string | null;
  removedBy: string | null;
  removedNote: string | null;
  orthoCaseId: number | null;
  adjustmentId: number | null;
  photoStage: string | null;
  photoView: string | null;
}

const samplePhotoDoc: TestDoc = {
  id: 42,
  visitId: null,
  kind: "photo",
  title: "صورة ابتسامة قبل العلاج",
  mimeType: "image/jpeg",
  sizeBytes: 120_000,
  isImage: true,
  note: null,
  takenOn: "2026-10-15",
  uploadedBy: "admin",
  uploadedAt: "2026-10-15T10:00:00Z",
  removedAt: null,
  removedBy: null,
  removedNote: null,
  orthoCaseId: 5,
  adjustmentId: null,
  photoStage: "initial",
  photoView: "smile",
};

const sampleXrayDoc: TestDoc = {
  id: 43,
  visitId: null,
  kind: "xray",
  title: "بانورامي علوي",
  mimeType: "image/png",
  sizeBytes: 250_000,
  isImage: true,
  note: null,
  takenOn: "2026-10-16",
  uploadedBy: "admin",
  uploadedAt: "2026-10-16T10:00:00Z",
  removedAt: null,
  removedBy: null,
  removedNote: null,
  orthoCaseId: null,
  adjustmentId: null,
  photoStage: null,
  photoView: null,
};

const fetchMock = vi.fn();

const renderDocs = (props: Parameters<typeof PatientDocuments>[0]) => {
  hooks.cursor = 0;
  let tree = PatientDocuments(props);
  if (typeof tree.type === "function") {
    const inner = tree.type as (p: typeof tree.props) => typeof tree;
    tree = inner(tree.props);
  }
  const effects = hooks.pendingEffects.splice(0);
  for (const run of effects) run();
  return flattenNodes(tree);
};

const byTestId = (all: Node[], id: string) => all.find((n) => n.props["data-testid"] === id);

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
  hooks.effects.clear();
  hooks.pendingEffects = [];
  hooks.session = { role: "admin" };
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PatientDocuments — Delete (Hide) & Replace modals", () => {
  it("hides delete and replace buttons from non-admin users and shows them to admins", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ documents: [samplePhotoDoc], storageReady: true }),
    });

    hooks.session = { role: "doctor", permissions: { canViewXrays: true, canUploadXrays: true } };
    renderDocs({ patientId: 11 });
    await flush();
    const doctorTree = renderDocs({ patientId: 11 });
    expect(byTestId(doctorTree, "doc-delete-btn-42")).toBeUndefined();
    expect(byTestId(doctorTree, "doc-replace-btn-42")).toBeUndefined();

    hooks.values = [];
    hooks.effects.clear();
    hooks.session = { role: "admin" };
    renderDocs({ patientId: 11 });
    await flush();
    const adminTree = renderDocs({ patientId: 11 });
    expect(byTestId(adminTree, "doc-delete-btn-42")).toBeDefined();
    expect(byTestId(adminTree, "doc-replace-btn-42")).toBeDefined();
  });

  it("requires a valid reason in the delete modal, calls DELETE /api/documents/:id, and clears active profile photo via PUT /api/patients/:id/photo", async () => {
    const updatedPatient = { id: 11, fullName: "أحمد", patientNumber: "P-11", photoDocumentId: null } as unknown as Patient;
    const onPhotoChange = vi.fn();

    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [samplePhotoDoc, sampleXrayDoc], storageReady: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => updatedPatient })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [sampleXrayDoc], storageReady: true }) });

    const props = { patientId: 11, photoDocumentId: 42, onPhotoChange };
    renderDocs(props);
    await flush();

    // Open delete modal for active profile photo (#42)
    const initialTree = renderDocs(props);
    (byTestId(initialTree, "doc-delete-btn-42")!.props.onClick as () => void)();

    let modalTree = renderDocs(props);
    const modal = byTestId(modalTree, "doc-delete-modal")!;
    expect(modal).toBeDefined();
    expect(modal.props.role).toBe("dialog");
    expect(textOf(modal)).toContain("سيتم إخفاء الصورة/المستند من القائمة النشطة مع حفظ النسخة الأصلية وسبب الإخفاء في سجل التدقيق.");
    expect(byTestId(modalTree, "doc-delete-profile-warning")).toBeDefined();
    expect(textOf(byTestId(modalTree, "doc-delete-profile-warning")!)).toContain(
      "هذه هي صورة الملف الشخصي الحالية للمريض، وسيتم إزالتها من الترويسة تلقائيًا.",
    );

    // Too-short reason is rejected client-side without issuing DELETE
    const reasonInput = byTestId(modalTree, "doc-delete-reason")!;
    (reasonInput.props.onChange as (e: unknown) => void)({ target: { value: "لا" } });
    modalTree = renderDocs(props);
    expect(byTestId(modalTree, "doc-delete-confirm")!.props.disabled).toBe(true);
    const modalForm = flattenNodes(byTestId(modalTree, "doc-delete-modal")!).find((n) => n.type === "form")!;
    await (modalForm.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only initial GET

    // Enter valid reason and confirm
    modalTree = renderDocs(props);
    (byTestId(modalTree, "doc-delete-reason")!.props.onChange as (e: unknown) => void)({
      target: { value: "صورة غير واضحة ومكررة" },
    });
    modalTree = renderDocs(props);
    expect(byTestId(modalTree, "doc-delete-confirm")!.props.disabled).toBe(false);
    const readyForm = flattenNodes(byTestId(modalTree, "doc-delete-modal")!).find((n) => n.type === "form")!;
    await (readyForm.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });

    // Verify exact call sequence: GET -> DELETE -> PUT /photo (null) -> GET reload
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const [delUrl, delOpts] = fetchMock.mock.calls[1];
    expect(delUrl).toBe("/api/documents/42");
    expect(delOpts.method).toBe("DELETE");
    expect(JSON.parse(delOpts.body)).toEqual({ note: "صورة غير واضحة ومكررة" });

    const [photoUrl, photoOpts] = fetchMock.mock.calls[2];
    expect(photoUrl).toBe("/api/patients/11/photo");
    expect(photoOpts.method).toBe("PUT");
    expect(JSON.parse(photoOpts.body)).toEqual({ documentId: null });
    expect(onPhotoChange).toHaveBeenCalledWith(updatedPatient);

    const afterTree = renderDocs(props);
    expect(byTestId(afterTree, "doc-delete-modal")).toBeUndefined();
    expect(textOf(byTestId(afterTree, "doc-status-banner")!)).toContain("تم إخفاء");
  });

  it("exposes Delete and Replace inside the full-screen preview modal and closes preview on delete", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [sampleXrayDoc], storageReady: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [], storageReady: true }) });

    const props = { patientId: 11 };
    renderDocs(props);
    await flush();

    // Open full-screen viewer by clicking card preview button
    let tree = renderDocs(props);
    const cardBtn = tree.find((n) => n.type === "button" && textOf(n).includes("بانورامي علوي"))!;
    (cardBtn.props.onClick as () => void)();

    tree = renderDocs(props);
    expect(byTestId(tree, "doc-viewer-replace-btn-43")).toBeDefined();
    const viewerDeleteBtn = byTestId(tree, "doc-viewer-delete-btn-43")!;
    expect(viewerDeleteBtn).toBeDefined();

    // Trigger delete from inside viewer
    (viewerDeleteBtn.props.onClick as () => void)();
    tree = renderDocs(props);
    (byTestId(tree, "doc-delete-reason")!.props.onChange as (e: unknown) => void)({
      target: { value: "إخفاء من العارض" },
    });
    tree = renderDocs(props);
    const form = flattenNodes(byTestId(tree, "doc-delete-modal")!).find((n) => n.type === "form")!;
    await (form.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });

    tree = renderDocs(props);
    // Both delete modal and viewer dialog closed
    expect(byTestId(tree, "doc-delete-modal")).toBeUndefined();
    expect(byTestId(tree, "doc-viewer-delete-btn-43")).toBeUndefined();
  });

  it("replace modal uploads new file FIRST preserving metadata, transfers active profile photo to new ID, then hides old doc", async () => {
    const updatedPatient = { id: 11, fullName: "أحمد", patientNumber: "P-11", photoDocumentId: 99 } as unknown as Patient;
    const onPhotoChange = vi.fn();

    fetchMock
      // 1. initial load
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [samplePhotoDoc], storageReady: true }) })
      // 2. POST replacement upload
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 99, isImage: true, title: "صورة ابتسامة محدثة" }) })
      // 3. PUT profile photo transfer to 99
      .mockResolvedValueOnce({ ok: true, json: async () => updatedPatient })
      // 4. DELETE old document 42
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
      // 5. reload list
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [{ ...samplePhotoDoc, id: 99, title: "صورة ابتسامة محدثة" }], storageReady: true }) });

    const props = { patientId: 11, photoDocumentId: 42, onPhotoChange };
    renderDocs(props);
    await flush();

    let tree = renderDocs(props);
    (byTestId(tree, "doc-replace-btn-42")!.props.onClick as () => void)();

    tree = renderDocs(props);
    expect(byTestId(tree, "doc-replace-modal")).toBeDefined();
    expect(byTestId(tree, "doc-replace-profile-note")).toBeDefined();
    expect(byTestId(tree, "doc-replace-title")!.props.value).toBe("صورة ابتسامة قبل العلاج");

    // Pick replacement file, edit title & reason
    const replacement = new File(["new-jpeg-bytes"], "smile-v2.jpg", { type: "image/jpeg" });
    (byTestId(tree, "doc-replace-file-input")!.props.onChange as (e: unknown) => void)({
      target: { files: [replacement] },
    });
    (byTestId(tree, "doc-replace-title")!.props.onChange as (e: unknown) => void)({
      target: { value: "صورة ابتسامة محدثة" },
    });
    (byTestId(tree, "doc-replace-reason")!.props.onChange as (e: unknown) => void)({
      target: { value: "إعادة التصوير بجودة أعلى" },
    });

    tree = renderDocs(props);
    const form = flattenNodes(byTestId(tree, "doc-replace-modal")!).find((n) => n.type === "form")!;
    await (form.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });

    expect(fetchMock).toHaveBeenCalledTimes(5);

    // Step 1: POST upload with preserved metadata
    const [postUrl, postOpts] = fetchMock.mock.calls[1];
    expect(postUrl).toBe("/api/patients/11/documents");
    expect(postOpts.method).toBe("POST");
    const formData = postOpts.body as FormData;
    expect((formData.get("file") as File).name).toBe("smile-v2.jpg");
    expect(formData.get("kind")).toBe("photo");
    expect(formData.get("title")).toBe("صورة ابتسامة محدثة");
    expect(formData.get("takenOn")).toBe("2026-10-15");
    expect(formData.get("orthoCaseId")).toBe("5");
    expect(formData.get("photoStage")).toBe("initial");
    expect(formData.get("photoView")).toBe("smile");

    // Step 2: Profile photo transferred to #99
    const [photoUrl, photoOpts] = fetchMock.mock.calls[2];
    expect(photoUrl).toBe("/api/patients/11/photo");
    expect(photoOpts.method).toBe("PUT");
    expect(JSON.parse(photoOpts.body)).toEqual({ documentId: 99 });
    expect(onPhotoChange).toHaveBeenCalledWith(updatedPatient);

    // Step 3: Old doc #42 hidden with audited replacement reason
    const [delUrl, delOpts] = fetchMock.mock.calls[3];
    expect(delUrl).toBe("/api/documents/42");
    expect(delOpts.method).toBe("DELETE");
    expect(JSON.parse(delOpts.body)).toEqual({ note: "استبدال بمستند أحدث (#99): إعادة التصوير بجودة أعلى" });

    // Modal closed and status banner displayed
    const afterTree = renderDocs(props);
    expect(byTestId(afterTree, "doc-replace-modal")).toBeUndefined();
    expect(textOf(byTestId(afterTree, "doc-status-banner")!)).toContain("#99");
  });

  it("leaves the old document 100% untouched if replacement upload fails", async () => {
    const onPhotoChange = vi.fn();
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [samplePhotoDoc], storageReady: true }) })
      .mockResolvedValueOnce({ ok: false, json: async () => ({ message: "صيغة الملف غير مدعومة." }) });

    const props = { patientId: 11, photoDocumentId: 42, onPhotoChange };
    renderDocs(props);
    await flush();

    let tree = renderDocs(props);
    (byTestId(tree, "doc-replace-btn-42")!.props.onClick as () => void)();
    tree = renderDocs(props);

    const badFile = new File(["bad"], "broken.png", { type: "image/png" });
    (byTestId(tree, "doc-replace-file-input")!.props.onChange as (e: unknown) => void)({
      target: { files: [badFile] },
    });
    tree = renderDocs(props);

    const form = flattenNodes(byTestId(tree, "doc-replace-modal")!).find((n) => n.type === "form")!;
    await (form.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });

    // Only GET + failed POST; NO PUT /photo and NO DELETE!
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onPhotoChange).not.toHaveBeenCalled();

    const afterTree = renderDocs(props);
    const modal = byTestId(afterTree, "doc-replace-modal")!;
    expect(modal).toBeDefined();
    expect(textOf(modal)).toContain("صيغة الملف غير مدعومة.");
  });

  it("keeps new replacement and shows amber warning if old document cannot be hidden (e.g. locked by signed adjustment)", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [sampleXrayDoc], storageReady: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 88, isImage: true }) })
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ message: "المستند مرتبط بجلسة تقويم موقّعة." }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ documents: [sampleXrayDoc, { ...sampleXrayDoc, id: 88 }], storageReady: true }) });

    const props = { patientId: 11 };
    renderDocs(props);
    await flush();

    let tree = renderDocs(props);
    (byTestId(tree, "doc-replace-btn-43")!.props.onClick as () => void)();
    tree = renderDocs(props);

    const replacement = new File(["xray-v2"], "pano-v2.png", { type: "image/png" });
    (byTestId(tree, "doc-replace-file-input")!.props.onChange as (e: unknown) => void)({
      target: { files: [replacement] },
    });
    tree = renderDocs(props);

    const form = flattenNodes(byTestId(tree, "doc-replace-modal")!).find((n) => n.type === "form")!;
    await (form.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });

    const afterTree = renderDocs(props);
    expect(byTestId(afterTree, "doc-replace-modal")).toBeUndefined();
    const warning = byTestId(afterTree, "doc-warning-banner")!;
    expect(warning).toBeDefined();
    expect(textOf(warning)).toContain("#88");
    expect(textOf(warning)).toContain("المستند مرتبط بجلسة تقويم موقّعة.");
  });
});
