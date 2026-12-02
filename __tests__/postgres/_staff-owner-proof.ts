import { vi } from "vitest";
import type { Pool } from "pg";
import { setOwnerProofPoolForTesting } from "../../lib/owner-proof-runtime";

/** The domain suites isolate the two read-only authority functions. The HTTP fixture uses the real SQL authority. */
export function bindTestStaffOwner(accountId: number, credentialVersion: string, generation = "1", scopeGeneration = generation) {
  vi.stubEnv("OWNER_PROOF_CLINIC", "staff-tests");
  vi.stubEnv("OWNER_PROOF_ENVIRONMENT", "isolated");
  const query = async (sql: string, args: readonly unknown[] = []) => {
    if (sql.includes("owner_proof.bound_owner_account") && args[0] === "staff-tests" && args[1] === "isolated")
      return { rows: [{ owner_account_id: accountId, binding_version: scopeGeneration }] };
    if (sql.includes("owner_proof.current_binding") && args[0] === "staff-tests" && args[1] === "isolated")
      return { rows: [{ version: args[2] === accountId && args[3] === credentialVersion ? generation : null }] };
    if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
    throw new Error("Unexpected owner proof query");
  };
  setOwnerProofPoolForTesting({
    connect: async () => {
      let attested = false;
      return {
        query: async (sql: string, args?: readonly unknown[]) => {
          if (sql === "BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED") attested = true;
          if (!attested) throw new Error("Owner proof requires a READ COMMITTED transaction");
          const result = await query(sql, args);
          if (sql === "COMMIT" || sql === "ROLLBACK") attested = false;
          return result;
        },
        release() {},
      };
    },
  } as unknown as Pool);
}
