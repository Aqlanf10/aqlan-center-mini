import "server-only";
import { Pool } from "pg";
import { sessionCredentialVersion } from "../auth";
import { resolveOwnerProofConfig, sslForProofUrl } from "../owner-proof-runtime";
import { revalidateSessionInTransaction } from "../session";
import type { InventoryTargetProof } from "./stage-reference";

let authorityPool: Pool | undefined;
let authorityUrl = "";

// This rehearsed adapter uses the existing external owner custodian, and is never
// selected by the application's normal inventory flag alone.
export async function withStageInventoryTargetProof<T>(work: (proof?: InventoryTargetProof) => Promise<T>): Promise<T> {
  if (process.env.INVENTORY_TARGET_REHEARSAL !== "local-synthetic") return work();
  const config = resolveOwnerProofConfig();
  if (config.kind !== "configured") return work();
  const { clinic, environment, redeemerUrl } = config.config;
  const loopback = (raw: string) => {
    const url = new URL(raw);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      && [...url.searchParams].every(([name, value]) => name === "sslmode" && value === "disable");
  };
  if (!loopback(process.env.DATABASE_URL ?? "") || !loopback(redeemerUrl)) return work();
  if (redeemerUrl !== authorityUrl || !authorityPool) {
    const previous = authorityPool;
    authorityPool = new Pool({connectionString:redeemerUrl, ssl:sslForProofUrl(redeemerUrl), max:5, connectionTimeoutMillis:4000});
    authorityPool.on("error", () => {});
    authorityUrl = redeemerUrl;
    if (previous) void previous.end();
  }
  const independent = await authorityPool.connect();
  try {
    await independent.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await independent.query("SET LOCAL lock_timeout='4s'");
    let verifiedAnchor: string | undefined;
    const result = await work({
      async current(client, signed) {
        const session = await revalidateSessionInTransaction(signed, client);
        if (!session?.credentialVersion) return null;
        // Read the database catalog, never the session-controlled custom GUC.
        const { rows: [target] } = await client.query<{anchor:string; cluster_id:string; database_oid:number}>(`
          SELECT split_part(setting,'=',2) AS anchor, (pg_control_system()).system_identifier::text AS cluster_id, d.oid AS database_oid
          FROM pg_catalog.pg_database d JOIN pg_catalog.pg_db_role_setting s ON s.setdatabase=d.oid AND s.setrole=0
          CROSS JOIN LATERAL unnest(s.setconfig) setting
          WHERE d.datname=current_database() AND split_part(setting,'=',1)='aqlan.inventory_target'`);
        if (!target) return null;
        const { rows: [binding] } = await independent.query("SELECT owner_account_id FROM owner_proof.bound_owner_account($1,$2)",[clinic,environment]);
        if (!binding) return null;
        const {rows:[owner]} = await client.query<{password_hash:string}>(
          "SELECT password_hash FROM users WHERE id=$1 AND role='admin' AND is_active FOR SHARE",[binding.owner_account_id]);
        if (!owner) return null;
        const {rows:[claims]} = await independent.query<{realm:string; subject:string; generation:string}>(
          "SELECT * FROM owner_proof.inventory_current($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [clinic,environment,target.anchor,target.cluster_id,target.database_oid,session.userId,session.credentialVersion,
            binding.owner_account_id,sessionCredentialVersion(owner.password_hash)]);
        if (!claims) return null;
        verifiedAnchor = target.anchor;
        return {realmId:claims.realm,subjectId:claims.subject,generation:claims.generation};
      },
      async verifyHistorical(_client, _session, original, current) {
        if (!verifiedAnchor || original.authority.realmId !== current.realmId || original.authority.subjectId !== current.subjectId) return false;
        const {rows:[row]} = await independent.query("SELECT owner_proof.inventory_historical($1,$2) AS known",
          [verifiedAnchor,original.authority.generation]);
        return row?.known === true;
      },
    });
    await independent.query("COMMIT");
    return result;
  } catch (error) {
    await independent.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    independent.release();
  }
}
