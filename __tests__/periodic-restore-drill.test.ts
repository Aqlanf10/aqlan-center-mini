import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_RESTORE_DRILL_MAX_AGE_DAYS,
  evaluateRestoreDrillFreshness,
  resolveRestoreDrillMaxAgeDays,
  runPeriodicRestoreDrill,
} from "../lib/restore/periodic-drill";
import {
  RESTORE_DRILL_HISTORY_FILE,
  RESTORE_DRILL_LOCK_FILE,
  readRestoreDrillHistory,
  runAdminRestoreDrill,
  type RestoreDrillState,
} from "../lib/restore/admin";
import { backupStateDir, resolveBackupDirectory } from "../lib/backupVolume";
import { upsertBackupHistoryRecord } from "../lib/backupHistory";
import { POST as internalPeriodicDrillPost } from "../app/api/internal/backup/restore-drill/route";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function sampleDrill(overrides: Partial<RestoreDrillState> = {}): RestoreDrillState {
  return {
    backupId: "production-backup-20261220-020000-000-abc1234-12345678.tar.gz",
    requestedAt: "2026-12-20T02:00:00.000Z",
    completedAt: "2026-12-20T02:01:00.000Z",
    requestedBy: "scheduled-restore-drill",
    triggerType: "scheduled",
    status: "restored",
    targetEnvironment: "staging",
    archiveSha256: "a".repeat(64),
    documentsVerified: 5,
    tablesCount: 60,
    durationMs: 1200,
    readyForCutover: false,
    cutoverBlocker: "numbering-freshness-unverified",
    errorCode: null,
    verificationSummary: null,
    ...overrides,
  };
}

describe("تقييم حداثة ودورية اختبار الاستعادة (evaluateRestoreDrillFreshness)", () => {
  const latestBackup = {
    backupId: "production-backup-20261220-020000-000-abc1234-12345678.tar.gz",
    archiveSha256: "a".repeat(64),
    createdAt: "2026-12-20T02:00:00.000Z",
  };

  it("يرجع no-verified-backup عند غياب أي نسخة Verified", () => {
    const res = evaluateRestoreDrillFreshness({
      latestVerifiedBackup: null,
      lastDrill: null,
      now: new Date("2026-12-27T00:00:00.000Z"),
    });
    expect(res.status).toBe("no-verified-backup");
    expect(res.needsDrill).toBe(false);
    expect(res.latestVerifiedBackupTested).toBe(false);
  });

  it("يرجع never-tested عند وجود نسخة Verified بلا أي اختبار استعادة سابق", () => {
    const res = evaluateRestoreDrillFreshness({
      latestVerifiedBackup: latestBackup,
      lastDrill: null,
      now: new Date("2026-12-27T00:00:00.000Z"),
    });
    expect(res.status).toBe("never-tested");
    expect(res.needsDrill).toBe(true);
    expect(res.latestVerifiedBackupTested).toBe(false);
  });

  it("يرجع fresh حين ينجح الاختبار ضمن الدورية المعتمدة ويطابق أحدث نسخة", () => {
    const res = evaluateRestoreDrillFreshness({
      latestVerifiedBackup: latestBackup,
      lastDrill: sampleDrill(),
      maxAgeDays: 7,
      now: new Date("2026-12-24T00:00:00.000Z"),
    });
    expect(res.status).toBe("fresh");
    expect(res.needsDrill).toBe(false);
    expect(res.latestVerifiedBackupTested).toBe(true);
    expect(res.daysSinceLastSuccess).toBeGreaterThan(3);
    expect(res.daysSinceLastSuccess).toBeLessThan(5);
  });

  it("يرجع due عند انقضاء الدورية (7 أيام) وoverdue عند ضعفها (14 يومًا)", () => {
    const due = evaluateRestoreDrillFreshness({
      latestVerifiedBackup: latestBackup,
      lastDrill: sampleDrill(),
      maxAgeDays: 7,
      now: new Date("2026-12-28T03:00:00.000Z"),
    });
    expect(due.status).toBe("due");
    expect(due.needsDrill).toBe(true);

    const overdue = evaluateRestoreDrillFreshness({
      latestVerifiedBackup: latestBackup,
      lastDrill: sampleDrill(),
      maxAgeDays: 7,
      now: new Date("2027-01-05T03:00:00.000Z"),
    });
    expect(overdue.status).toBe("overdue");
    expect(overdue.needsDrill).toBe(true);
  });

  it("يرجع failed إذا فشلت آخر محاولة بعد آخر نجاح", () => {
    const res = evaluateRestoreDrillFreshness({
      latestVerifiedBackup: latestBackup,
      lastDrill: sampleDrill({
        requestedAt: "2026-12-22T02:00:00.000Z",
        completedAt: "2026-12-22T02:01:00.000Z",
        status: "failed",
        cutoverBlocker: null,
        errorCode: "restore-failed",
      }),
      history: [sampleDrill()],
      now: new Date("2026-12-22T03:00:00.000Z"),
    });
    expect(res.status).toBe("failed");
    expect(res.needsDrill).toBe(true);
    expect(res.lastSuccessBackupId).toBe(latestBackup.backupId);
  });

  it("يقيد RESTORE_DRILL_MAX_AGE_DAYS ضمن النطاق الآمن 1..90", () => {
    expect(resolveRestoreDrillMaxAgeDays({})).toBe(DEFAULT_RESTORE_DRILL_MAX_AGE_DAYS);
    expect(resolveRestoreDrillMaxAgeDays({ RESTORE_DRILL_MAX_AGE_DAYS: "14" })).toBe(14);
    expect(resolveRestoreDrillMaxAgeDays({ RESTORE_DRILL_MAX_AGE_DAYS: "0" })).toBe(1);
    expect(resolveRestoreDrillMaxAgeDays({ RESTORE_DRILL_MAX_AGE_DAYS: "999" })).toBe(90);
    expect(resolveRestoreDrillMaxAgeDays({ RESTORE_DRILL_MAX_AGE_DAYS: "abc" })).toBe(7);
  });
});

describe("قفل التزامن وسجل الاختبارات (restore-drill.lock + restore-drill-history.json)", () => {
  it("يرفض runAdminRestoreDrill عند وجود قفل حيّ لاختبار جارٍ (drill-in-progress)", async () => {
    const volumeRoot = await makeTempDir("aqlan-drill-lock-");
    const backupDir = resolveBackupDirectory(volumeRoot);
    const stateDir = backupStateDir(backupDir);
    await mkdir(stateDir, { recursive: true });

    const backupId = "production-backup-20261226-020000-000-deadbeef-a1b2c3d4.tar.gz";
    await upsertBackupHistoryRecord(backupDir, {
      backupId,
      createdAt: "2026-12-26T02:00:00.000Z",
      triggerType: "scheduled",
      status: "verified",
      archiveSha256: "b".repeat(64),
      archiveBytes: 1024,
      databaseSha256: "c".repeat(64),
      documentCount: 0,
      replicationStatus: "none",
      destinations: [],
    });

    // محاكاة قفل حيّ لعملية أخرى
    await writeFile(
      path.join(stateDir, RESTORE_DRILL_LOCK_FILE),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    );

    const res = await runAdminRestoreDrill({
      backupDir,
      backupId,
      actor: "owner",
      env: {
        DATABASE_URL: "postgres://prod:secret@prod.internal:5432/clinic",
        RESTORE_DRILL_DATABASE_URL: "postgres://drill:secret@drill.internal:5432/restore_drill",
        RESTORE_DRILL_DATABASE_ENVIRONMENT: "staging",
        RESTORE_DRILL_DEDICATED_TARGET: "true",
      },
    });
    expect(res).toEqual({ ok: false, reason: "drill-in-progress" });
  });

  it("يقرأ سجل الاختبارات محصورًا ومرتبًا مع تطبيع ready إلى restored ومنع cutover", async () => {
    const backupDir = await makeTempDir("aqlan-drill-history-");
    const stateDir = backupStateDir(backupDir);
    await mkdir(stateDir, { recursive: true });

    await writeFile(
      path.join(stateDir, RESTORE_DRILL_HISTORY_FILE),
      JSON.stringify({
        version: 1,
        entries: [
          {
            ...sampleDrill({
              backupId: "production-backup-20261201-020000-000-11111111-aaaaaaaa.tar.gz",
              completedAt: "2026-12-01T02:05:00.000Z",
            }),
            status: "ready",
            readyForCutover: true,
          },
          sampleDrill({
            backupId: "production-backup-20261215-020000-000-22222222-bbbbbbbb.tar.gz",
            completedAt: "2026-12-15T02:05:00.000Z",
          }),
        ],
      }),
    );

    const entries = await readRestoreDrillHistory(backupDir);
    expect(entries).toHaveLength(2);
    expect(entries[0].backupId).toContain("20261215");
    expect(entries[1].status).toBe("restored");
    expect(entries[1].readyForCutover).toBe(false);
    expect(entries[1].cutoverBlocker).toBe("numbering-freshness-unverified");
  });

  it("يرفض runPeriodicRestoreDrill الهدف المطابق لقاعدة الإنتاج بنيويًا", async () => {
    const backupDir = await makeTempDir("aqlan-drill-collision-");
    const prod = "postgres://prod:secret@prod.internal:5432/clinic";
    const result = await runPeriodicRestoreDrill({
      backupDir,
      actor: "scheduled-restore-drill",
      env: {
        DATABASE_URL: prod,
        RESTORE_DRILL_DATABASE_URL: prod,
        RESTORE_DRILL_DATABASE_ENVIRONMENT: "staging",
        RESTORE_DRILL_DEDICATED_TARGET: "true",
      },
    });
    expect(result).toEqual({
      ok: false,
      ran: false,
      reason: "production-collision",
      latestBackupId: null,
      freshness: null,
    });
  });
});

describe("عقد نقطة ضرب اختبار الاستعادة الدوري — POST /api/internal/backup/restore-drill", () => {
  it("يفشل مغلقًا 503 عند غياب INTERNAL_RESTORE_DRILL_TOKEN", async () => {
    vi.stubEnv("INTERNAL_RESTORE_DRILL_TOKEN", "");
    const res = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", {
        method: "POST",
        headers: { Authorization: "Bearer anything" },
      }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("يرفض 401 عند غياب Bearer أو عدم تطابق السر", async () => {
    vi.stubEnv("INTERNAL_RESTORE_DRILL_TOKEN", "expected-secret-token-123");
    const missing = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", { method: "POST" }),
    );
    expect(missing.status).toBe(401);

    const wrong = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    expect(wrong.status).toBe(401);
  });

  it("يرفض 400 عند جسم JSON غير صالح و413 عند تجاوز الحد", async () => {
    vi.stubEnv("INTERNAL_RESTORE_DRILL_TOKEN", "expected-secret-token-123");
    const malformed = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", {
        method: "POST",
        headers: { Authorization: "Bearer expected-secret-token-123", "Content-Type": "application/json" },
        body: "{bad-json",
      }),
    );
    expect(malformed.status).toBe(400);

    const huge = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", {
        method: "POST",
        headers: {
          Authorization: "Bearer expected-secret-token-123",
          "Content-Type": "application/json",
          "Content-Length": String(10 * 1024 * 1024),
        },
        body: "{}",
      }),
    );
    expect(huge.status).toBe(413);
  });

  it("يفشل مغلقًا 503 إذا تطابق هدف الاستعادة مع DATABASE_URL الإنتاجي", async () => {
    const volumeRoot = await makeTempDir("aqlan-drill-route-");
    const prod = "postgres://prod:secret@prod.internal:5432/clinic";
    vi.stubEnv("INTERNAL_RESTORE_DRILL_TOKEN", "expected-secret-token-123");
    vi.stubEnv("RAILWAY_VOLUME_MOUNT_PATH", volumeRoot);
    vi.stubEnv("DATABASE_URL", prod);
    vi.stubEnv("RESTORE_DRILL_DATABASE_URL", prod);
    vi.stubEnv("RESTORE_DRILL_DATABASE_ENVIRONMENT", "staging");
    vi.stubEnv("RESTORE_DRILL_DEDICATED_TARGET", "true");

    const res = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", {
        method: "POST",
        headers: { Authorization: "Bearer expected-secret-token-123" },
      }),
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { reason?: string };
    expect(body.reason).toBe("production-collision");
  });

  it("يعيد 200 مع ran=false وreason=no-verified-backup عند عدم وجود نسخ بعد على حجم معزول سليم", async () => {
    const volumeRoot = await makeTempDir("aqlan-drill-route-empty-");
    vi.stubEnv("INTERNAL_RESTORE_DRILL_TOKEN", "expected-secret-token-123");
    vi.stubEnv("RAILWAY_VOLUME_MOUNT_PATH", volumeRoot);
    vi.stubEnv("DATABASE_URL", "postgres://prod:secret@prod.internal:5432/clinic");
    vi.stubEnv("RESTORE_DRILL_DATABASE_URL", "postgres://drill:secret@drill.internal:5432/restore_drill");
    vi.stubEnv("RESTORE_DRILL_DATABASE_ENVIRONMENT", "staging");
    vi.stubEnv("RESTORE_DRILL_DEDICATED_TARGET", "true");

    const res = await internalPeriodicDrillPost(
      new Request("http://localhost/api/internal/backup/restore-drill", {
        method: "POST",
        headers: { Authorization: "Bearer expected-secret-token-123" },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; ran: boolean; reason: string };
    expect(body.ok).toBe(true);
    expect(body.ran).toBe(false);
    expect(body.reason).toBe("no-verified-backup");
  });
});
