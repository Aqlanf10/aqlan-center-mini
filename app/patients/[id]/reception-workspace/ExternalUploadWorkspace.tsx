"use client";

import { useCallback, useRef, useState, type DragEvent, type FormEvent } from "react";
import { btnSecondary, btnNavy, panel } from "./styles";

const DOC_KIND_LABEL: Record<string, string> = {
  xray: "أشعة خارجية",
  report: "تقرير خارجي",
  other: "مستند آخر",
};

/* ─────────────────────────── مساحة رفع المستندات الخارجية ─────────────────────────── */

interface UploadedSessionReceipt {
  id: string;
  fileName: string;
  kind: string;
  title: string;
  uploadedAt: string;
}

export function ExternalUploadWorkspace({ id, onForbidden }: { id: number; onForbidden?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [kind, setKind] = useState<"xray" | "report" | "other">("xray");
  const [title, setTitle] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [notice, setNotice] = useState("");
  const [isError, setIsError] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const [receipts, setReceipts] = useState<UploadedSessionReceipt[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const performUpload = useCallback(
    async (fileToUpload: File) => {
      if (busy) return;
      setBusy(true);
      setNotice("");
      setIsError(false);
      setNetworkError(false);
      const fd = new FormData();
      fd.set("kind", kind);
      fd.set("file", fileToUpload);
      const cleanTitle = title.trim();
      if (cleanTitle) fd.set("title", cleanTitle);
      try {
        const response = await fetch(`/api/patients/${id}/documents`, { method: "POST", body: fd });
        if (!response.ok) {
          if (response.status === 403) onForbidden?.();
          const body = await response.json().catch(() => null);
          setIsError(true);
          setNotice(typeof body?.message === "string" ? body.message : "تعذّر رفع المستند.");
          return;
        }
        setReceipts((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            fileName: fileToUpload.name,
            kind,
            title: cleanTitle,
            uploadedAt: new Date().toLocaleTimeString("ar-YE-u-nu-latn", { hour: "2-digit", minute: "2-digit" }),
          },
          ...prev,
        ]);
        setSelectedFile(null);
        setTitle("");
        if (fileInputRef.current) fileInputRef.current.value = "";
        setIsError(false);
        setNotice("رُفع المستند إلى ملف المريض.");
      } catch {
        setIsError(true);
        setNetworkError(true);
        setNotice("تعذّر الاتصال بالخادم أثناء الرفع. يمكنك إعادة المحاولة.");
      } finally {
        setBusy(false);
      }
    },
    [busy, id, kind, onForbidden, title],
  );

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile) {
      setIsError(true);
      setNotice("اختر ملفًا أو اسحبه إلى المنطقة المخصصة أولًا.");
      return;
    }
    void performUpload(selectedFile);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      setSelectedFile(file);
      setNotice("");
      setIsError(false);
      setNetworkError(false);
    }
  }

  return (
    <div id="reception-external-upload" className="space-y-4">
      <div className="rounded-2xl border border-info-300 bg-info-50 p-3.5 text-xs text-info-900">
        <p className="font-black">🔒 سياسة الخصوصية والصلاحيات للمستندات والأشعة</p>
        <p className="mt-1 leading-relaxed text-info-900/90">
          يمكن لموظف الاستقبال رفع الأشعة والتقارير الخارجية لحفظها في ملف المريض ليطّلع عليها الطبيب المعالج.
          معاينة أو تنزيل الصور والأشعة السريرية تتطلب صلاحية عرض سريرية مستقلة غير ممنوحة لشاشة الاستقبال.
        </p>
      </div>

      <form className={panel} onSubmit={handleSubmit}>
        <div className="border-b border-slate-100 pb-2.5">
          <h2 className="text-sm font-black text-navy-900">🗂️ رفع مستند أو أشعة خارجية</h2>
          <p className="text-xs text-slate-500">
            الصيغ المدعومة: JPG، PNG، WebP، HEIC، TIFF، PDF — متوافق مع الكاميرا في الجوال.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-xs font-bold text-slate-700">
            <span>تصنيف الملف</span>
            <select
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as "xray" | "report" | "other")}
              disabled={busy}
              className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            >
              <option value="xray">أشعة خارجية</option>
              <option value="report">تقرير طبي خارجي</option>
              <option value="other">مستند إداري / آخر</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs font-bold text-slate-700">
            <span>وصف مختصر (اختياري)</span>
            <input
              type="text"
              name="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              disabled={busy}
              placeholder="مثال: بانوراما خارجية قبل التقويم"
              className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            />
          </label>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-center transition-colors ${
            dragging
              ? "border-accent-500 bg-accent-50"
              : selectedFile
                ? "border-success-300 bg-success-50/50"
                : "border-slate-300 bg-canvas/60 hover:border-navy-400"
          }`}
        >
          <p className="text-xs font-black text-navy-900">
            {selectedFile ? `الملف المختار: ${selectedFile.name}` : "اسحب الملف وأفلته هنا، أو اختر ملفًا من الجهاز"}
          </p>
          <p className="text-[11px] text-slate-500">
            {selectedFile
              ? `${Math.max(1, Math.round(selectedFile.size / 1024))} كيلوبايت`
              : "يدعم صور الأشعة، الكاميرا على الهاتف، وملفات PDF"}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            name="file"
            accept=".jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,.avif,.heic,.heif,.pdf,image/*,application/pdf"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              setSelectedFile(file);
              setNotice("");
              setIsError(false);
              setNetworkError(false);
            }}
            className="mt-1 block max-w-full text-xs text-slate-700 file:me-2 file:rounded-lg file:border-0 file:bg-navy-800 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-white hover:file:bg-navy-900"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={btnNavy} disabled={busy || !selectedFile}>
            {busy ? "جارٍ الرفع…" : "رفع المستند"}
          </button>
          {networkError && selectedFile && !busy && (
            <button type="button" className={btnSecondary} onClick={() => void performUpload(selectedFile)}>
              تعذّر الاتصال — إعادة المحاولة
            </button>
          )}
          {notice && (
            <p
              role="status"
              className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                isError ? "bg-danger-50 text-danger-900" : "bg-success-50 text-success-900"
              }`}
            >
              {notice}
            </p>
          )}
        </div>
      </form>

      {receipts.length > 0 && (
        <section className={panel} aria-label="إيصالات الرفع في هذه الجلسة">
          <h3 className="text-xs font-black text-navy-900">✓ الملفات المرفوعة خلال هذه الجلسة ({receipts.length})</h3>
          <ul className="divide-y divide-slate-100 text-xs">
            {receipts.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate font-bold text-navy-900">{item.fileName}</p>
                  {item.title && <p className="text-[11px] text-slate-500">{item.title}</p>}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="rounded-md border border-navy-200 bg-navy-50 px-2 py-0.5 font-bold text-navy-800">
                    {DOC_KIND_LABEL[item.kind] ?? item.kind}
                  </span>
                  <span className="text-slate-500">{item.uploadedAt}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
