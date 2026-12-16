"use client";
import React, { useState } from 'react';
import { Language, ToothChartEntry, ToothStatus } from '../types/ortho';
import { tr } from '../i18n/translations';
import { FDI_NOTE_PRESETS } from '../data/clinicalQuickOptions';

interface FdiToothChartProps {
  chart: Record<string, ToothChartEntry>;
  lang: Language;
  readOnly?: boolean;
  onChange: (nextChart: Record<string, ToothChartEntry>) => void;
}

const STATUS_META: Record<ToothStatus, { ar: string; en: string; fill: string; stroke: string }> = {
  present: { ar: 'موجود وسليم', en: 'Present', fill: '#ffffff', stroke: '#94a3b8' },
  bracketed: { ar: 'مثبت عليه حاصرة', en: 'Bracketed', fill: '#ccfbf1', stroke: '#0f766e' },
  restored: { ar: 'ترميم / حشوة', en: 'Restored', fill: '#e0f2fe', stroke: '#0284c7' },
  caries: { ar: 'تسوس', en: 'Caries', fill: '#fef3c7', stroke: '#d97706' },
  unerupted: { ar: 'غير بازغ', en: 'Unerupted', fill: '#f1f5f9', stroke: '#64748b' },
  impacted: { ar: 'منطمر', en: 'Impacted', fill: '#ede9fe', stroke: '#7c3aed' },
  extract_planned: { ar: 'مخطط للخلع', en: 'Extract Planned', fill: '#fee2e2', stroke: '#dc2626' },
  missing: { ar: 'مفقود', en: 'Missing', fill: '#f8fafc', stroke: '#cbd5e1' },
};

const UPPER_QUAD = ['18', '17', '16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26', '27', '28'];
const LOWER_QUAD = ['48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38'];

export const FdiToothChart: React.FC<FdiToothChartProps> = ({ chart, lang, readOnly, onChange }) => {
  const [selectedFdi, setSelectedFdi] = useState<string>('11');

  const current = chart[selectedFdi] || { fdi: selectedFdi, status: 'present' as ToothStatus, note: '' };

  const updateTooth = (fdi: string, patch: Partial<ToothChartEntry>) => {
    if (readOnly) return;
    onChange({
      ...chart,
      [fdi]: { ...(chart[fdi] || { fdi, status: 'present', note: '' }), ...patch },
    });
  };

  const renderRow = (fdis: string[], isUpper: boolean) => (
    <div
      data-testid={isUpper ? 'fdi-upper-arch' : 'fdi-lower-arch'}
      className="grid grid-cols-[repeat(16,minmax(36px,1fr))] gap-1 min-w-[680px]"
      dir="ltr"
    >
      {fdis.map((fdi, idx) => {
        const entry = chart[fdi] || { fdi, status: 'present' as ToothStatus, note: '' };
        const meta = STATUS_META[entry.status];
        const isSelected = selectedFdi === fdi;
        const isMidline = idx === 7;
        return (
          <button
            key={fdi}
            type="button"
            onClick={() => setSelectedFdi(fdi)}
            title={`FDI #${fdi} — ${lang === 'ar' ? meta.ar : meta.en}${entry.note ? ` (${entry.note})` : ''}`}
            className={`group relative flex flex-col items-center justify-center p-1 rounded-md border transition-colors ${
              isMidline ? 'me-2 after:content-[""] after:absolute after:-right-1.5 after:top-1 after:bottom-1 after:w-px after:bg-slate-300' : ''
            } ${isSelected ? 'border-teal-700 bg-teal-50/90 ring-1 ring-teal-600/40' : 'border-transparent hover:border-slate-200 hover:bg-white'}`}
          >
            {isUpper && <span className="text-[11px] font-mono font-semibold tabular-nums text-slate-700 mb-0.5">{fdi}</span>}
            <svg width="28" height="36" viewBox="0 0 28 36" className="shrink-0">
              {/* Anatomical root hint */}
              <path
                d={isUpper ? 'M10 12 L12 3 L16 3 L18 12 Z' : 'M10 24 L12 33 L16 33 L18 24 Z'}
                fill={entry.status === 'missing' ? 'transparent' : '#e2e8f0'}
                stroke={isSelected ? '#0f766e' : meta.stroke}
                strokeWidth="1"
                strokeDasharray={entry.status === 'unerupted' || entry.status === 'impacted' ? '2 2' : undefined}
              />
              {/* Crown silhouette */}
              <rect
                x="4"
                y={isUpper ? 11 : 5}
                width="20"
                height="20"
                rx="6"
                fill={meta.fill}
                stroke={isSelected ? '#0f766e' : meta.stroke}
                strokeWidth={isSelected ? 2 : 1.5}
                strokeDasharray={entry.status === 'unerupted' ? '3 2' : undefined}
              />
              {entry.status === 'missing' && (
                <path d="M7 8 L21 28 M21 8 L7 28" stroke="#94a3b8" strokeWidth="1.6" />
              )}
              {entry.status === 'extract_planned' && (
                <path d="M8 14 L20 26 M20 14 L8 26" stroke="#dc2626" strokeWidth="1.8" />
              )}
              {entry.status === 'bracketed' && (
                <>
                  <line x1="2" y1={isUpper ? 21 : 15} x2="26" y2={isUpper ? 21 : 15} stroke="#0f766e" strokeWidth="1.3" />
                  <rect x="10" y={isUpper ? 17.5 : 11.5} width="8" height="7" rx="1.2" fill="#0f766e" />
                </>
              )}
              {entry.status === 'caries' && (
                <circle cx="14" cy={isUpper ? 21 : 15} r="3.5" fill="#d97706" />
              )}
              {entry.status === 'restored' && (
                <rect x="10" y={isUpper ? 17 : 11} width="8" height="6" rx="2" fill="#0284c7" opacity="0.75" />
              )}
              {entry.note && <circle cx="22" cy="7" r="3.2" fill="#0284c7" stroke="#ffffff" strokeWidth="1" />}
            </svg>
            {!isUpper && <span className="text-[11px] font-mono font-semibold tabular-nums text-slate-700 mt-0.5">{fdi}</span>}
          </button>
        );
      })}
    </div>
  );

  const notedTeeth = Object.values(chart).filter((t) => t.note.trim() || t.status !== 'present');

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">
            {tr(lang, 'مخطط الأسنان التفاعلي (ترقيم FDI)', 'Interactive Dental Chart (FDI Notation)')}
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            {tr(lang, 'انقر على أي سن لتحديد حالته السريرية وربط ملاحظة مخصصة به', 'Select any tooth to assign clinical status and tooth-specific notes')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
          {(['present', 'bracketed', 'restored', 'caries', 'impacted', 'extract_planned', 'missing'] as ToothStatus[]).map((st) => (
            <span key={st} className="inline-flex items-center gap-1.5">
              <span
                className="w-2.5 h-2.5 rounded-sm border inline-block"
                style={{ backgroundColor: STATUS_META[st].fill, borderColor: STATUS_META[st].stroke }}
              />
              <span>{lang === 'ar' ? STATUS_META[st].ar : STATUS_META[st].en}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto pb-2" data-testid="fdi-tooth-chart">
        <div className="space-y-2 border border-slate-200 rounded-lg p-3 bg-slate-50/60 min-w-[708px]">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 px-1" dir="ltr">
            <span>{tr(lang, 'الربع الأول · علوي أيمن (18–11)', 'Q1 · Upper Right (18–11)')}</span>
            <span className="text-teal-700 font-bold">{tr(lang, 'خط الوسط', 'Midline')}</span>
            <span>{tr(lang, 'الربع الثاني · علوي أيسر (21–28)', 'Q2 · Upper Left (21–28)')}</span>
          </div>
          {renderRow(UPPER_QUAD, true)}
          <div className="border-t-2 border-dashed border-slate-300 my-1" />
          {renderRow(LOWER_QUAD, false)}
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 px-1" dir="ltr">
            <span>{tr(lang, 'الربع الرابع · سفلي أيمن (48–41)', 'Q4 · Lower Right (48–41)')}</span>
            <span className="text-teal-700 font-bold">{tr(lang, 'خط الوسط', 'Midline')}</span>
            <span>{tr(lang, 'الربع الثالث · سفلي أيسر (31–38)', 'Q3 · Lower Left (31–38)')}</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100 items-start">
        <div className="md:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900 font-mono tabular-nums">
              {tr(lang, `السن المحدد: FDI #${selectedFdi}`, `Selected Tooth: FDI #${selectedFdi}`)}
            </span>
            <span className="text-xs text-slate-500">
              {lang === 'ar' ? STATUS_META[current.status].ar : STATUS_META[current.status].en}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(STATUS_META) as ToothStatus[]).map((st) => (
              <button
                key={st}
                type="button"
                disabled={readOnly}
                onClick={() => updateTooth(selectedFdi, { status: st })}
                className={`px-2.5 py-1.5 text-xs rounded-md border transition-colors ${
                  current.status === st
                    ? 'bg-teal-700 text-white border-teal-700 font-medium'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {lang === 'ar' ? STATUS_META[st].ar : STATUS_META[st].en}
              </button>
            ))}
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-slate-700">
                {tr(lang, `ملاحظة سريرية للسن #${selectedFdi}`, `Clinical Note for Tooth #${selectedFdi}`)}
              </label>
              {!readOnly && (
                <select
                  value=""
                  onChange={(e) => {
                    const idx = e.target.value;
                    if (!idx) return;
                    const preset = FDI_NOTE_PRESETS[Number(idx)];
                    if (!preset) return;
                    const text = lang === 'ar' ? preset.ar : preset.en;
                    updateTooth(selectedFdi, {
                      note: current.note.trim() ? `${current.note.trim()} — ${text}` : text,
                    });
                  }}
                  className="px-2 py-1 text-[11px] bg-slate-50 border border-slate-300 rounded-md text-slate-700"
                >
                  <option value="">{tr(lang, '+ ملاحظة سريعة للسن...', '+ Quick tooth note...')}</option>
                  {FDI_NOTE_PRESETS.map((p, idx) => (
                    <option key={idx} value={String(idx)}>
                      {lang === 'ar' ? p.ar : p.en}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <input
              type="text"
              disabled={readOnly}
              value={current.note}
              onChange={(e) => updateTooth(selectedFdi, { note: e.target.value })}
              placeholder={tr(lang, 'مثال: ميلان حنكي، تآكل مينا، دوران 15 درجة...', 'e.g. Palatal displacement, rotation 15 deg...')}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 max-h-44 overflow-y-auto">
          <p className="text-xs font-semibold text-slate-800 mb-2">
            {tr(lang, 'الأسنان ذات الملاحظات أو الحالات الخاصة', 'Teeth with Recorded Findings')}
          </p>
          {notedTeeth.length === 0 ? (
            <p className="text-xs text-slate-500">{tr(lang, 'جميع الأسنان مسجلة كحاضرة سليمة.', 'All teeth marked present.')}</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {notedTeeth.map((t) => (
                <li key={t.fdi}>
                  <button
                    type="button"
                    onClick={() => setSelectedFdi(t.fdi)}
                    className="w-full text-start hover:bg-white px-2 py-1 rounded transition-colors flex items-baseline gap-2"
                  >
                    <span className="font-mono font-semibold text-teal-800 tabular-nums">#{t.fdi}</span>
                    <span className="text-slate-700 truncate">
                      {lang === 'ar' ? STATUS_META[t.status].ar : STATUS_META[t.status].en}
                      {t.note ? ` — ${t.note}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
