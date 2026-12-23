'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { hrIdentityGapReport } from '@/lib/hr-identity-gap-report';
import { IDENTITY_ACTION_LABEL, IDENTITY_REASON_LABEL, type IdentityPreview } from '@/lib/hr-identity-preview-shared';

/** Pure helper re-exported for unit testing: computes Mini's Gap Report without any network calls. */
export function computeIdentityGapReport(preview: IdentityPreview) {
  const report = hrIdentityGapReport(preview);
  const activePartiesWithoutStaff = report.partiesWithoutStaff.filter((party) => party.active);
  return {
    ...report,
    activePartiesWithoutStaff,
  };
}

/** Temporary review only. No browser persistence, no extra mount requests, and no 0107 apply affordance. */
export function HrIdentityPreviewPanel() {
  const [preview, setPreview] = useState<IdentityPreview | null>(null);
  const [userIds, setUserIds] = useState<number[]>([]), [partyIds, setPartyIds] = useState<number[]>([]);
  const [staffId, setStaffId] = useState(''), [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null), generation = useRef(0);
  const requestPreview = useCallback(async (body?: unknown) => {
    const ticket = ++generation.current;
    controller.current?.abort();
    const current = new AbortController(); controller.current = current;
    setBusy(true); setError(''); setPreview(null);
    if (!body) { setUserIds([]); setPartyIds([]); setStaffId(''); setConfirmed(false); }
    try {
      const response = await fetch('/api/hr/identity-preview', { cache: 'no-store', signal: current.signal,
        ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? 'تعذّر تحميل المعاينة.');
      if (ticket === generation.current && !current.signal.aborted) setPreview(result as IdentityPreview);
    } catch (failure) {
      if (ticket === generation.current && !current.signal.aborted) setError(failure instanceof Error ? failure.message : 'تعذّر تحميل المعاينة.');
    } finally { if (ticket === generation.current && !current.signal.aborted) setBusy(false); }
  }, []);
  const read = (review = false) => requestPreview(review ? { sourceDigest: preview?.sourceDigest,
    decisions: [{ userIds, partyIds, staffId: staffId ? Number(staffId) : null, confirmedSamePerson: confirmed }] } : undefined);
  const cancelRead = useCallback(() => { generation.current++; controller.current?.abort(); }, []);
  useEffect(() => {
    void requestPreview();
    return cancelRead;
  }, [requestPreview, cancelRead]);
  const toggle = (values: number[], id: number) => values.includes(id) ? values.filter(value => value !== id) : [...values, id];
  const gapReport = useMemo(() => preview ? computeIdentityGapReport(preview) : null, [preview]);

  return <section aria-labelledby="identity-preview-title" className="min-w-0 space-y-4" dir="rtl">
    <div className="min-w-0 rounded-2xl border border-navy-100 bg-white p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="identity-preview-title" className="text-lg font-bold text-navy-900">معاينة هوية الطاقم</h2>
        <button type="button" onClick={() => void read()} disabled={busy} className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50">تحديث المصادر</button>
      </div>
      <p className="mt-3 text-sm leading-7 text-navy-700">معاينة للقراءة فقط. الحساب هو وسيلة الدخول، وملف الموظف هو هوية العمل، والجهة هي الطرف المالي. لا تتغير هنا ملفات أو روابط أو صلاحيات، ولا تُنشأ عقود أو مستحقات.</p>
      <p className="mt-2 text-sm leading-7 text-navy-700">تشابه الأسماء أو اشتراك الجهة لا يثبت أن الحسابات لشخص واحد. أعداد المصادر ليست عدد الموظفين. نسب العمولة وشروط الأجر غير معروضة في هذه المعاينة.</p>
    </div>

    <div
      data-testid="identity-owner-guidance-card"
      className="min-w-0 rounded-2xl border border-blue-200 bg-blue-50/70 p-4 text-sm text-navy-900"
    >
      <h3 className="font-bold text-navy-900">مسارات الإدارة المعتمدة للمالك في Mini</h3>
      <p className="mt-1.5 text-xs leading-6 text-navy-700 [overflow-wrap:anywhere]">
        توحيد الهويات المتعددة (<bdi>0107</bdi>) محمي بوضع المعاينة فقط في Mini لحماية نظام دخول الموظفين القائم ومنع ازدواجية سلطة المالك. لإدارة الحسابات والصلاحيات أو ربط هوية المالك كطبيب معالج، استخدم المسارات الرسمية الآمنة:
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link
          prefetch={false}
          href="/settings/users"
          data-testid="identity-link-settings-users"
          className="inline-flex items-center rounded-xl border border-navy-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-900 hover:bg-navy-50"
        >
          إدارة حسابات الموظفين وصلاحياتهم
        </Link>
        <Link
          prefetch={false}
          href="/settings/owner-setup"
          data-testid="identity-link-owner-setup"
          className="inline-flex items-center rounded-xl border border-blue-300 bg-white px-3.5 py-2 text-xs font-bold text-brand-blue hover:bg-blue-50"
        >
          ربط هوية المالك كطبيب
        </Link>
      </div>
    </div>

    {busy && <p role="status">جارٍ قراءة مصادر الهوية…</p>}
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{error}</p>}
    {preview && <>
      <dl aria-label="نتائج المعاينة" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(Object.keys(IDENTITY_ACTION_LABEL) as Array<keyof typeof IDENTITY_ACTION_LABEL>).map(action => (
          <div key={action} className="min-w-0 rounded-xl border bg-white p-4">
            <dt className="break-words text-sm">{IDENTITY_ACTION_LABEL[action]} <span dir="ltr">({action})</span></dt>
            <dd className="mt-2 text-xl font-bold">{preview.counts[action]}</dd>
          </div>
        ))}
      </dl>
      {gapReport && (
        <div
          data-testid="identity-gap-summary"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          aria-label="ملخص السجلات الناقصة وتعارضات الربط"
        >
          <div className="min-w-0 rounded-2xl border border-navy-100 bg-white p-4">
            <h3 className="text-sm font-bold text-navy-900">
              حسابات دخول بلا ملف HR ({gapReport.accountsWithoutStaff.length})
            </h3>
            {gapReport.accountsWithoutStaff.length === 0 ? (
              <p className="mt-2 text-xs text-navy-500">كل الحسابات مرتبطة بملف موارد بشرية.</p>
            ) : (
              <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs leading-6 text-navy-800">
                {gapReport.accountsWithoutStaff.map((a) => (
                  <li key={a.id} className="break-words rounded-lg bg-navy-50/60 px-2.5 py-1.5">
                    حساب #{a.id} — {a.label} <bdi>({a.role})</bdi>
                    {a.partyId ? ` · مصدر ربط جهة الحساب: users.party_id ← جهة #${a.partyId}` : ' · بلا جهة مرتبطة'}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="min-w-0 rounded-2xl border border-navy-100 bg-white p-4" data-testid="gap-parties-without-staff">
            <h3 className="text-sm font-bold text-navy-900">
              جهات أطباء/موظفين بلا ملف HR ({gapReport.partiesWithoutStaff.length})
              {gapReport.activePartiesWithoutStaff.length > 0 && (
                <span className="ms-1.5 text-xs font-semibold text-amber-800">
                  · نشطة: {gapReport.activePartiesWithoutStaff.length}
                </span>
              )}
            </h3>
            {gapReport.partiesWithoutStaff.length === 0 ? (
              <p className="mt-2 text-xs text-navy-500">لا توجد جهات داخلية منفصلة عن ملفات HR.</p>
            ) : (
              <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs leading-6 text-navy-800">
                {gapReport.partiesWithoutStaff.map((p) => (
                  <li key={p.id} className="break-words rounded-lg bg-navy-50/60 px-2.5 py-1.5">
                    جهة #{p.id} — {p.label} <bdi>({p.kind})</bdi>{p.active ? ' · نشطة' : ' · غير نشطة'}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="min-w-0 rounded-2xl border border-navy-100 bg-white p-4" data-testid="gap-staff-missing-links">
            <h3 className="text-sm font-bold text-navy-900">
              ملفات HR ينقصها حساب أو جهة ({gapReport.staffMissingLinks.length})
            </h3>
            {gapReport.staffMissingLinks.length === 0 ? (
              <p className="mt-2 text-xs text-navy-500">لكل ملف معروض رابط حساب ومرجع جهة؛ هذه المعاينة ليست تأكيدًا لصحة الرابط.</p>
            ) : (
              <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs leading-6 text-navy-800">
                {gapReport.staffMissingLinks.map(({ staff, missingAccount, missingParty, accountSources, partySources }) => (
                  <li key={staff.id} className="break-words rounded-lg bg-navy-50/60 px-2.5 py-1.5">
                    ملف HR #{staff.id} — {staff.label}:{' '}
                    {missingAccount ? 'بلا حساب دخول' : accountSources.join('، ')}
                    {' · '}
                    {missingParty ? 'بلا مرجع جهة' : partySources.join('، ')}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="min-w-0 rounded-2xl border border-navy-100 bg-white p-4">
            <h3 className="text-sm font-bold text-red-900">
              تعارضات الربط الفعلية ({gapReport.conflicts.length})
            </h3>
            {gapReport.conflicts.length === 0 ? (
              <p className="mt-2 text-xs text-navy-500">لا توجد تعارضات ربط فعلية في اللقطة الحالية.</p>
            ) : (
              <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs leading-6 text-red-900">
                {gapReport.conflicts.map((c) => (
                  <li key={c.key} className="break-words rounded-lg bg-red-50 px-2.5 py-1.5">
                    <strong dir="ltr">{c.key}</strong>:{' '}
                    {c.reasons.map((r) => IDENTITY_REASON_LABEL[r]).join(' — ')}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <details className="min-w-0 rounded-2xl border border-navy-100 bg-white p-4">
        <summary className="cursor-pointer font-bold">مراجعة شخص بمعرفات صريحة — مؤقتة</summary>
        <form className="mt-4 space-y-4" onSubmit={event => { event.preventDefault(); void read(true); }}>
          <p className="text-sm leading-7">اختر حسابات الشخص وجهته المثبتة وملف HR إن وجد. النتيجة اقتراح للمراجعة اللاحقة فقط، وتزول عند تحديث المصادر أو مغادرة الصفحة.</p>
          <fieldset disabled={busy} className="grid gap-4 md:grid-cols-2">
            <div className="min-w-0"><h3 className="mb-2 font-bold">الحسابات</h3><div className="max-h-64 space-y-2 overflow-y-auto rounded-lg border p-3">
              {preview.sources.accounts.map(account => <label key={account.id} className="flex items-start gap-2 text-sm"><input type="checkbox" checked={userIds.includes(account.id)} onChange={() => { setUserIds(toggle(userIds, account.id)); setConfirmed(false); }} aria-label={`اختيار الحساب ${account.id}`} /><span className="break-words">حساب #{account.id} — {account.label} <bdi>({account.role})</bdi>{!account.active && ' — معطل'}</span></label>)}
              {!preview.sources.accounts.length && <p>لا توجد حسابات.</p>}
            </div></div>
            <div className="min-w-0"><h3 className="mb-2 font-bold">جهة طبيب أو موظف</h3><div className="max-h-64 space-y-2 overflow-y-auto rounded-lg border p-3">
              {preview.sources.parties.filter(p => ['doctor','employee'].includes(p.kind)).map(party => <label key={party.id} className="flex items-start gap-2 text-sm"><input type="checkbox" checked={partyIds.includes(party.id)} onChange={() => { setPartyIds(toggle(partyIds, party.id)); setConfirmed(false); }} aria-label={`اختيار الجهة ${party.id}`} /><span className="break-words">جهة #{party.id} — {party.label} <bdi>({party.kind})</bdi>{!party.active && ' — غير نشطة'}</span></label>)}
              {!preview.sources.parties.some(p => ['doctor','employee'].includes(p.kind)) && <p>لا توجد جهات طبيب أو موظف.</p>}
            </div></div>
            <label className="min-w-0 space-y-2 text-sm"><span>ملف HR المقصود</span><select aria-label="ملف HR المقصود" value={staffId} onChange={event => { setStaffId(event.target.value); setConfirmed(false); }} className="block w-full rounded-lg border p-2"><option value="">لا يوجد ملف — اقتراح إنشاء هوية غير مكتملة</option>{preview.sources.staff.map(staff => <option key={staff.id} value={staff.id}>ملف #{staff.id} — {staff.label}</option>)}</select></label>
          </fieldset>
          <label className="flex items-start gap-2 text-sm leading-6"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={busy} /><span>أؤكد لهذه المعاينة فقط أن المعرفات المختارة تخص الشخص نفسه.</span></label>
          <button type="submit" disabled={busy || !confirmed || (!userIds.length && !partyIds.length && !staffId)} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">معاينة الاختيار دون حفظ</button>
        </form>
      </details>
      <div className="space-y-3" aria-label="مرشحو الهوية">
        {!preview.candidates.length && <p className="rounded-xl border bg-white p-4">لا توجد مصادر هوية للمراجعة.</p>}
        {preview.candidates.map(candidate => <article key={candidate.key} data-identity-key={candidate.key} className="min-w-0 space-y-3 rounded-2xl border border-navy-100 bg-white p-4">
          <h3 className="break-words font-bold">{IDENTITY_ACTION_LABEL[candidate.action]} <bdi>({candidate.action})</bdi>{candidate.explicit && ' — اختيار مؤقت'}</h3>
          <ul className="space-y-2 text-sm leading-6">
            {candidate.userIds.map(id => { const a = preview.sources.accounts.find(row => row.id === id); return <li key={`u:${id}`} className="break-words">حساب #{id}: {a?.label ?? 'مصدر مفقود'} {a && <bdi>({a.role})</bdi>}{a?.partyId && <span> — رابط الحساب المخزن إلى الجهة #{a.partyId}</span>}</li>; })}
            {candidate.staffIds.map(id => { const s = preview.sources.staff.find(row => row.id === id); return <li key={`s:${id}`} className="break-words">ملف HR #{id}: {s?.label ?? 'مصدر مفقود'}{s?.userId && <span> — رابط الملف المخزن إلى الحساب #{s.userId}</span>}</li>; })}
            {candidate.partyIds.map(id => { const p = preview.sources.parties.find(row => row.id === id); return <li key={`p:${id}`} className="break-words">جهة #{id}: {p?.label ?? (p ? 'نوع غير متوافق مع الموظفين' : 'مصدر مفقود')} {p && <bdi>({p.kind})</bdi>}</li>; })}
            {preview.sources.contracts.filter(c => candidate.staffIds.includes(c.staffId)).map(c => <li key={`c:${c.id}`} className="break-words">العقد #{c.id} — ملف #{c.staffId} — <bdi>{c.status}</bdi>{c.partyId && ` — جهة #${c.partyId}`}</li>)}
            {preview.sources.payrollLinks.filter(p => candidate.staffIds.includes(p.staffId)).map(p => <li key={`pay:${p.staffId}:${p.partyId}`} className="break-words">مرجع مسير سابق: ملف #{p.staffId} ← جهة #{p.partyId}</li>)}
          </ul>
          <ul className={`space-y-1 text-sm leading-6 ${candidate.action === 'conflict' ? 'text-red-800' : 'text-navy-700'}`}>{candidate.reasons.map(reason => <li key={reason}>{IDENTITY_REASON_LABEL[reason]}</li>)}</ul>
          {!!candidate.unknowns.length && <div className="rounded-lg bg-amber-50 p-3 text-sm leading-6"><p className="font-bold">بيانات ناقصة أو تحتاج توثيقًا</p><ul>{candidate.unknowns.map(reason => <li key={reason}>{IDENTITY_REASON_LABEL[reason]}</li>)}</ul></div>}
        </article>)}
      </div>
      <details className="rounded-xl border bg-white p-3 text-xs"><summary>بصمة مصادر المعاينة</summary><p className="mt-2 break-all" dir="ltr">{preview.sourceDigest}</p><p className="mt-2">لتمييز اللقطة فقط؛ ليست إذن تنفيذ أو خطة ترحيل معتمدة.</p></details>
    </>}
  </section>;
}
