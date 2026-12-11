/**
 * تصدير CSV — المنطق الخالص.
 *
 * الغرض ليس التقارير: التقارير في الشاشات. الغرض **نسخة احتياطية يقرأها إنسان** وملف
 * يُرحَّل به إلى برنامج آخر. بيانات عيادة تعمل أربعة أشهر بلا ملف يخرج منها رهانٌ على
 * ألّا يخطئ أحد — والرهان يُخسر.
 */

/**
 * يهيّئ خلية واحدة.
 *
 * ثلاثة أشياء تُفسد ملف CSV صامتًا: فاصلة داخل النص فتُقسم الخلية عمودين، وسطر جديد
 * داخل ملاحظة فيُقسم الصف صفّين، وعلامة اقتباس فتُنهي الخلية في منتصفها. الاقتباس
 * المزدوج يعالجها كلها.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = String(value);
  // Quoting a CSV cell alone does not prevent spreadsheet formula execution.
  // Inspect a normalized copy only; never normalize the exported patient text.
  const probe = raw.normalize("NFKC");
  const formulaLike = /^[\p{White_Space}\p{Cf}\p{Cc}]*[=+\-@]/u.test(probe)
    || /^[\p{White_Space}\p{Cf}]*[\t\r\n]/u.test(probe);
  // PostgreSQL may return signed numeric amounts as strings. A plain negative
  // decimal has no executable expression; preserve it for financial totals.
  const plainNegative = /^-\d+(?:\.\d+)?$/.test(raw);
  const text = typeof value === "string" && formulaLike && !plainNegative
    ? "'" + raw
    : raw;
  if (!/[",\n\r]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

export function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(",");
}

/**
 * ملف CSV كامل — بعلامة ترتيب البايتات (BOM).
 *
 * بلا BOM تفتح Excel الملف العربي حروفًا مشوّهة («ÙØ±ÙŠØ¶»)، فيظنّ صاحب العيادة أن
 * البيانات تلفت. ثلاثة بايتات تمنع ذلك.
 *
 * ونهايات الأسطر `\r\n` لا `\n`: هي ما تتوقعه برامج الجداول على ويندوز، وهو نظام
 * الجهاز في العيادة.
 */
export function csvFile(headers: string[], rows: unknown[][]): string {
  const lines = [csvRow(headers), ...rows.map(csvRow)];
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** اسم ملف آمن: بلا مسافات ولا حروف تكسر رأس التنزيل. */
export function exportFileName(table: string, from: string, to: string): string {
  return `aqlan-${table}-${from}-to-${to}.csv`;
}
