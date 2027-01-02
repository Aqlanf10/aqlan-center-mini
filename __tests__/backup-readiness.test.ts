import { afterEach, beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import os from "node:os";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { backupStateDir, resolveBackupDirectory } from "@/lib/backupVolume";
import { readBackupReadiness } from "@/lib/backup-readiness";
import type { BackupRunConfig } from "@/lib/backupConfig";

const now = new Date("2027-01-01T04:00:00Z"); // 07:00 Aden: today's 03:00 + grace elapsed
const config: BackupRunConfig = {
  backupEnabled: true, scheduleEnabled: true, scheduleTime: "03:00", scheduleTimeZone: "Asia/Aden",
  retentionDailyCount: 7, retentionWeeklyCount: 4,
  destinations: { railwayVolume: true, googleDrive: false, s3: false },
};
const archiveId = "production-backup-20270101-000000-000-abcd1234-abcd1234.tar.gz";
const sha = "a".repeat(64);
const record = {
  backupId: archiveId, archiveSha256: sha, databaseSha256: "b".repeat(64),
  archiveBytes: 4, createdAt: "2027-01-01T00:00:00Z", documentCount: 1,
  triggerType: "scheduled", status: "verified",
};
const restored = {
  backupId: archiveId, archiveSha256: sha, targetEnvironment: "test",
  status: "restored", completedAt: "2027-01-01T02:00:00Z", documentsVerified: 1, tablesCount: 20,
};

describe("truthful backup readiness from persisted evidence", () => {
  let volumeRoot: string;
  let backupDir: string;
  let stateDir: string;
  beforeEach(async () => {
    volumeRoot = await mkdtemp(path.join(os.tmpdir(), "backup-readiness-"));
    backupDir = resolveBackupDirectory(volumeRoot);
    stateDir = backupStateDir(backupDir);
    await mkdir(path.join(stateDir, "schedule-days"), { recursive: true });
  });
  afterEach(async () => {
    await rm(volumeRoot, { recursive: true, force: true });
  });
  const read = () => readBackupReadiness({ volumeRoot, baseConfig: config, now });
  async function history(records: unknown[]) {
    await writeFile(path.join(stateDir, "history.json"), JSON.stringify({ records }));
  }
  async function claim() {
    await writeFile(path.join(stateDir, "schedule-days", "2027-01-01.json"), JSON.stringify({
      date: "2027-01-01", backupId: archiveId, recordedAt: "2027-01-01T00:05:00Z",
    }));
  }
  async function createWitness() {
    // This is a metadata/readiness test, NOT a real archive integrity or restore test.
    await writeFile(path.join(backupDir, archiveId), "abcd");
    await history([record]);
  }
  it("absence is unknown, not a green backup/restore indication", async () => {
    const actual = await read();
    expect(actual.archive.status).toBe("warn");
    expect(actual.schedule.status).toBe("warn");
    expect(actual.restore.status).toBe("warn");
  });
  it("unreadable/corrupt metadata cannot become a successful witness", async () => {
    await writeFile(path.join(stateDir, "history.json"), "{bad");
    const actual = await read();
    expect(actual.archive.status).toBe("warn");
    expect(actual.archive.description).toContain("تعذّر");
    expect(actual.schedule.status).not.toBe("pass");
    expect(actual.restore.status).not.toBe("pass");
  });
  it("fresh recorded file can pass locally, but without claim or restore evidence both remain warnings", async () => {
    await createWitness();
    const actual = await read();
    expect(actual.archive.status).toBe("pass");
    expect(actual.archive.description).toContain("4 ساعة");
    expect(actual.schedule.status).toBe("warn");
    expect(actual.restore.status).toBe("warn");
  });
  it("fresh exact scheduled and isolated restored evidence can independently pass", async () => {
    await createWitness();
    await claim();
    await writeFile(path.join(stateDir, "restore-drill-state.json"), JSON.stringify(restored));
    const actual = await read();
    expect([actual.archive.status, actual.schedule.status, actual.restore.status]).toEqual(["pass", "pass", "pass"]);
    const json = JSON.stringify(actual);
    expect(json).not.toContain(archiveId);
    expect(json).not.toContain(sha);
    expect(json).not.toContain(volumeRoot);
  });
  it("old copy warns and a newer failed attempt is explicitly not successful", async () => {
    await writeFile(path.join(backupDir, archiveId), "abcd");
    await history([{ ...record, createdAt: "2026-12-29T00:00:00Z" }]);
    expect((await read()).archive.status).toBe("warn");
    await history([{ ...record, createdAt: "2026-12-29T00:00:00Z" },
      { status: "failed", createdAt: "2027-01-01T02:00:00Z" }]);
    expect((await read()).archive.status).toBe("fail");
  });
  it("missing, truncated, symlink and tombstoned files cannot pass", async () => {
    await history([record]);
    await claim();
    expect((await read()).archive.status).toBe("fail");
    await writeFile(path.join(backupDir, archiveId), "abc");
    expect((await read()).archive.status).toBe("fail");
    await rm(path.join(backupDir, archiveId));
    await writeFile(path.join(backupDir, "other"), "abcd");
    await symlink(path.join(backupDir, "other"), path.join(backupDir, archiveId));
    expect((await read()).archive.status).toBe("fail");
    await history([{ ...record, deletedAt: "2027-01-01T01:00:00Z" }]);
    expect((await read()).archive.status).toBe("warn");
  });
  it("future time, corrupt marker, and manual backup cannot become a scheduled success", async () => {
    await createWitness();
    await claim();
    await history([{ ...record, createdAt: "2027-01-02T00:00:00Z" }]);
    expect((await read()).archive.status).toBe("warn");
    await history([{ ...record, triggerType: "manual" }]);
    expect((await read()).schedule.status).toBe("warn");
    await history([record]);
    await writeFile(path.join(stateDir, "schedule-days", "2027-01-01.json"), "{bad");
    expect((await read()).schedule.status).toBe("warn");
  });
  it("mismatched digest/target/count, and failed newer restore do not pass", async () => {
    await createWitness();
    for (const changed of [
      { archiveSha256: "c".repeat(64) }, { targetEnvironment: "production" }, { documentsVerified: 0 },
    ]) {
      await writeFile(path.join(stateDir, "restore-drill-state.json"), JSON.stringify({ ...restored, ...changed }));
      expect((await read()).restore.status).toBe("warn");
    }
    await writeFile(path.join(stateDir, "restore-drill-state.json"), JSON.stringify({
      ...restored, status: "failed", completedAt: "2027-01-01T03:00:00Z",
    }));
    expect((await read()).restore.status).toBe("fail");
  });
  it("disabled or unreadable configuration never asserts scheduling is active", async () => {
    await createWitness();
    await claim();
    const disabled = await readBackupReadiness({ volumeRoot, baseConfig: { ...config, scheduleEnabled: false }, now });
    expect(disabled.schedule.status).toBe("warn");
    const unknown = await readBackupReadiness({ volumeRoot, baseConfig: null, now });
    expect(unknown.schedule.status).toBe("warn");
  });
});