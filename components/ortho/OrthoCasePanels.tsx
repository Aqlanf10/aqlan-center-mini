"use client";

import {
  APPLIANCE_LABEL, ARCHES_LABEL, ELASTIC_LABEL, PHASE_LABEL, RETAINER_LABEL, SLOT_LABEL,
  nextAdjustmentDate, usesArchwires,
  type RetainerType,
} from "@/lib/ortho";
import { PHOTO_VIEW_LABEL, type PhotoView } from "@/lib/ortho-photos";
import { daysSinceDateIso, suggestNextArchwire } from "@/lib/ortho-tightening-studio";
import { friendlyDateLong } from "@/lib/reminders";
import { OrthoFollowupCoveragePanel } from "../OrthoFollowupCoveragePanel";
import { TighteningCompareModal } from "./TighteningCompareModal";
import { daysText, monthsText, type OrthoCase, type OrthoPillar } from "./patientOrthoHelpers";

export function renderOrthoCaseProgressStrip(row: OrthoCase, currentPillar: OrthoPillar) {
  return (
    <>
      {/* شريط الإحصائيات السريعة ومعدل التقدم */}
      <div className={`mt-3 grid ${currentPillar === "prescription" ? "grid-cols-4 [&>div]:py-1 sm:[&>div]:py-2" : "grid-cols-2 sm:grid-cols-4"} gap-2 text-center text-xs`}>
        <div className="rounded-xl bg-white p-2 border border-slate-200/80">
          <p className="font-extrabold text-navy-900">{monthsText(row.progress.monthsElapsed)}</p>
          <p className="text-[10px] text-slate-500">انقضى من العلاج</p>
        </div>
        <div className={`rounded-xl p-2 border ${
          row.progress.overdue
            ? "bg-amber-50 border-amber-300 text-amber-900"
            : "bg-white border-slate-200/80 text-slate-700"
        }`}>
          <p className="font-extrabold">
            {row.progress.overdue ? "تجاوزت المدة" : monthsText(row.progress.monthsRemaining)}
          </p>
          <p className="text-[10px] text-slate-500">
            {row.progress.overdue ? `المخطط ${row.plannedMonths} شهرًا` : "المتبقي المتوقع"}
          </p>
        </div>
        <div className="rounded-xl bg-white p-2 border border-slate-200/80">
          <p className="font-extrabold text-navy-900">{row.progress.adjustments}</p>
          <p className="text-[10px] text-slate-500">جلسات وشدّات منفذة</p>
        </div>
        <div className="rounded-xl bg-white p-2 border border-slate-200/80">
          <p className="font-extrabold text-navy-900">
            {row.progress.lastAdjustment
              ? friendlyDateLong(row.progress.lastAdjustment)
              : "—"}
          </p>
          <p className="text-[10px] text-slate-500">
            {row.progress.daysSinceLast !== null
              ? daysText(row.progress.daysSinceLast)
              : "لا شدّات بعد"}
          </p>
        </div>
      </div>

      {/* شريط التقدم الزمني */}
      <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
        <div
          className={`h-full transition-all ${
            row.progress.overdue ? "bg-amber-500" : "bg-navy-800"
          }`}
          style={{ width: `${Math.min(100, row.progress.percent)}%` }}
        />
      </div>
    </>
  );
}

export function renderChairsideWireDashboard(row: OrthoCase, wires: { code: string }[], today: string) {
  if (!usesArchwires(row.appliance)) return null;
  const wireCodes = wires.map((w) => w.code);
  const nextU = suggestNextArchwire(row.slot, row.upperWire, wireCodes);
  const nextL = suggestNextArchwire(row.slot, row.lowerWire, wireCodes);
  const lastAdj = row.adjustments[0] ?? null;
  const daysGap = daysSinceDateIso(lastAdj?.doneOn, today);
  const dueDays = (lastAdj?.nextWeeks ?? 4) * 7;
  const isOverdue = daysGap !== null && daysGap > dueDays;

  return (
    <div className="rounded-2xl border-2 border-navy-800 bg-gradient-to-r from-navy-900 to-slate-900 p-4 text-white shadow-xs space-y-3" data-testid="chairside-wire-dashboard">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/20 pb-2">
        <span className="text-xs font-bold text-navy-200">
          لوحة الكرسي المباشرة — مسار الأسلاك والشدّات
        </span>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="rounded bg-white/10 px-2 py-0.5 font-semibold text-amber-300">
            {SLOT_LABEL[row.slot]}
          </span>
          <span className="rounded bg-white/10 px-2 py-0.5 font-semibold text-sky-200">
            {PHASE_LABEL[row.phase]}
          </span>
          <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-slate-200">
            {row.adjustments.length} جلسة
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-center">
        <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
          <p className="text-lg sm:text-xl font-black tracking-wider text-amber-400" dir="ltr">
            {row.upperWire ?? "—"}
          </p>
          <p className="mt-1 text-xs font-bold text-navy-200">السلك العلوي (Upper)</p>
          {nextU && (
            <p className="mt-1 text-[10px] text-sky-200 font-mono" dir="ltr">
              التالي المقترح: {nextU}
            </p>
          )}
        </div>
        <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
          <p className="text-lg sm:text-xl font-black tracking-wider text-amber-400" dir="ltr">
            {row.lowerWire ?? "—"}
          </p>
          <p className="mt-1 text-xs font-bold text-navy-200">السلك السفلي (Lower)</p>
          {nextL && (
            <p className="mt-1 text-[10px] text-sky-200 font-mono" dir="ltr">
              التالي المقترح: {nextL}
            </p>
          )}
        </div>
        <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
          <p className="text-sm font-black text-emerald-300">
            {lastAdj ? ELASTIC_LABEL[lastAdj.elastics] : row.elastics || "بلا مطاطات"}
          </p>
          <p className="mt-1 text-xs font-bold text-navy-200">المطاطات الحالية</p>
          {lastAdj?.elasticNote && (
            <p className="mt-1 text-[10px] text-slate-200 truncate">{lastAdj.elasticNote}</p>
          )}
        </div>
        <div className={`rounded-xl p-3 backdrop-blur-xs ${isOverdue ? "bg-rose-900/60 border border-rose-400/50" : "bg-white/10"}`}>
          <p className={`text-sm font-black ${isOverdue ? "text-rose-200" : "text-cyan-300"}`}>
            {daysGap === null ? "لم تُسجّل شدّة" : daysGap === 0 ? "اليوم" : `قبل ${daysGap} يومًا`}
          </p>
          <p className="mt-1 text-xs font-bold text-navy-200">منذ آخر شدّة</p>
          {lastAdj && (
            <p className="mt-1 text-[10px] text-slate-200">
              القادم: {friendlyDateLong(nextAdjustmentDate(lastAdj.doneOn, lastAdj.nextWeeks))}
            </p>
          )}
        </div>
      </div>

      {row.adjustments.length > 0 && (
        <div className="border-t border-white/15 pt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-bold text-slate-300">مسار تطور الأسلاك:</span>
          {[...row.adjustments].reverse().slice(-6).map((adj, idx, arr) => (
            <span key={adj.id} className="inline-flex items-center gap-1">
              <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-[10px] text-amber-200" dir="ltr">
                #{row.adjustments.length - arr.length + idx + 1}: U:{adj.upperWire || "—"} / L:{adj.lowerWire || "—"}
              </span>
              {idx < arr.length - 1 && <span className="text-slate-400">←</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function renderOrthoAdjustmentsHistory(params: {
  row: OrthoCase;
  patientId: number;
  historyFilter: "all" | "photos" | "wire_change";
  setHistoryFilter: (filter: "all" | "photos" | "wire_change") => void;
  comparingCaseId: number | null;
  setComparingCaseId: (caseId: number | null) => void;
  onLoad: () => void;
}) {
  const { row, patientId, historyFilter, setHistoryFilter, comparingCaseId, setComparingCaseId, onLoad } = params;
  return (
    <>
      {row.photosVisible === false ? (
        <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
          صور الجلسات محجوبة حسب صلاحياتك. لا يمكن تحديد وجود الصور أو اكتمالها من هذا العرض.
        </p>
      ) : null}
      {row.adjustments.length > 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-extrabold text-navy-900">
              سجل الشدّات السابقة وألبومات الجلسات ({row.adjustments.length})
            </h4>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                {(
                  [
                    ["all", "الكل"],
                    ["wire_change", "تغيير أسلاك"],
                    ["photos", "مع صور"],
                  ] as const
                ).map(([fid, label]) => (
                  <button
                    key={fid}
                    type="button"
                    onClick={() => setHistoryFilter(fid)}
                    className={`rounded-md px-2 py-0.5 font-bold transition-colors ${
                      historyFilter === fid ? "bg-navy-900 text-white" : "text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {row.photosVisible !== false && row.adjustments.some((a) => a.photos.some((p) => p.isImage)) ? (
                <button
                  type="button"
                  onClick={() => setComparingCaseId(row.id)}
                  className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-navy-900 hover:bg-slate-100"
                >
                  مقارنة جلستين جنبًا إلى جنب
                </button>
              ) : null}
            </div>
          </div>
          {comparingCaseId === row.id && row.photosVisible !== false ? (
            <TighteningCompareModal
              open
              initialCurrentId={row.adjustments[0]?.id ?? null}
              sessions={row.adjustments.map((entry, idx) => ({
                id: entry.id,
                sessionNumber: row.adjustments.length - idx,
                doneOn: entry.doneOn,
                recordedBy: entry.recordedBy,
                upperWire: entry.upperWire,
                lowerWire: entry.lowerWire,
                photos: entry.photos.filter((p) => p.isImage),
              }))}
              onClose={() => setComparingCaseId(null)}
            />
          ) : null}
          <OrthoFollowupCoveragePanel patientId={patientId} orthoCaseId={row.id} onSaved={onLoad} />
          <ul className="space-y-2">
            {row.adjustments
              .map((entry, index) => ({ entry, index, prev: row.adjustments[index + 1] ?? null }))
              .filter(({ entry, prev }) => {
                if (historyFilter === "photos") return row.photosVisible !== false && entry.photos.length > 0;
                if (historyFilter === "wire_change") {
                  return !prev || entry.upperWire !== prev.upperWire || entry.lowerWire !== prev.lowerWire;
                }
                return true;
              })
              .map(({ entry, index, prev }) => {
                const gap = prev ? daysSinceDateIso(prev.doneOn, entry.doneOn) : null;
                const wireChanged = Boolean(prev && (entry.upperWire !== prev.upperWire || entry.lowerWire !== prev.lowerWire));
                return (
              <li key={entry.id} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-extrabold text-navy-900">
                      جلسة {row.adjustments.length - index} · {friendlyDateLong(entry.doneOn)}
                    </span>
                    {gap !== null && gap >= 0 && (
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        +{gap} يوم
                      </span>
                    )}
                    {wireChanged && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                        ترقية سلك
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-bold text-slate-600">
                    {entry.upperWire || entry.lowerWire ? (
                      <>
                        علوي <span dir="ltr" className="font-mono text-navy-800">{entry.upperWire ?? "—"}</span>
                        {" · "}سفلي <span dir="ltr" className="font-mono text-navy-800">{entry.lowerWire ?? "—"}</span>
                      </>
                    ) : "—"}
                  </span>
                </div>
                {entry.done ? <p className="mt-1 text-xs text-slate-700 font-medium">{entry.done}</p> : null}
                <p className="mt-1 text-[11px] text-slate-500">
                  {ELASTIC_LABEL[entry.elastics]}
                  {entry.elasticNote ? ` · ${entry.elasticNote}` : ""}
                  {" · القادم "}{friendlyDateLong(nextAdjustmentDate(entry.doneOn, entry.nextWeeks))}
                  {" · "}{entry.recordedBy}
                </p>

                {entry.note && <p className="mt-1 whitespace-pre-line break-words text-xs text-slate-700">{entry.note}</p>}
                {/* صور الجلسة */}
                {row.photosVisible !== false && entry.photos.length > 0 ? (
                  <div className="mt-2.5 grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                    {entry.photos.map((photo) => (
                      <a
                        key={photo.id}
                        href={`/api/documents/${photo.id}`}
                        target="_blank"
                        rel="noopener"
                        className="group relative block overflow-hidden rounded-xl bg-slate-900 border border-slate-200"
                      >
                        {photo.isImage ? (
                          <img
                            src={`/api/documents/${photo.id}`}
                            alt={photo.title}
                            loading="lazy"
                            className="h-20 w-full object-cover opacity-90 group-hover:opacity-100 transition-opacity"
                          />
                        ) : (
                          <div className="flex h-20 items-center justify-center text-2xl">📄</div>
                        )}
                        {photo.photoView && photo.photoView in PHOTO_VIEW_LABEL ? (
                          <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 py-0.5 text-[9px] font-bold text-white">
                            {PHOTO_VIEW_LABEL[photo.photoView as PhotoView]}
                          </span>
                        ) : null}
                      </a>
                    ))}
                  </div>
                ) : null}
              </li>
                );
              })}
          </ul>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500">
          لا توجد شدّات مسجلة بعد في هذه الحالة.
        </p>
      )}
    </>
  );
}

export function renderOrthoPrescriptionDetails(row: OrthoCase) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-2 py-1 sm:p-4">
      <h4 className="mb-1 text-xs sm:mb-3 font-black text-navy-900">
        وصفة الجهاز والمواصفات الميكانيكية
      </h4>
      <div className="grid grid-cols-1 gap-0.5 text-xs sm:grid-cols-3 sm:gap-3">
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
          <span className="text-xs text-slate-500 font-bold sm:block">نوع الجهاز</span>
          <span className="min-w-0 break-words font-black text-navy-900">{APPLIANCE_LABEL[row.appliance]}</span>
        </div>
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
          <span className="text-xs text-slate-500 font-bold sm:block">الفكّان المعالجان</span>
          <span className="min-w-0 break-words font-black text-navy-900">{ARCHES_LABEL[row.arches]}</span>
        </div>
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
          <span className="text-xs text-slate-500 font-bold sm:block">مقاس الشق (Slot)</span>
          <span className="min-w-0 break-words font-black text-navy-900">{SLOT_LABEL[row.slot]}</span>
        </div>
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
          <span className="text-xs text-slate-500 font-bold sm:block">فلسفة البراكيت</span>
          <span className="min-w-0 break-words font-black text-navy-900 font-mono" dir="ltr">
            {row.bracketSystem?.trim() ? row.bracketSystem : "غير مسجّلة"}
          </span>
        </div>
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
          <span className="text-xs text-slate-500 font-bold sm:block">تاريخ البدء</span>
          <span className="min-w-0 break-words font-black text-navy-900">{friendlyDateLong(row.startDate)}</span>
        </div>
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 sm:block sm:rounded-xl sm:border sm:border-slate-100 sm:bg-slate-50 sm:p-2.5">
          <span className="text-xs text-slate-500 font-bold sm:block">المدة المخططة</span>
          <span className="min-w-0 break-words font-black text-navy-900">{row.plannedMonths} شهرًا</span>
        </div>
      </div>

      {row.note && (
        <div className="mt-2 rounded-xl bg-slate-50 px-2 py-1 sm:mt-3 sm:p-3 border border-slate-100 text-xs">
          <span className="block font-bold text-slate-500 sm:mb-1">ملاحظات خطة العلاج والميكانيكا:</span>
          <p className="text-slate-800">{row.note}</p>
        </div>
      )}
    </div>
  );
}

export function renderOrthoRetentionPanel(params: {
  row: OrthoCase;
  live: boolean;
  canMaintain: boolean;
  patchDisabled: boolean;
  currentCase: (id: number) => boolean;
  onPatch: (id: number, body: Record<string, unknown>) => Promise<boolean>;
}) {
  const { row, live, canMaintain, patchDisabled, currentCase, onPatch } = params;
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center justify-between">
          <h4 className="text-xs font-black text-navy-900">
            المثبّتات والاستقرار ومنع الارتداد (Relapse Prevention)
          </h4>
          <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-black ${
            row.retainer && row.retainer !== "none"
              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
              : "bg-amber-50 text-amber-800 border-amber-200"
          }`}>
            {row.retainer ? RETAINER_LABEL[row.retainer] : "لم يُسجَّل مثبت بعد"}
          </span>
        </div>

        {live && canMaintain && (
          <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
            <p className="mb-2 text-xs font-bold text-slate-700">
              اختر نوع المثبّت المسلّم للمريض:
            </p>
            <div className="flex flex-wrap gap-2 mb-3">
              {(Object.keys(RETAINER_LABEL) as RetainerType[]).map((type) => (
                <button
                  key={type}
                  disabled={patchDisabled} onClick={() => void onPatch(row.id, { retainer: type })}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition-all ${
                    row.retainer === type
                      ? "border-emerald-600 bg-emerald-600 text-white shadow-xs"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {RETAINER_LABEL[type]}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200">
              <button
                onClick={async () => {
                  if (!currentCase(row.id) || patchDisabled) return;
                  const note = window.prompt("ملاحظة على إكمال الحالة (اختياري)");
                  if (note === null) return;
                  await onPatch(row.id, { status: "completed", note });
                }}
                className="flex-1 rounded-xl bg-emerald-600 py-2.5 text-xs font-black text-white hover:bg-emerald-700 shadow-xs transition-colors"
              >
                ✓ أُكملت الحالة بنجاح وسُلّم المثبت
              </button>
              <button
                onClick={async () => {
                  if (!currentCase(row.id) || patchDisabled) return;
                  const note = window.prompt("سبب التوقّف أو الإلغاء؟");
                  if (!note?.trim()) return;
                  await onPatch(row.id, { status: "discontinued", note });
                }}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                توقّفت الحالة
              </button>
            </div>
          </div>
        )}

        {row.closedAt && (
          <div className="rounded-xl bg-slate-100 p-3 text-xs text-slate-700">
            <p className="font-bold">
              أُغلقت الحالة في {friendlyDateLong(row.closedAt.slice(0, 10))} بواسطة {row.closedBy}
            </p>
            {row.closedNote && <p className="mt-1 text-slate-600">{row.closedNote}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
