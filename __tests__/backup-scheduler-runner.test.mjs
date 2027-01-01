import { describe, expect, it } from "vitest";
import { classifyBackupResponse, runBackupScheduler } from "../scripts/run-backup-scheduler.mjs";

const now = Date.parse("2027-01-01T00:05:00Z");
const backup = {
  status: "verified", triggerType: "scheduled", createdAt: "2027-01-01T00:00:00Z",
  archiveSha256: "a".repeat(64), archiveBytes: 4, documentCount: 1,
};
const body = { ok: true, ran: true, backup, scheduleDayClaim: "claimed", replicationStatus: "partial" };

describe("external scheduler evidence protocol", () => {
  it("only confirmed scheduled archives are successful; replication is independent", () => {
    expect(classifyBackupResponse(200, body, now)).toMatchObject({
      status: "verified", reason: "scheduled-archive-verified", replicationStatus: "partial",
      archiveBytes: 4, archiveSha256: backup.archiveSha256,
    });
    for (const patch of [
      { status: "failed" }, { triggerType: "manual" }, { archiveSha256: "bad" },
      { archiveBytes: 0 }, { documentCount: -1 }, { createdAt: "2027-01-01T01:00:00Z" },
    ]) expect(classifyBackupResponse(200, { ...body, backup: { ...backup, ...patch } }, now).status).toBe("failed");
    expect(classifyBackupResponse(200, { ...body, scheduleDayClaim: "failed" }, now).status).toBe("failed");
    expect(classifyBackupResponse(200, { ...body, ok: false }, now).status).toBe("failed");
    expect(classifyBackupResponse(500, body, now).status).toBe("failed");
  });
  it("idempotent/not-due skips are NOT new verified archives", () => {
    for (const reason of ["already-ran", "already-scheduled", "not-due"]) {
      expect(classifyBackupResponse(200, { ok: true, ran: false, reason }, now)).toEqual({ status: "skipped", reason });
    }
    for (const reason of ["schedule-disabled", "backup-disabled", "in-progress", "misconfigured"]) {
      expect(classifyBackupResponse(200, { ok: true, ran: false, reason }, now).status).toBe("failed");
    }
  });
  it("mocked request uses Bearer POST, rejects redirects, and does not log/return raw response", async () => {
    const token = "SYNTHETIC-SECRET";
    const url = "https://example.invalid/api/internal/backup/run";
    const currentBody = { ...body, backup: { ...backup, createdAt: new Date().toISOString(), message: token } };
    const confirmed = await runBackupScheduler({
      url, token, fetchImpl: async (target, options) => {
        expect(String(target)).toBe(url);
        expect(options.method).toBe("POST");
        expect(options.redirect).toBe("error");
        expect(options.headers.Authorization).toBe("Bearer " + token);
        return Response.json(currentBody);
      },
    });
    expect(confirmed.status).toBe("verified");
    expect(JSON.stringify(confirmed)).not.toContain(token);
    expect(await runBackupScheduler({ url, token, fetchImpl: async () => { throw new Error(token); } }))
      .toEqual({ status: "failed", reason: "transport-error" });
    expect(await runBackupScheduler({ url, token, fetchImpl: async () => new Response(token, { status: 401 }) }))
      .toEqual({ status: "failed", reason: "http-error", httpStatus: 401 });
    expect(await runBackupScheduler({ url, token, fetchImpl: async () => new Response(token) }))
      .toEqual({ status: "failed", reason: "invalid-response" });
    expect(await runBackupScheduler({ url, token, fetchImpl: async () => new Response("x".repeat(33 * 1024)) }))
      .toEqual({ status: "failed", reason: "invalid-response" });
  });
  it("invalid URL does not send a token; timeout fails with no raw error", async () => {
    const fetchImpl = async () => { throw new DOMException("SYNTHETIC-SECRET", "TimeoutError"); };
    expect(await runBackupScheduler({ url: "https://example.invalid/wrong", token: "x", fetchImpl })).toEqual({
      status: "failed", reason: "runner-misconfigured",
    });
    expect(await runBackupScheduler({ url: "https://example.invalid/api/internal/backup/run", token: "x", fetchImpl })).toEqual({
      status: "failed", reason: "timeout",
    });
  });
});