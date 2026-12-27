import { NextResponse } from "next/server";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { resolveBackupDirectory } from "@/lib/backupVolume";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readBoundedBody } from "@/lib/http-body";
import { restoreDrillAvailability } from "@/lib/restore/admin";
import { runPeriodicRestoreDrill } from "@/lib/restore/periodic-drill";

export const dynamic = "force-dynamic";

/**
 * نقطة ضرب اختبار الاستعادة الدورية — للمجدول الخارجي حصرًا (Railway Cron أو غيره).
 *
 * ### الأمان والعزل
 *
 *  * سرٌّ مخصص (`INTERNAL_RESTORE_DRILL_TOKEN`) يمر في ترويسة Bearer فقط
 *    وبمقارنة ثابتة الزمن (SHA-256 + timingSafeEqual). التكوين الناقص ⇒ فشل مغلق 503.
 *  * لا كتابة ولا قراءة لقاعدة الإنتاج (`DATABASE_URL`): الاستعادة تتم حصرًا على
 *    `RESTORE_DRILL_DATABASE_URL` المصرَّح به كهدف `staging`/`test` مخصص قابل للمسح،
 *    وتُرفض بنيويًّا عند أي تطابق مع الإنتاج.
 *  * لا `readyForCutover: true` ولا تحويل تلقائي للإنتاج أبدًا.
 *  * الاستجابة معقّمة: لا مسارات، لا أسرار، لا روابط قواعد بيانات.
 */

const INTERNAL_RESTORE_DRILL_TOKEN_ENV = "INTERNAL_RESTORE_DRILL_TOKEN";

const noStore = (body: unknown, status: number): NextResponse =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function bearerSecretMatches(provided: string, expected: string): boolean {
  const providedHash = Buffer.from(createHash("sha256").update(provided, "utf8").digest("hex"), "hex");
  const expectedHash = Buffer.from(createHash("sha256").update(expected, "utf8").digest("hex"), "hex");
  return providedHash.length === expectedHash.length && timingSafeEqual(providedHash, expectedHash);
}

export async function POST(request: Request) {
  // ١) السر: Bearer فقط، بزمنٍ ثابت، والتكوين الناقص فشلٌ مغلق 503.
  const expected = process.env[INTERNAL_RESTORE_DRILL_TOKEN_ENV]?.trim() ?? "";
  if (!expected) {
    return noStore({ ok: false, message: "نقطة اختبار الاستعادة الدورية غير مهيَّأة." }, 503);
  }

  const authorization = request.headers.get("authorization") ?? "";
  const provided = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim()
    : "";
  if (!provided || !bearerSecretMatches(provided, expected)) {
    return noStore({ ok: false, message: "رمز التشغيل غير صحيح." }, 401);
  }

  // ٢) قراءة اختيارية محدودة للجسم (يسمح بـ POST فارغ من المجدول الخارجي).
  let force = false;
  try {
    const raw = await readBoundedBody(request, JSON_BODY_LIMIT_BYTES);
    if (raw.length > 0) {
      const parsed = JSON.parse(raw.toString("utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return noStore({ ok: false, message: "طلب غير صالح." }, 400);
      }
      force = (parsed as Record<string, unknown>).force === true;
    }
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return noStore({ ok: false, message: "طلب غير صالح." }, 400);
  }

  // ٣) التحقق من القرص الدائم وهدف الاستعادة المعزول قبل أي تنفيذ.
  const volumeRoot = process.env.RAILWAY_VOLUME_MOUNT_PATH?.trim() ?? "";
  if (!volumeRoot || !path.isAbsolute(volumeRoot)) {
    return noStore({ ok: false, message: "وجهة النسخ غير مضبوطة." }, 503);
  }

  let backupDir: string;
  try {
    backupDir = resolveBackupDirectory(volumeRoot);
  } catch {
    return noStore({ ok: false, message: "وجهة النسخ غير مضبوطة." }, 503);
  }

  const availability = restoreDrillAvailability(process.env);
  if (!availability.available) {
    return noStore(
      {
        ok: false,
        ran: false,
        reason: availability.reason ?? "unsafe-classification",
        message: "هدف الاستعادة المعزول غير مهيَّأ أو غير آمن.",
      },
      503,
    );
  }

  // ٤) تشغيل الاختبار الدوري لأحدث نسخة Verified (أو تخطّي آمن إن كانت حديثة ومختبرة).
  const result = await runPeriodicRestoreDrill({
    backupDir,
    actor: "scheduled-restore-drill",
    trigger: "scheduled",
    force,
    env: process.env,
  });

  if (result.ok) {
    if (!result.ran) {
      return noStore(
        {
          ok: true,
          ran: false,
          reason: result.reason,
          latestBackupId: result.latestBackupId,
          freshness: result.freshness,
        },
        200,
      );
    }
    return noStore(
      {
        ok: true,
        ran: true,
        readyForCutover: result.drill.readyForCutover,
        cutoverBlocker: result.drill.cutoverBlocker,
        backupId: result.drill.backupId,
        archiveSha256: result.drill.archiveSha256,
        documentsVerified: result.drill.documentsVerified,
        tablesCount: result.drill.tablesCount,
        durationMs: result.drill.durationMs,
        targetEnvironment: result.drill.targetEnvironment,
        triggerType: result.drill.triggerType,
        verificationSummary: result.drill.verificationSummary,
        freshness: result.freshness,
      },
      200,
    );
  }

  const status =
    result.reason === "drill-in-progress"
      ? 409
      : result.reason === "backup-not-found"
        ? 404
        : [
            "missing-target",
            "missing-classification",
            "unsafe-classification",
            "target-not-dedicated",
            "production-collision",
          ].includes(result.reason)
          ? 503
          : 500;

  return noStore(
    {
      ok: false,
      ran: result.ran,
      reason: result.reason,
      latestBackupId: result.latestBackupId,
      freshness: result.freshness,
      message:
        result.reason === "drill-in-progress"
          ? "اختبار استعادة آخر قيد التشغيل حاليًا."
          : "تعذّر إتمام اختبار الاستعادة الدوري على الهدف المعزول.",
    },
    status,
  );
}
