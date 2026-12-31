import { ensureSchema, getPool, recordAudit, toMinor } from "../db";

export interface Service {
  id: number;
  name: string;
  category: string | null;
  priceMinor: number;
  isActive: boolean;
  sortOrder: number;
  /** سعرٌ قرّره المالك (أو بذرٌ يعمل في الفواتير) — بوابة التسعير. */
  priceConfigured: boolean;
  /** سعرٌ تخميني موسوم — يُنبّه عليه حتى يستبدله المالك فيمسح الوسم. */
  priceProvisional: boolean;
  /** (DAY1) سعرها بالسعودي والدولار كما قرّره المالك — null: يُحوَّل من اليمني بسعر الصرف. */
  priceSarMinor: number | null;
  priceUsdMinor: number | null;
}

interface ServiceRow {
  id: number; name: string; category: string | null;
  price_minor: string; is_active: boolean; sort_order: number;
  price_configured: boolean | null; price_provisional: boolean | null;
  price_sar_minor: string | null; price_usd_minor: string | null;
}

const toService = (row: ServiceRow): Service => ({
  id: row.id,
  name: row.name,
  category: row.category,
  priceMinor: toMinor(row.price_minor),
  isActive: row.is_active,
  sortOrder: row.sort_order,
  priceConfigured: Boolean(row.price_configured),
  priceProvisional: Boolean(row.price_provisional),
  priceSarMinor: row.price_sar_minor === null ? null : toMinor(row.price_sar_minor),
  priceUsdMinor: row.price_usd_minor === null ? null : toMinor(row.price_usd_minor),
});

const SERVICE_COLUMNS = "id, name, category, price_minor, is_active, sort_order, price_configured, price_provisional, price_sar_minor, price_usd_minor";

export async function listServices(includeInactive = false): Promise<Service[]> {
  await ensureSchema();
  const { rows } = await getPool().query<ServiceRow>(
    `SELECT ${SERVICE_COLUMNS} FROM services
      ${includeInactive ? "" : "WHERE is_active"}
      ORDER BY sort_order, name`,
  );
  return rows.map(toService);
}

/** خدمةٌ واحدة من الدليل — لأن سعرًا يأتي من المتصفّح سعرٌ يمكن تغييره في المتصفّح. */
export async function getService(id: number): Promise<Service | null> {
  await ensureSchema();
  const { rows } = await getPool().query<ServiceRow>(
    `SELECT ${SERVICE_COLUMNS} FROM services WHERE id = $1`,
    [id],
  );
  return rows[0] ? toService(rows[0]) : null;
}

export async function createService(input: {
  name: string; category: string | null; priceMinor: number;
  priceSarMinor?: number | null; priceUsdMinor?: number | null;
}): Promise<Service> {
  await ensureSchema();
  const { rows } = await getPool().query<ServiceRow>(
    `INSERT INTO services (name, category, price_minor, price_configured, price_sar_minor, price_usd_minor)
     VALUES ($1, $2::text, $3, $4, $5::bigint, $6::bigint) RETURNING ${SERVICE_COLUMNS}`,
    [input.name, input.category, input.priceMinor, input.priceMinor > 0, input.priceSarMinor ?? null, input.priceUsdMinor ?? null],
  );
  return toService(rows[0]);
}

export async function updateService(id: number, input: {
  name?: string; category?: string | null; priceMinor?: number; isActive?: boolean;
  /** (DAY1) undefined يُبقي، null يمسح (فيعود التحويل بسعر الصرف). */
  priceSarMinor?: number | null; priceUsdMinor?: number | null;
}): Promise<Service | null> {
  await ensureSchema();
  const { rows } = await getPool().query<ServiceRow>(
    `UPDATE services SET
       name             = COALESCE($2::text, name),
       category         = CASE WHEN $3::boolean THEN $4::text ELSE category END,
       price_minor      = COALESCE($5::bigint, price_minor),
       /* يدُ المالك تمسح الوسم التخميني وتُقفل قرار السعر: من عدّل بنفسه فقد
          قرّر — والباقي تخمينٌ يُنتظر قراره. */
       price_configured = CASE WHEN $5::bigint IS NULL THEN price_configured
                                ELSE ($5::bigint > 0) END,
       price_provisional = CASE WHEN $5::bigint IS NULL THEN price_provisional ELSE FALSE END,
       is_active        = COALESCE($6::boolean, is_active),
       price_sar_minor  = CASE WHEN $7::boolean THEN $8::bigint ELSE price_sar_minor END,
       price_usd_minor  = CASE WHEN $9::boolean THEN $10::bigint ELSE price_usd_minor END
     WHERE id = $1
     RETURNING ${SERVICE_COLUMNS}`,
    [
      id, input.name ?? null,
      input.category !== undefined, input.category ?? null,
      input.priceMinor ?? null, input.isActive ?? null,
      input.priceSarMinor !== undefined, input.priceSarMinor ?? null,
      input.priceUsdMinor !== undefined, input.priceUsdMinor ?? null,
    ],
  );
  return rows[0] ? toService(rows[0]) : null;
}

// ── بوابة التسعير (من مستودع الوكيل الآخر) ──────────────────────────────────

export interface ServicePricingStats {
  total: number;
  configured: number;
  provisional: number;
  unpriced: number;
}

/**
 * حال بوابة التسعير — لشاشة الجاهزية وشاشة الأسعار معًا.
 *
 * «غير مسعّرة» هي النشطة فقط: الموقوفة لا تُفوتر فلا تحجب شيئًا.
 */
export async function servicePricingStats(): Promise<ServicePricingStats> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    total: string; configured: string; provisional: string;
  }>(
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE price_configured) AS configured,
            COUNT(*) FILTER (WHERE price_provisional) AS provisional
       FROM services WHERE is_active`,
  );
  const total = Number(rows[0]?.total ?? 0);
  const configured = Number(rows[0]?.configured ?? 0);
  const provisional = Number(rows[0]?.provisional ?? 0);
  return { total, configured, provisional, unpriced: total - configured };
}

/**
 * تسعيرٌ دفعةً واحدة — **كلُّها أو لا شيء منها**.
 *
 * تسعيرُ الدليل واحدةً واحدةً ثمانون حفظًا وثمانون ذهابًا وإيابًا، ومن يبدأه يقف
 * في المنتصف فيبقى نصف الدليل مسعّرًا ونصفه لا — وهي أسوأ حالٍ من الاثنتين.
 * فالدفعة تُقبَل كاملةً مُصدَّرةً من `readPriceBatch` (lib/servicePricing.ts)،
 * ورقمٌ خاطئ في سطرٍ واحد يردّها كلَّها قبل أن تلمس القاعدة.
 */
export async function priceServiceBatch(
  prices: { id: number; priceMinor: number }[],
  actor: string,
): Promise<{ ok: true; updated: number } | { ok: false; message: string }> {
  await ensureSchema();
  if (prices.length === 0) return { ok: false, message: "لا أسعار في الدفعة." };
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows: found } = await client.query<{ id: number; name: string }>(
      `SELECT id, name FROM services WHERE id = ANY($1::int[]) FOR UPDATE`,
      [prices.map((price) => price.id)],
    );
    const nameById = new Map(found.map((row) => [row.id, row.name]));
    for (const price of prices) {
      if (!nameById.has(price.id)) {
        await client.query("ROLLBACK");
        return { ok: false, message: `خدمة رقم ${price.id} غير موجودة.` };
      }
    }
    for (const price of prices) {
      await client.query(
        `UPDATE services SET price_minor = $2, price_configured = TRUE, price_provisional = FALSE
          WHERE id = $1`,
        [price.id, price.priceMinor],
      );
    }
    await client.query("COMMIT");
    void recordAudit({
      action: "services.price_batch", entity: "services", entityId: 0,
      entityLabel: "تسعير دفعة واحدة",
      details: { عدد_الخدمات: prices.length },
      actor,
    });
    return { ok: true, updated: prices.length };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * ملء الأسعار التخمينية — للتجربة وحدها، وتُوسَم بذلك.
 *
 * **وما سُعّر لا يُمسّ**: من سعّر خدمةً بيده قرّر، وكتابةُ تخمينٍ فوقه تمحو قراره.
 */
export async function fillProvisionalServicePrices(
  fills: { id: number; priceMinor: number }[],
  actor: string,
): Promise<{ ok: true; filled: number } | { ok: false; message: string }> {
  await ensureSchema();
  if (fills.length === 0) return { ok: false, message: "لا خدمات بلا سعر تناسب التخميني." };
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const fill of fills) {
      await client.query(
        `UPDATE services SET price_minor = $2, price_provisional = TRUE
          WHERE id = $1 AND NOT price_configured`,
        [fill.id, fill.priceMinor],
      );
    }
    await client.query("COMMIT");
    void recordAudit({
      action: "services.provisional", entity: "services", entityId: 0,
      entityLabel: "أسعار تخمينية موسومة",
      details: { عدد_الخدمات: fills.length },
      actor,
    });
    return { ok: true, filled: fills.length };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
