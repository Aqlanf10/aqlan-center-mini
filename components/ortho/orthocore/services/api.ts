"use client";
import { clinicDateString } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";

export interface OrthoMediaScope {
  patientId: number;
  orthoCaseId: number | null;
}

export const api = {
  async uploadFile(
    scope: OrthoMediaScope,
    file: File,
    opts?: {
      title?: string;
      kind?: string;
      takenOn?: string;
      photoStage?: string;
      photoView?: string;
      note?: string;
      parentDocumentId?: number;
    },
  ): Promise<{ url: string; fileName: string; mimeType: string; sizeBytes: number; docId?: number }> {
    const { patientId, orthoCaseId } = scope;
    if (!Number.isSafeInteger(patientId) || patientId <= 0 || (orthoCaseId !== null && (!Number.isSafeInteger(orthoCaseId) || orthoCaseId <= 0))) {
      throw new Error("معرّف ملف المريض أو حالة التقويم غير صالح.");
    }
    const form = new FormData();
    form.set("file", file);
    const lower = file.name.toLowerCase();
    const inferredKind =
      opts?.kind ??
      (lower.endsWith(".dcm") || lower.includes("ceph") || lower.includes("opg")
        ? "xray"
        : lower.endsWith(".stl") || lower.endsWith(".obj") || lower.endsWith(".pdf")
          ? "other"
          : "photo");
    const stageMap: Record<string, string> = {
      T0: "initial",
      T1: "progress",
      T2: "debond",
      T3: "retention",
      initial: "initial",
      progress: "progress",
      debond: "debond",
      retention: "retention",
    };
    const effectiveTakenOn =
      opts?.takenOn && /^\d{4}-\d{2}-\d{2}$/.test(opts.takenOn)
        ? opts.takenOn
        : clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
    form.set("kind", inferredKind);
    form.set("title", opts?.title || file.name);
    form.set("takenOn", effectiveTakenOn);
    if (orthoCaseId !== null) form.set("orthoCaseId", String(orthoCaseId));
    if (opts?.photoStage) form.set("photoStage", stageMap[opts.photoStage] ?? opts.photoStage);
    if (opts?.photoView) form.set("photoView", opts.photoView);
    if (opts?.note) form.set("note", opts.note);
    if (opts?.parentDocumentId) form.set("parentDocumentId", String(opts.parentDocumentId));

    const res = await fetch(`/api/patients/${patientId}/documents`, {
      method: "POST",
      body: form,
    });
    const payload = (await res.json().catch(() => null)) as { id?: number; ok?: boolean; mimeType?: string; message?: string } | null;
    if (!res.ok) {
      throw new Error(payload?.message || "تعذّر رفع الملف عبر خادم المركز المصادَق عليه.");
    }
    if (!payload?.id && payload?.ok === true) {
      return {
        url: "",
        fileName: "",
        mimeType: payload.mimeType || file.type || "application/octet-stream",
        sizeBytes: file.size,
      };
    }
    if (!payload?.id) {
      throw new Error(payload?.message || "تعذّر رفع الملف عبر خادم المركز المصادَق عليه.");
    }
    return {
      url: `/api/documents/${payload.id}`,
      fileName: file.name,
      mimeType: payload.mimeType || file.type || "application/octet-stream",
      sizeBytes: file.size,
      docId: payload.id,
    };
  },

  async saveDerivedImage(
    scope: OrthoMediaScope,
    canvas: HTMLCanvasElement,
    baseName: string,
    originalUrl: string,
  ): Promise<{ url: string; fileName: string; mimeType: string; sizeBytes: number; docId?: number }> {
    const match = /^\/api\/documents\/([1-9][0-9]*)$/.exec(originalUrl);
    const parentDocumentId = match && Number(match[1]);
    if (!parentDocumentId || !Number.isSafeInteger(parentDocumentId)) throw new Error("لم يتم تحديد المستند الأصلي لهذه الصورة.");
    const safeName = `${baseName.replace(/[^\w\u0600-\u06FF-]+/g, "_")}_derived.jpg`;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(result => result ? resolve(result) : reject(new Error("تعذّر تجهيز نسخة الصورة.")), "image/jpeg", 0.92);
    });
    const file = new File([blob], safeName, { type: blob.type });
    return this.uploadFile(scope, file, {
      parentDocumentId,
      title: `${baseName} (نسخة مشتقة)`,
      kind: "photo",
      note: "[نسخة مشتقة] تم الحفظ دون تعديل الأصل التشريحي.",
    });
  },
};
