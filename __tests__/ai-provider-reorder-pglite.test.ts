import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPool, resetPoolForTesting, usesSharedLocalDatabaseConnection, type DbPool } from "../lib/db";
import { reorderAiProviders } from "../lib/ai-providers/registry";

let pool: DbPool;
const priorities = async () => (await pool.query<{ id: string; priority: number }>(
  "SELECT id, priority FROM ai_providers ORDER BY id",
)).rows;

describe("real shared PGlite provider order isolation", () => {
  beforeAll(async () => {
    // In-memory PGlite only. Never connect to a configured PostgreSQL database.
    vi.stubEnv("USE_LOCAL_DB", "true");
    vi.stubEnv("RAILWAY_PROJECT_ID", "");
    vi.stubEnv("NODE_ENV", "test");
    await resetPoolForTesting();
    pool = getPool();
    if (!usesSharedLocalDatabaseConnection() || !pool.exclusiveLocalTransaction) {
      throw new Error("Synthetic PGlite fixture required");
    }
    await pool.query(`
      CREATE TABLE ai_providers (id text PRIMARY KEY, priority integer NOT NULL);
      CREATE TABLE audit_log (
        action text NOT NULL, entity text, entity_id text, summary text,
        details jsonb, actor text, actor_role text, source_ip text, user_agent text
      );
      INSERT INTO ai_providers VALUES ('synthetic-a', 20), ('synthetic-b', 30);
    `);
  }, 30000);

  afterAll(async () => {
    await resetPoolForTesting();
    vi.unstubAllEnvs();
  });

  it("keeps successful reorder and its audit when a concurrent reorder fails", async () => {
    const results = await Promise.allSettled([
      reorderAiProviders(["synthetic-b", "synthetic-a"], "synthetic-success"),
      reorderAiProviders(["synthetic-a", "synthetic-missing"], "synthetic-failure"),
      priorities(),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    const expected = [{ id: "synthetic-a", priority: 2 }, { id: "synthetic-b", priority: 1 }];
    expect(results[2]).toEqual({ status: "fulfilled", value: expected });
    expect(await priorities()).toEqual(expected);
    expect((await pool.query("SELECT actor, details FROM audit_log")).rows).toEqual([
      { actor: "synthetic-success", details: { orderedIds: ["synthetic-b", "synthetic-a"] } },
    ]);
  });

  it("does not commit or roll back a legacy caller's already-open transaction", async () => {
    const initial = await priorities();
    const legacy = await pool.connect();
    await legacy.query("BEGIN");
    try {
      await legacy.query("UPDATE ai_providers SET priority = 99 WHERE id = 'synthetic-a'");
      await expect(reorderAiProviders(["synthetic-a", "synthetic-b"], "synthetic-refused"))
        .rejects.toThrow("Local database transaction already active");
      expect((await legacy.query("SELECT priority FROM ai_providers WHERE id = 'synthetic-a'")).rows)
        .toEqual([{ priority: 99 }]);
    } finally {
      await legacy.query("ROLLBACK");
      legacy.release();
    }
    expect(await priorities()).toEqual(initial);
    expect((await pool.query("SELECT actor FROM audit_log WHERE actor = 'synthetic-refused'")).rows).toEqual([]);
  });

  it("refuses an aborted legacy transaction without recovering or committing it", async () => {
    const initial = await priorities();
    const legacy = await pool.connect();
    await legacy.query("BEGIN");
    try {
      await legacy.query("UPDATE ai_providers SET priority = 98 WHERE id = 'synthetic-b'");
      await expect(legacy.query("SELECT 1 / 0")).rejects.toThrow();
      await expect(reorderAiProviders(["synthetic-a", "synthetic-b"], "synthetic-aborted"))
        .rejects.toThrow("Local database transaction already active");
      // The original transaction must remain aborted until its owner rolls back.
      await expect(legacy.query("SELECT 1")).rejects.toThrow();
    } finally {
      await legacy.query("ROLLBACK");
      legacy.release();
    }
    expect(await priorities()).toEqual(initial);
    expect((await pool.query("SELECT actor FROM audit_log WHERE actor = 'synthetic-aborted'")).rows).toEqual([]);
  });

  it("rolls back the reordered priorities when the audit insert fails, then permits another transaction", async () => {
    const initial = await priorities();
    await pool.query("ALTER TABLE audit_log ADD CONSTRAINT synthetic_actor_guard CHECK (actor <> 'synthetic-denied')");
    await expect(reorderAiProviders(["synthetic-a", "synthetic-b"], "synthetic-denied")).rejects.toThrow();
    expect(await priorities()).toEqual(initial);
    expect((await pool.query("SELECT actor FROM audit_log WHERE actor = 'synthetic-denied'")).rows).toEqual([]);
    await reorderAiProviders(["synthetic-a", "synthetic-b"], "synthetic-after");
    expect(await priorities()).toEqual([{ id: "synthetic-a", priority: 1 }, { id: "synthetic-b", priority: 2 }]);
  });
});
