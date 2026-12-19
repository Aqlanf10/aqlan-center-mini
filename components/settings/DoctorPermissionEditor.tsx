"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// All sections edit the same doctor revision. Coalesce concurrent reads
// for one selection, but never reuse a read started before a successful save.
export function useDoctorEditors(staffId: number | null) {
  const [notice, setNotice] = useState<{ staffId: number; revision: string } | null>(null);
  const [writing, setWriting] = useState(false);
  const pending = useRef<{ id: number | null; read: Promise<unknown> } | null>(null);
  const locked = useRef(false);
  const group = useMemo(() => {
    return {
      read() {
        if (!pending.current || pending.current.id !== staffId) {
          const read = fetch("/api/users", { cache: "no-store" }).then(async response => {
            const rows: unknown = await response.json();
            return response.ok && Array.isArray(rows) ? rows.find(row => row?.id === staffId) : null;
          }).finally(() => { if (pending.current?.read === read) pending.current = null; });
          pending.current = { id: staffId, read };
        }
        return pending.current.read;
      },
      begin() {
        if (locked.current) return false;
        locked.current = true;
        setWriting(true);
        return true;
      },
      finish(revision?: string) {
        if (revision && staffId !== null) {
          pending.current = null;
          setNotice({ staffId, revision });
        }
        locked.current = false;
        setWriting(false);
      },
    };
  }, [staffId]);
  return { group, writing, notice: notice?.staffId === staffId ? notice : null };
}

export type DoctorEditorProps = {
  staffId: number;
  editors: ReturnType<typeof useDoctorEditors>;
  onNavigationBlockedChange: (blocked: boolean) => void;
};

type Snapshot<K extends string> = { revision: string; grants: Record<K, boolean> };

export function useDoctorPermissionEditor<K extends string, V extends Snapshot<K>>(
  { staffId, editors: { group, writing, notice }, onNavigationBlockedChange }: DoctorEditorProps,
  keys: readonly K[], readView: (row: unknown, id: number) => V | null, success: string,
) {
  const [view, setView] = useState<V | null>(null);
  const [draft, setDraft] = useState<Record<K, boolean> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [stale, setStale] = useState(false);
  const [review, setReview] = useState<V | null>(null);
  const [request, setRequest] = useState({ compare: false });
  const generation = useRef(0);
  const seen = useRef(notice);
  const changed = view && draft ? keys.filter(key => view.grants[key] !== draft[key]) : [];

  useLayoutEffect(() => {
    if (!notice || seen.current === notice) return;
    seen.current = notice;
    if (!stale && view?.revision === notice.revision) return;
    generation.current++;
    setStale(true); setReview(null); setStatus(""); setError("");
    setLoading(!changed.length);
    if (!changed.length) setRequest({ compare: false });
  }, [notice, view, changed.length, stale]);

  useLayoutEffect(() => {
    onNavigationBlockedChange(loading || writing || stale || changed.length > 0);
    return () => onNavigationBlockedChange(false);
  }, [loading, writing, stale, changed.length, onNavigationBlockedChange]);

  useEffect(() => {
    const current = ++generation.current;
    let cancelled = false;
    void group.read().then(row => {
      if (cancelled || current !== generation.current) return;
      const next = readView(row, staffId);
      if (!next) throw new Error();
      if (request.compare) setReview(next);
      else { setView(next); setDraft(next.grants); setStale(false); }
    }).catch(() => {
      if (!cancelled && current === generation.current) setError("تعذّر التحقق من أذونات الطبيب الحالية. لم تُعرض قيم افتراضية.");
    }).finally(() => {
      if (!cancelled && current === generation.current) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [group, request, staffId, readView]);

  function refresh() {
    setReview(null); setError(""); setLoading(true);
    const compare = Boolean(view && draft && (stale || changed.length));
    if (compare) setStale(true);
    setRequest({ compare });
  }

  async function save() {
    if (!view || !draft || writing || loading || stale || error || !changed.length || !group.begin()) return;
    setError(""); setStatus("");
    let revision: string | undefined;
    try {
      const response = await fetch(`/api/users/${staffId}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doctorPermissionsRevision: view.revision, permissions: Object.fromEntries(changed.map(key => [key, draft[key]])) }) });
      const payload = await response.json();
      // The shared route's revision conflict describes the legacy dialog.
      // This panel offers an inline comparison. Preserve other errors verbatim.
      if (response.status === 409 && payload?.message === "تغيّرت أذونات الطبيب أو لم تُحمّل. أغلق نافذة التعديل وحدّث المستخدمين، ثم راجع الأذونات قبل الحفظ.") {
        throw new Error("تغيّرت أذونات الطبيب أو لم تُحمّل. المسودة باقية هنا. اختر «تحميل الحالة الحالية للمراجعة» قبل الحفظ.");
      }
      const next = response.ok ? readView(payload, staffId) : null;
      if (!next) throw new Error(payload?.message ?? "تعذّر تأكيد الحفظ. أعد تحميل الأذونات قبل المحاولة مجددًا.");
      setView(next); setDraft(next.grants); setStale(false); setReview(null);
      revision = next.revision;
      const audit = response.headers.get("X-Doctor-Permission-Audit");
      setStatus(audit === "pending" ? "تم سحب الأذونات المحددة وحفظ الإثبات. ينتظر الحدث الإدراج في سجل التدقيق."
        : audit === "unchanged" ? "لم تتغيّر الأذونات." : success);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر تأكيد الحفظ.");
    } finally { group.finish(revision); }
  }

  function reviewControls(labels: Record<K, string>, unavailable?: (key: K, snapshot: V, values: Record<K, boolean>) => string | null,
    describe: (value: boolean) => string = value => value ? "ممنوح" : "غير ممنوح") {
    // Preserve only deliberate edits, never replay untouched flags over a
    // newer server snapshot. Confirming this comparison does not write.
    const proposed = review && draft ? { ...review.grants } : null;
    if (proposed && draft) for (const key of changed) proposed[key] = draft[key];
    const blocked = review && proposed && unavailable && changed.some(key =>
      review.grants[key] !== proposed[key] && unavailable(key, review, proposed));
    return <>
      {stale && changed.length > 0 && <p role="alert" className="text-sm text-amber-800">تغيّرت أذونات هذا الطبيب في محرر آخر. المسودة محفوظة؛ راجع الحالة الحالية قبل الحفظ.</p>}
      {review && proposed && <div className="space-y-2 rounded-lg border border-amber-300 p-3">
        <p className="font-bold">مقارنة المسودة بالحالة الحالية</p>
        {keys.map(key => <p key={key} className="text-sm">{labels[key]}: الحالي {describe(review.grants[key])}؛ المسودة {describe(proposed[key])}</p>)}
        {blocked && <p role="alert">لم تعد بعض تغييرات المسودة متاحة في الحالة الحالية. تجاهل المسودة وراجع الأذونات المتاحة.</p>}
        <button type="button" disabled={loading || writing || Boolean(blocked)} onClick={() => {
          setView(review); setDraft(proposed); setReview(null); setStale(false);
          setStatus("تمت مراجعة الحالة الحالية؛ راجع التغييرات ثم احفظها صراحةً.");
        }} className="rounded-lg border px-3 py-2 text-sm">اعتماد المراجعة مع إبقاء المسودة</button>
      </div>}
      {(error || (stale && !loading)) && <button type="button" disabled={writing || loading} onClick={refresh} className="rounded-lg border px-3 py-2 text-sm">تحميل الحالة الحالية للمراجعة</button>}
    </>;
  }
  return { view, draft, setDraft, changed, loading, saving: writing, error, status, setStatus, stale, save, reviewControls };
}
