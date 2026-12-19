import { describe, expect, it } from "vitest";
import { canEditDocumentRaster, presentationCopyForm } from "@/lib/document-presentation-copy";

const source = { id: 2, title: "Synthetic original", isImage: true, mimeType: "image/png",
  removedAt: null, takenOn: "2025-01-15", orthoCaseId: 17, parentDocumentId: null, photoView: "lateral_ceph" };
const bytes = new Blob(["synthetic"], {type:"image/png"});

describe("patient document presentation copy", () => {
  it("links the original and case without inheriting diagnostic tags", () => {
    const form = presentationCopyForm(bytes, source, false);
    expect(form.get("parentDocumentId")).toBe("2");
    expect(form.get("orthoCaseId")).toBe("17");
    expect(form.get("photoView")).toBe("edited_copy");
    expect(form.get("takenOn")).toBe("2025-01-15");
    expect(form.get("kind")).toBe("photo");
    for (const key of ["photoStage","visitId","adjustmentId","note","calibration"]) expect(form.has(key)).toBe(false);
  });
  it("does not carry the original title or fabricate date/case for a masked copy", () => {
    const form = presentationCopyForm(bytes, {...source, takenOn:null,orthoCaseId:null},true);
    expect(form.get("title")).toBe("نسخة عرض مع حجب العينين");
    expect(form.has("takenOn")).toBe(false);
    expect(form.has("orthoCaseId")).toBe(false);
  });
  it.each([{parentDocumentId:3},{photoView:"edited_copy"},{mimeType:"application/pdf"},{removedAt:"today"}])(
    "does not edit a non-original or unsupported source %j", patch => {
      const candidate = {...source,...patch};
      expect(canEditDocumentRaster(candidate)).toBe(false);
      expect(()=>presentationCopyForm(bytes,candidate,false)).toThrow();
    });
});
