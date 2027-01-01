// Repository-owned runner candidate. No origin/secret defaults, no archive data or raw response logs.
// The operator must separately approve and validate any Railway service replacement.
import { pathToFileURL } from "node:url";

const MAX_RESPONSE_BYTES = 32 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const SKIPS = new Set(["not-due", "already-ran", "already-scheduled"]);
const DISABLED = new Set(["backup-disabled", "schedule-disabled"]);
function result(status, reason, evidence = {}) {
  return { status, reason, ...evidence };
}

export function classifyBackupResponse(httpStatus, body, now = Date.now()) {
  if (httpStatus !== 200) return result("failed", "http-error", { httpStatus });
  if (!body || typeof body !== "object" || body.ok !== true) return result("failed", "invalid-response");
  if (body.ran === false) {
    if (SKIPS.has(body.reason)) return result("skipped", body.reason);
    if (DISABLED.has(body.reason)) return result("failed", body.reason);
    if (body.reason === "in-progress") return result("failed", "in-progress");
    return result("failed", "unconfirmed-run");
  }
  const backup = body.backup;
  if (body.ran !== true || !backup || backup.triggerType !== "scheduled"
      || backup.status !== "verified" || body.scheduleDayClaim !== "claimed"
      || typeof backup.createdAt !== "string" || !Number.isFinite(Date.parse(backup.createdAt))
      || Date.parse(backup.createdAt) > now || now - Date.parse(backup.createdAt) > 24 * 60 * 60 * 1000
      || typeof backup.archiveSha256 !== "string" || !SHA256.test(backup.archiveSha256)
      || !Number.isSafeInteger(backup.archiveBytes) || backup.archiveBytes <= 0
      || !Number.isSafeInteger(backup.documentCount) || backup.documentCount < 0) {
    return result("failed", "unconfirmed-run");
  }
  // No raw response, absolute paths, IDs, user details or secrets in the runner logs.
  return result("verified", "scheduled-archive-verified", {
    createdAt: new Date(backup.createdAt).toISOString(),
    archiveSha256: backup.archiveSha256,
    archiveBytes: backup.archiveBytes,
    replicationStatus: ["complete", "partial", "none"].includes(body.replicationStatus) ? body.replicationStatus : "unknown",
  });
}

async function limitedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty response");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("response too large");
      json += decoder.decode(chunk.value, { stream: true });
    }
    json += decoder.decode();
    return JSON.parse(json);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Network dependency is injectable for isolated tests. A run never follows redirects. */
export async function runBackupScheduler({
  url, token, fetchImpl = fetch, timeoutMs = 900_000,
} = {}) {
  let target;
  try {
    target = new URL(url);
    if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash
        || target.pathname !== "/api/internal/backup/run") throw new Error("invalid target");
    if (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token)) throw new Error("missing token");
  } catch {
    return result("failed", "runner-misconfigured");
  }
  try {
    const response = await fetchImpl(target, {
      method: "POST", headers: { Authorization: "Bearer " + token.trim() },
      redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return result("failed", "http-error", { httpStatus: response.status });
    }
    try {
      return classifyBackupResponse(response.status, await limitedJson(response));
    } catch (error) {
      return result("failed", ["TimeoutError", "AbortError"].includes(error?.name) ? "timeout" : "invalid-response");
    }
  } catch (error) {
    return result("failed", ["TimeoutError", "AbortError"].includes(error?.name) ? "timeout" : "transport-error");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify({ event: "backup-runner-start", time: new Date().toISOString() }));
  const outcome = await runBackupScheduler({
    url: process.env.BACKUP_RUN_URL,
    token: process.env.INTERNAL_BACKUP_RUN_TOKEN,
  });
  console.log(JSON.stringify({ event: "backup-runner-finish", ...outcome }));
  process.exitCode = outcome.status === "failed" ? 1 : 0;
}
