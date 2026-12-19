import type { DbPool } from "../../lib/db";
import { withTransaction } from "../../lib/transactions";

/** Recreate a historical state produced by earlier releases for readers, correction
 * and recovery tests. New cancellations go through the guarded command. */
export async function restoreHistoricalCancelledInvoice(
  id: number,
  actor: { actor: string; actorRole: string | null },
  pool?: DbPool,
) {
  const db = await import("../../lib/db");
  return withTransaction(pool ?? db.getPool(), async (client) => {
    await db.lockPlanItemsBilledBy(client, id);
    const { rows } = await client.query(
      "UPDATE invoices SET status='cancelled' WHERE id=$1 AND status<>'cancelled' RETURNING id",
      [id],
    );
    if (!rows.length) return null;
    await db.reopenOrthoDecisionsForInvoice(client, id, actor.actor, actor.actorRole);
    await db.releasePlanItemFinancialLinks(client, id, actor.actor, actor.actorRole, "أُلغيت الفاتورة");
    return db.getInvoice(id, client);
  });
}
