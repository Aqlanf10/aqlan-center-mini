import { getRuntimePool, rawConnectionStringFromEnv } from "./runtime-pool";
import { recoverStaffAudits } from "./staff-revocation-delivery";

// Recovery is also attempted synchronously before every central staff permission audit.
export function startStaffAuditRecovery() {
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.USE_LOCAL_DB === "true" || !rawConnectionStringFromEnv()) return;
  async function poll() {
    try {
      const pool = getRuntimePool();
      const result = await pool.query("SELECT to_regclass('staff_revocation_evidence') IS NOT NULL AS ready");
      if (result.rows[0]?.ready) await recoverStaffAudits(pool);
    } catch {
      console.warn("Staff permission audit recovery pending. Will retry.");
    } finally {
      setTimeout(poll, 30000).unref();
    }
  }
  setTimeout(poll, 1000).unref();
}
