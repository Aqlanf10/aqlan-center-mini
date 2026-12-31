import { ensureSchema, getPool, recordAudit, type DbClient } from "../db";
import { withTransaction } from "../transactions";

// ── نسب إهلاك المواد (من مستودع الوكيل الآخر) ────────────────────────────────

export interface MaterialRateRow {
  category: string;
  rateBp: number;
  updatedBy: string;
  updatedAt: string;
}

/** النسب المحدَّدة — لكل تخصصٍ سطر، وما لا سطر له لا يُخصم ويُقال عدده. */
export async function listMaterialRates(): Promise<MaterialRateRow[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    category: string; rate_bp: number; updated_by: string; updated_at: Date;
  }>(
    `SELECT category, rate_bp, updated_by, updated_at FROM material_rates
      ORDER BY category`,
  );
  return rows.map((row) => ({
    category: row.category,
    rateBp: Number(row.rate_bp),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at.toISOString(),
  }));
}

/** خريطة النسب — للاستهلاك الحسابي داخل تقرير العمولات. */
export async function materialRatesMap(): Promise<Map<string, number>> {
  const rates = await listMaterialRates();
  return new Map(rates.map((rate) => [rate.category, rate.rateBp]));
}

/**
 * (P1.10 + P1-FIX-6) النسب **كما كانت سارية** في لحظةٍ معيّنة — من سجل التاريخ
 * الفعّال (material_rate_history)، لا من الإعداد الحيّ.
 *
 * النموذج المحاسبي المعتمد: سجل append-only فعلي — كل تغيير صف جديد بسريان
 * TIMESTAMPTZ لِلحظة كتابته، بلا UNIQUE يومي وبلا ON CONFLICT DO UPDATE —
 * وتقرير العمولة يحلّ النسبة **بترويخ حدث التحصيل نفسه** (وقت الدفعة)، لا
 * النسبة السارية في نهاية مدى التقرير: تعديل النسبة يسري من لحظته فصاعدًا
 * فلا يُعيد تسعير أحداث سابقة. ما قبل أول سجل تاريخ (ما قبل تطبيق P1) يظهر
 * «غير مقيَّم» — لا نختلق نسبًا رجعيّة لم تُسجَّل يوم وقعت.
 */
export async function materialRatesMapAsOf(asOf: string): Promise<Map<string, number>> {
  await ensureSchema();
  const { rows } = await getPool().query<{ category: string; rate_bp: number }>(
    `SELECT DISTINCT ON (category) category, rate_bp
       FROM material_rate_history
      WHERE effective_from <= $1::timestamptz
      ORDER BY category, effective_from DESC, id DESC`,
    [asOf],
  );
  return new Map(rows.map((row) => [row.category, Number(row.rate_bp)]));
}

/**
 * يكتب نسبة تخصص — أو يمحوها بتمرير `null` (التخصيص بلا نسبةٍ لا يُخصم منه شيء).
 *
 * النقاط تُتحقق في المنطق الخالص (`parseRateBp`) لا هنا: كل رقم يدخل القاعدة
 * عددٌ صحيح بين صفر وعشرة آلاف.
 *
 * (P1.10 + P1-FIX-6) النسبة الحالية وسطر التاريخ يُكتبان في **معاملة واحدة**
 * (لا عمليتين غير ذرتين)، وسطر التاريخ **إدراج صرف append-only**: لا UNIQUE
 * يومي ولا ON CONFLICT DO UPDATE — تغييران في اليوم نفسه (أو الدقيقة نفسها)
 * صفّان، والأحدث هو الساري. الحذف يُسجَّل نسبة صفر سارية من اللحظة — «لا خصم
 * من الآن» — لا محوًا للماضي.
 */
export async function setMaterialRate(input: {
  category: string; rateBp: number | null; actor: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  await ensureSchema();
  const category = input.category.trim().toLowerCase();
  if (!category) return { ok: false, message: "اكتب فئة التخصص." };
  await withTransaction(getPool(), async (client) => {
    if (input.rateBp === null) {
      await client.query(`DELETE FROM material_rates WHERE category = $1`, [category]);
      await client.query(
        `INSERT INTO material_rate_history (category, rate_bp, effective_from, recorded_by)
         VALUES ($1, 0, NOW(), $2)`,
        [category, input.actor],
      );
      return;
    }
    await client.query(
      `INSERT INTO material_rates (category, rate_bp, updated_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (category) DO UPDATE SET
         rate_bp = EXCLUDED.rate_bp, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [category, input.rateBp, input.actor],
    );
    await client.query(
      `INSERT INTO material_rate_history (category, rate_bp, effective_from, recorded_by)
       VALUES ($1, $2, NOW(), $3)`,
      [category, input.rateBp, input.actor],
    );
  });
  void recordAudit(
    input.rateBp === null
      ? {
        action: "material_rate.clear", entity: "material_rates", entityId: 0,
        entityLabel: category, details: { الفئة: category },
        actor: input.actor,
      }
      : {
        action: "material_rate.set", entity: "material_rates", entityId: 0,
        entityLabel: category,
        details: { الفئة: category, النسبة: `${input.rateBp / 100}%` },
        actor: input.actor,
      },
  );
  return { ok: true };
}

/** (P1-FIX-6) سجل النسب كخط زمني لكل فئة — للقراءة وقت الحدث في تقرير العمولة. */
export async function materialRateTimeline(queryRunner?:Pick<DbClient,"query">): Promise<Map<string, Array<{ effectiveFrom: number; rateBp: number }>>> {
  await ensureSchema();
  const { rows } = await (queryRunner??getPool()).query<{ category: string; rate_bp: number; effective_from: Date }>(
    /* الترتيب بالمعرّف عند تساوي السريان: تغييران في اللحظة نفسها — الأحدث إدراجًا هو الساري. */
    `SELECT category, rate_bp, effective_from FROM material_rate_history ORDER BY category, effective_from, id`,
  );
  const timeline = new Map<string, Array<{ effectiveFrom: number; rateBp: number }>>();
  for (const row of rows) {
    const list = timeline.get(row.category) ?? [];
    list.push({ effectiveFrom: new Date(row.effective_from).getTime(), rateBp: Number(row.rate_bp) });
    timeline.set(row.category, list);
  }
  return timeline;
}

/**
 * النسبة السارية لفئة عند لحظة معيّنة — أو null إن لم يكن للفئة تاريخ مسجّل قبلها
 * («غير مقيَّم»: يُقال ولا يُقدَّر بصفرٍ صامت).
 */
export function materialRateAsOf(
  timeline: Map<string, Array<{ effectiveFrom: number; rateBp: number }>>,
  category: string,
  timestampIso: string,
): number | null {
  const list = timeline.get(category);
  if (!list || list.length === 0) return null;
  const at = new Date(timestampIso).getTime();
  let rateBp: number | null = null;
  for (const entry of list) {
    if (entry.effectiveFrom <= at) rateBp = entry.rateBp;
    else break;
  }
  return rateBp;
}
