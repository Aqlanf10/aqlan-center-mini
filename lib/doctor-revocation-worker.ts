import { getRuntimePool, rawConnectionStringFromEnv } from "./runtime-pool";
import { recoverDoctorAudits } from "./doctor-revocation-delivery";

// Recovery is also attempted synchronously before every doctor permission audit.
export function startDoctorAuditRecovery() {
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.USE_LOCAL_DB === "true" || !rawConnectionStringFromEnv()) return;
  async function poll() {
    try {
      const pool = getRuntimePool();
      const result = await pool.query("SELECT to_regclass('doctor_revocation_evidence') IS NOT NULL AS ready");
      if (result.rows[0]?.ready) await recoverDoctorAudits(pool);
    } catch {
      console.warn("Doctor permission audit recovery pending. Will retry.");
    } finally {
      setTimeout(poll, 30000).unref();
    }
  }
  setTimeout(poll, 1000).unref();
}
