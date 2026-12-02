import { vi } from "vitest";
import type { Pool } from "pg";
import { setOwnerProofPoolForTesting } from "../../lib/owner-proof-runtime";

/** The domain suites isolate the two read-only authority functions. The HTTP fixture uses the real SQL authority. */
export function bindTestStaffOwner(accountId: number, credentialVersion: string) {
  vi.stubEnv("OWNER_PROOF_CLINIC", "staff-tests");
  vi.stubEnv("OWNER_PROOF_ENVIRONMENT", "isolated");
  const generation = "1";
  const query = async (sql: string, args: readonly unknown[] = []) => {
    if (sql.includes("owner_proof.bound_owner_account") && args[0] === "staff-tests" && args[1] === "isolated")
      return { rows: [{ owner_account_id: accountId, binding_version: generation }] };
    if (sql.includes("owner_proof.current_binding") && args[0] === "staff-tests" && args[1] === "isolated")
      return { rows: [{ version: args[2] === accountId && args[3] === credentialVersion ? generation : null }] };
    if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
    throw new Error("Unexpected owner proof query");
  };
  setOwnerProofPoolForTesting({ query, connect: async () => ({ query, release() {} }) } as unknown as Pool);
}
