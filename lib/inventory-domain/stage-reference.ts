import "server-only";
import type { SessionPayload } from "../auth";
import { getPool, type DbClient } from "../db";
import type { ReferenceAction, ReferenceAuthority, ReferenceIntent } from "../inventory-reference-protocol";
import { canManageInventory } from "../roles";
import { withTransaction } from "../transactions";
import { readFirstUseReadinessFacts } from "./first-use-readiness";
import { inventoryAllowed, requireInventoryAction } from "./procurement-store";
import { invariant } from "./quantities";
import { createReferenceSetupService, readReferenceFacts } from "./reference-setup";
import { requireInventoryIntegration } from "./rollout";
import { referenceActions } from "./staff-actions";
import { withStageInventoryTargetProof } from "./stage-target-proof";

/** Durable target provenance is outside a clinic backup. A restored users row,
 * signed session, numeric account ID or display name cannot supply these facts. */
export interface InventoryTargetProof {
  current(client: DbClient, session: SessionPayload): Promise<ReferenceAuthority | null>;
  verifyHistorical(client: DbClient, session: SessionPayload, original: ReferenceIntent, current: ReferenceAuthority): Promise<boolean>;
}

export function createStageReferenceTransport(target?: InventoryTargetProof) {
  async function access(client: DbClient, session: SessionPayload) {
    const actor = { ...session, session };
    const manager = session.role === "admin";
    await requireInventoryAction(client, actor, "inventory.references.view", ["admin", "doctor", "reception"].includes(session.role));
    const actions: ReferenceAction[] = [];
    for (const [input, permission] of Object.entries(referenceActions)) {
      if (await inventoryAllowed(client, actor, permission, input === "item.create" ? canManageInventory(session.role) : manager)) actions.push(input as ReferenceAction);
    }
    const prices = await inventoryAllowed(client, actor, "inventory.costs.view", manager);
    return { actor, actions, prices };
  }

  const service = createReferenceSetupService<SessionPayload>({
    async revalidateInTransaction(client, session, action) {
      const { actor, actions } = await access(client, session);
      invariant(action === "read" || (action !== "readiness.read" && actions.includes(action)), "operation_forbidden", "Setup action not permitted");
      const binding = await target?.current(client, session);
      invariant(binding, "schema_not_ready", "Trusted command subject and execution generation are not provisioned");
      return { actor, generation: binding.generation, allowedActions: actions,
        principal: { realmId: binding.realmId, subjectId: binding.subjectId, actorUserId: actor.userId, username: actor.username } };
    },
    async verifyHistoricalBindingInTransaction(client, session, intent, current) {
      invariant(await target?.verifyHistorical(client, session, intent, {
        realmId: current.principal.realmId, subjectId: current.principal.subjectId, generation: current.generation,
      }), "reference_identity_mismatch", "Historical target binding is unproven");
    },
  });

  return {
    async read(session: SessionPayload, query: string, page: number) {
      requireInventoryIntegration();
      return withTransaction(getPool(), async client => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        const { actions, prices } = await access(client, session);
        const { rows: [schema] } = await client.query<{ready:boolean}>(`SELECT
          to_regclass('public.inventory_item_unit_versions') IS NOT NULL AND to_regclass('public.inventory_locations') IS NOT NULL
          AND to_regclass('public.inventory_approval_policies') IS NOT NULL AS ready`);
        invariant(schema?.ready, "schema_not_ready", "Reference schema is not installed");
        const binding = await target?.current(client, session) ?? null;
        return readReferenceFacts(client, query, page, binding, binding ? actions : [], prices, actions.includes("location.create"));
      });
    },
    async readiness(session: SessionPayload) {
      requireInventoryIntegration();
      return withTransaction(getPool(), async client => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        const { actor, prices } = await access(client, session);
        invariant(prices, "operation_forbidden", "Supplier history observation requires cost access");
        await requireInventoryAction(client, actor, "finance.suppliers.view", session.role === "admin");
        return readFirstUseReadinessFacts(client);
      });
    },
    async command(session: SessionPayload, intent: ReferenceIntent, mode: "admit" | "execute" | "lookup" | "retire", reason?: string) {
      requireInventoryIntegration();
      return withTransaction(getPool(), client => service.command(client, session, intent, mode, reason));
    },
  };
}

export const stageReferenceTransport: ReturnType<typeof createStageReferenceTransport> = {
  read: (session, query, page) => withStageInventoryTargetProof(proof =>
    createStageReferenceTransport(proof).read(session, query, page)),
  readiness: session => createStageReferenceTransport().readiness(session),
  command: (session, intent, mode, reason) => withStageInventoryTargetProof(proof =>
    createStageReferenceTransport(proof).command(session, intent, mode, reason)),
};
