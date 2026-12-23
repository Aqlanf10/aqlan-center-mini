import { Pool } from "pg";
import type { DbPool } from "./db";
import { assertCorrectDatabaseProject, databaseUrlForProject } from "./database-scope";
import { sslForConnection, stripPgSslQueryParams } from "./db-tls";
import { RUNTIME_DATABASE_URL_ENV_NAMES } from "./env-contract";

// Instrumentation needs the same guarded connection without loading the
// application schema, migration directory reader or embedded database.
let pool: DbPool | null = null;

/**
 * أسماء رابط الاتصال التي قد يضبطها المزوّد.
 *
 * تكامل Neon مع Vercel يضبط `DATABASE_URL`، وتكاملات أخرى تضبط `POSTGRES_URL` أو
 * `POSTGRES_PRISMA_URL`. القراءة من اسم واحد كانت تعني أن يربط المالك القاعدة بنجاح
 * ثم تبقى اللوحة معطّلة بلا سبب ظاهر — فتُقرأ الأسماء المعروفة كلها بالترتيب.
 *
 * (تصحيح مراجعة المالك لـTD-02) القائمة المرجعية انتقلت إلى
 * `RUNTIME_DATABASE_URL_ENV_NAMES` في lib/env-contract.ts — مصدرٌ واحد مُصدَّر
 * يقرؤه التطبيق هنا وتقرؤه بوابة عقد البيئة أيضًا، فلا تنشأ نسختان منجرفتان
 * (كانت البوابة ترى اسمين بينما التطبيق يقرأ أربعة).
 */
const CONNECTION_ENV_NAMES: readonly string[] = RUNTIME_DATABASE_URL_ENV_NAMES;

/** الرابط الخام من البيئة كما هو — تستخدمه أدوات التهيئة قبل توجيه اسم القاعدة. */
export function rawConnectionStringFromEnv(): string | null {
  for (const name of CONNECTION_ENV_NAMES) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  return null;
}

export function connectionStringFromEnv(): string | null {
  const raw = rawConnectionStringFromEnv();
  if (!raw) return null;
  // حاجزُ عزل إلزامي: داخل Railway يُوجَّه الرابط إلى القاعدة المخصّصة
  // aqlan_center_mini_v2 في مشروع المركز حصراً، ويرفض الاتصال بمشروعٍ آخر —
  // وقاعدة `railway` القديمة تبقى دون لمس. محليًّا وCI يمرّ الرابط كما هو.
  return databaseUrlForProject(raw);
}

export function getRuntimePool(createLocalPool?: () => DbPool): DbPool {
  if (pool) return pool;

  assertCorrectDatabaseProject();
  if (process.env.USE_LOCAL_DB === "true") {
    if (process.env.NODE_ENV === "production" || process.env.RAILWAY_PROJECT_ID || !createLocalPool) {
      throw new Error("قاعدة التجربة المحلية غير مسموحة في الإنتاج.");
    }
    pool = createLocalPool();
    return pool;
  }
  const connectionString = connectionStringFromEnv();
  if (!connectionString) {
    throw new Error("DATABASE_URL غير مضبوط. للتجارب فقط استخدم USE_LOCAL_DB=true صراحةً.");
  }
  /* (P1.20) حدود الـpool: السقف من البيئة بقيمة معقولة، والمهلات صريحة —
     اتصالٌ معلّق لا ينتظر إلى الأبد، واستعلامٌ تائه لا يحبس معاملة. لا إعادة
     محاولة تلقائية للكتابات المالية عمدًا (idempotency مسؤولية الطبقة الأعلى
     بمفاتيح صريحة — انظر recordPayment). */
  const poolMax = clampPoolMax(process.env.DB_POOL_MAX);
  const ssl = sslForConnection(connectionString);
  pool = new Pool({
    connectionString: stripPgSslQueryParams(connectionString),
    ssl,
    max: poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
    idle_in_transaction_session_timeout: 60_000,
    application_name: "aqlan-center-mini",
  }) as unknown as DbPool;
  return pool;
}

/** سقف الاتصالات: رقم صحيح بين ١ و٢٠ — وكل ما عداه يعود إلى ٣ الافتراضية. */
function clampPoolMax(raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 20) return 3;
  return value;
}

export async function resetRuntimePoolForTesting(): Promise<void> {
  if (pool) {
    try {
      if (pool.end) await pool.end();
    } catch {}
    pool = null;
  }
}
