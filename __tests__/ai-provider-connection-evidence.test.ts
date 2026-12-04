import { beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { deleteAiProvider, reorderAiProviders, saveAiProvider, testAiProviderConnection } from "../lib/ai-providers/registry";

const { query, connect, release, audit, testConnection, encryptSecret } = vi.hoisted(() => ({
  query: vi.fn(), connect: vi.fn(), release: vi.fn(), audit: vi.fn(), testConnection: vi.fn(), encryptSecret: vi.fn(),
}));
vi.mock("../lib/db", () => ({ getPool: () => ({ query, connect }), recordAudit: audit }));
vi.mock("../lib/secretbox", () => ({
  encryptSecret, decryptSecret: vi.fn(), maskKey: vi.fn(),
}));
vi.mock("../lib/ai-providers/adapters", () => ({
  getProviderAdapter: () => ({ testConnection }),
}));

const row = {
  id: "synthetic-openai", name: "OpenAI", protocol_type: "openai-responses",
  base_url: "https://api.openai.com/v1", api_endpoint: null,
  model: "synthetic-model", api_key_enc: "synthetic-saved-ciphertext",
  organization_id: null, custom_headers: {}, timeout_ms: 30000, max_tokens: 2048,
  temperature: 0.2, enabled: true, is_default: false, priority: 10, last_test_ok: null,
  saved_revision: "2026-11-28 16:00:00.123456+00",
};
const outcome = { ok: true, message: "synthetic READY", latencyMs: 20 };

describe("provider connection evidence belongs to saved configuration", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    query.mockResolvedValue({ rows: [row], rowCount: 1 });
    connect.mockResolvedValue({ query, release });
    audit.mockResolvedValue(undefined);
    testConnection.mockResolvedValue(outcome);
    encryptSecret.mockReturnValue("synthetic-temporary-ciphertext");
  });

  it("returns temporary-key result without writing saved connection status", async () => {
    expect(await testAiProviderConnection(row.id, "synthetic-unsaved-key")).toEqual(outcome);
    expect(testConnection.mock.calls[0][0].apiKeyEnc).toBe("synthetic-temporary-ciphertext");
    expect(query).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: true, ok: true });
  });

  it("persists saved-key evidence only under matching transport configuration", async () => {
    expect(await testAiProviderConnection(row.id, "  ")).toEqual(outcome);
    expect(testConnection.mock.calls[0][0].apiKeyEnc).toBe(row.api_key_enc);
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain("api_key_enc IS NOT DISTINCT FROM $5");
    expect(sql).toContain("protocol_type = $6 AND base_url = $7 AND model = $8");
    expect(sql).toContain("api_endpoint IS NOT DISTINCT FROM $9");
    expect(sql).toContain("custom_headers::jsonb");
    expect(sql).toContain("updated_at::text = $15");
    expect(query.mock.calls[0][0]).toContain("updated_at::text AS saved_revision");
    expect(params).toEqual([true, outcome.message, 20, row.id, row.api_key_enc,
      row.protocol_type, row.base_url, row.model, null, null, "{}", 30000, 2048, 0.2, row.saved_revision]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: false });
  });

  it("rejects a stale success when the guarded update affects no row", async () => {
    query.mockResolvedValueOnce({ rows: [row], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const result = await testAiProviderConnection(row.id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("أعد الاختبار");
    expect(result.latencyMs).toBe(outcome.latencyMs);
    expect(audit.mock.calls[0][0].details).toMatchObject({ ok: false });
  });

  it("rejects evidence after an identical-fields save or A-B-A change with a newer microsecond revision", async () => {
    query.mockResolvedValueOnce({ rows: [row], rowCount: 1 })
      .mockImplementationOnce(async (_sql, params) => ({
        rows: [], rowCount: params[14] === "2026-11-28 16:00:00.123457+00" ? 1 : 0,
      }));
    const result = await testAiProviderConnection(row.id);
    expect(result.ok).toBe(false);
    expect(testConnection).toHaveBeenCalledOnce();
    expect(query.mock.calls[1][1][14]).toBe(row.saved_revision);
    expect(audit.mock.calls[0][0].details.ok).toBe(false);
  });

  it.each([null, undefined, "", " ", 123])("does not test or certify saved settings without a revision (%s)", async saved_revision => {
    query.mockResolvedValueOnce({ rows: [{ ...row, saved_revision }], rowCount: 1 });
    expect((await testAiProviderConnection(row.id)).ok).toBe(false);
    expect(testConnection).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledOnce();
  });

  it("permits a temporary-key test without certifying saved settings when revision is missing", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...row, saved_revision: null }], rowCount: 1 });
    expect(await testAiProviderConnection(row.id, "synthetic-unsaved-key")).toEqual(outcome);
    expect(query).toHaveBeenCalledOnce();
    expect(testConnection.mock.calls[0][0]).not.toHaveProperty("savedRevision");
  });

  it("uses effective defaults for legacy rows with nullable transport settings", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...row, timeout_ms: null, max_tokens: null, temperature: null }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    expect(await testAiProviderConnection(row.id)).toEqual(outcome);
    expect(testConnection.mock.calls[0][0]).toMatchObject({
      timeoutMs: 30000, maxTokens: 2048, temperature: 0.2,
    });
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain("COALESCE(timeout_ms, 30000) = $12");
    expect(sql).toContain("COALESCE(max_tokens, 2048) = $13");
    expect(sql).toContain("COALESCE(temperature, 0.2) = $14");
    expect(params.slice(11)).toEqual([30000, 2048, 0.2, row.saved_revision]);
  });

  it("invalidates prior connection evidence when saving configuration", async () => {
    await saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: row.base_url, model: row.model,
    }, "synthetic-owner");
    const [sql] = query.mock.calls.find(([statement]) => statement.includes("INSERT INTO ai_providers"))!;
    for (const field of ["last_test_at", "last_test_ok", "last_test_message", "last_test_latency"]) {
      expect(sql).toContain(field + " = NULL");
    }
  });
  it.each([row.api_key_enc, null])("syncs only the saved registry credential (%s) and clears old legacy proof", async api_key_enc => {
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes("INSERT INTO ai_providers") ? [{ ...row, api_key_enc, is_default: true }] : [], rowCount: 1 }));
    await saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: row.base_url, model: row.model, isDefault: true,
    }, "synthetic-owner");
    expect(query.mock.calls.map(([sql]) => sql.trim().split(/\s+/).slice(0, 2).join(" "))).toEqual([
      "BEGIN", "LOCK TABLE", "UPDATE ai_providers", "INSERT INTO", "UPDATE ai_settings", "COMMIT",
    ]);
    const [sql, params] = query.mock.calls[4];
    expect(sql).toContain("api_key_enc = $4");
    expect(sql).not.toContain("COALESCE");
    for (const field of ["last_test_at", "last_test_ok", "last_test_message"]) {
      expect(sql).toContain(field + " = NULL");
    }
    expect(params).toEqual([row.id, row.base_url, row.model, api_key_enc, true]);
  });


  it("binds saved credential reuse to the original transport in the atomic upsert", async () => {
    await saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: row.base_url, model: "new-synthetic-model",
    }, "synthetic-owner");
    const [sql, params] = query.mock.calls.find(([statement]) => statement.includes("INSERT INTO ai_providers"))!;
    expect(sql).toContain("ai_providers.api_key_enc IS NULL");
    expect(sql).toContain("OR EXCLUDED.api_key_enc IS NOT NULL");
    for (const field of ["protocol_type", "base_url", "api_endpoint", "organization_id"]) {
      expect(sql).toContain("ai_providers." + field + " IS NOT DISTINCT FROM EXCLUDED." + field);
    }
    expect(params[7]).toBeNull();
  });

  it.each([
    { baseUrl: "https://synthetic.invalid/v1" },
    { protocolType: "openai-compatible" as const },
    { apiEndpoint: "/synthetic" },
    { organizationId: "synthetic-org" },
  ])("rolls back a rejected credential destination change (%j)", async change => {
    query.mockImplementation(async () => ({ rows: [], rowCount: 0 }));
    await expect(saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: row.base_url, model: row.model, isDefault: true,
      enabled: false, ...change,
    }, "synthetic-owner")).rejects.toThrow(/مفتاحًا جديدًا/);
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(query.mock.calls.some(([sql]) => sql.includes("UPDATE ai_settings") || sql === "COMMIT")).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    expect(audit).not.toHaveBeenCalled();
  });

  it("guards reused custom header values on a changed destination even with a replacement key", async () => {
    await saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: "https://synthetic.invalid/v1", model: row.model,
      apiKey: "synthetic-new-key",
      customHeaders: { "X-Proxy-Token": "synthetic-opaque-header" },
    }, "synthetic-owner");
    const [sql, params] = query.mock.calls.find(([statement]) => statement.includes("INSERT INTO ai_providers"))!;
    expect(sql).toContain("AND (");
    expect(sql).toContain("OR NOT EXISTS");
    expect(sql).toContain("jsonb_each_text(COALESCE(ai_providers.custom_headers::jsonb");
    expect(sql).toContain("jsonb_each_text(COALESCE(EXCLUDED.custom_headers::jsonb");
    expect(sql).toContain("btrim(previous_header.value) = btrim(incoming_header.value)");
    expect(sql).toContain("WHERE btrim(previous_header.value) <> ''");
    expect(params[7]).toBe("synthetic-temporary-ciphertext");
    expect(params[9]).toBe(JSON.stringify({ "X-Proxy-Token": "synthetic-opaque-header" }));
  });

  it("rolls back the default switch when the custom header credential guard rejects the save", async () => {
    query.mockImplementation(async () => ({ rows: [], rowCount: 0 }));
    await expect(saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: "https://synthetic.invalid/v1", model: row.model,
      apiKey: "synthetic-new-key", isDefault: true,
      customHeaders: { "X-Renamed-Token": "synthetic-opaque-header" },
    }, "synthetic-owner")).rejects.toThrow(/الترويسات السابقة/);
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(query.mock.calls.some(([sql]) => sql.includes("UPDATE ai_settings") || sql === "COMMIT")).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it("executes the custom-header destination guard against an isolated SQL fixture", async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE TABLE ai_providers (
        id text PRIMARY KEY, name text, protocol_type text, base_url text, api_endpoint text,
        model text, models text[], api_key_enc text, organization_id text, custom_headers jsonb,
        timeout_ms integer, max_tokens integer, temperature numeric, enabled boolean,
        is_default boolean, priority integer, task_models jsonb, updated_by text,
        updated_at timestamptz, last_test_at timestamptz, last_test_ok boolean,
        last_test_message text, last_test_latency integer, created_at timestamptz
      )`);
      await db.query("INSERT INTO ai_providers (id,name,protocol_type,base_url,model,api_key_enc,custom_headers,is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,true)",
        [row.id, row.name, row.protocol_type, row.base_url, row.model, row.api_key_enc, JSON.stringify({ "X-Original": "synthetic-opaque-header" })]);
      query.mockImplementation(async (sql: string, params: unknown[] = []) => {
        const result = await db.query(sql, params);
        return { rows: result.rows, rowCount: result.affectedRows };
      });
      const input = { id: row.id, name: row.name, protocolType: "openai-responses" as const,
        baseUrl: row.base_url, model: row.model, customHeaders: { "X-Original": "synthetic-opaque-header" } };
      const newDestination = { ...input, baseUrl: "https://synthetic.invalid/v1", apiKey: "synthetic-new-key" };
      await expect(saveAiProvider({ ...newDestination, customHeaders: { "X-Renamed": " synthetic-opaque-header " } }, "synthetic-owner")).rejects.toThrow(/الترويسات السابقة/);
      expect((await db.query("SELECT base_url,api_key_enc,custom_headers,is_default FROM ai_providers")).rows).toEqual([
        { base_url: row.base_url, api_key_enc: row.api_key_enc, custom_headers: input.customHeaders, is_default: true },
      ]);
      expect(audit).not.toHaveBeenCalled();
      await saveAiProvider({ ...input, model: "new-synthetic-model" }, "synthetic-owner");
      await saveAiProvider({ ...newDestination, customHeaders: { "X-Original": "synthetic-replacement-header" } }, "synthetic-owner");
      expect((await db.query("SELECT base_url,api_key_enc,custom_headers FROM ai_providers")).rows).toEqual([
        { base_url: newDestination.baseUrl, api_key_enc: "synthetic-temporary-ciphertext", custom_headers: { "X-Original": "synthetic-replacement-header" } },
      ]);
    } finally {
      await db.close();
    }
  });

  it("passes a replacement credential for a changed destination", async () => {
    await saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: "https://synthetic.invalid/v1", model: row.model,
      apiKey: "synthetic-new-key",
    }, "synthetic-owner");
    const [, params] = query.mock.calls.find(([statement]) => statement.includes("INSERT INTO ai_providers"))!;
    expect(params[7]).toBe("synthetic-temporary-ciphertext");
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });

  it("rolls back the registry save when legacy synchronization fails", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("UPDATE ai_settings")) throw new Error("synthetic sync failure");
      return { rows: [row], rowCount: 1 };
    });
    await expect(saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: row.base_url, model: row.model, isDefault: true,
    }, "synthetic-owner")).rejects.toThrow("synthetic sync failure");
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(query.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    expect(audit).not.toHaveBeenCalled();
  });

  it("protects the last provider and a missing provider under the write lock", async () => {
    query.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith("SELECT id, name") ? [{ id: row.id, name: row.name, is_default: true }] : [],
      rowCount: 1,
    }));
    expect((await deleteAiProvider("missing", "synthetic-owner")).ok).toBe(false);
    expect((await deleteAiProvider(row.id, "synthetic-owner")).ok).toBe(false);
    expect(query.mock.calls.filter(([sql]) => sql.startsWith("LOCK TABLE"))).toHaveLength(2);
    expect(query.mock.calls.some(([sql]) => sql.startsWith("DELETE") || sql.startsWith("UPDATE"))).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rolls back deletion if legacy default synchronization fails, then switches both stores in isolated SQL", async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE TABLE ai_providers (
        id text PRIMARY KEY, name text, is_default boolean, priority integer,
        base_url text, model text, api_key_enc text, enabled boolean
      );
      CREATE TABLE ai_settings (
        id integer PRIMARY KEY, provider text, base_url text, model text, api_key_enc text,
        enabled boolean, updated_at timestamptz, last_test_at timestamptz,
        last_test_ok boolean, last_test_message text
      );
      INSERT INTO ai_providers VALUES
        ('old','Old',true,1,'https://old.invalid','old-model','old-key',true),
        ('z-next','Z',false,2,'https://z.invalid','z-model','z-key',true),
        ('a-next','A',false,2,'https://a.invalid','a-model',NULL,true);
      INSERT INTO ai_settings VALUES
        (1,'old','https://old.invalid','old-model','old-key',true,NOW(),NOW(),true,'old-proof');`);
      let failSync = true;
      query.mockImplementation(async (sql: string, params: unknown[] = []) => {
        if (failSync && sql.includes("UPDATE ai_settings")) throw new Error("synthetic legacy sync failure");
        const result = await db.query(sql, params);
        return { rows: result.rows, rowCount: result.affectedRows };
      });
      await expect(deleteAiProvider("old", "synthetic-owner")).rejects.toThrow("synthetic legacy sync failure");
      expect((await db.query("SELECT id FROM ai_providers WHERE is_default")).rows).toEqual([{ id: "old" }]);
      expect((await db.query("SELECT provider, api_key_enc FROM ai_settings")).rows).toEqual([{ provider: "old", api_key_enc: "old-key" }]);
      expect(audit).not.toHaveBeenCalled();
      failSync = false;
      expect(await deleteAiProvider("old", "synthetic-owner")).toEqual({ ok: true });
      expect((await db.query("SELECT id,is_default FROM ai_providers ORDER BY id")).rows).toEqual([
        { id: "a-next", is_default: true }, { id: "z-next", is_default: false },
      ]);
      expect((await db.query("SELECT provider,base_url,model,api_key_enc,last_test_at,last_test_ok,last_test_message FROM ai_settings")).rows).toEqual([
        { provider: "a-next", base_url: "https://a.invalid", model: "a-model", api_key_enc: null,
          last_test_at: null, last_test_ok: null, last_test_message: null },
      ]);
      expect(audit).toHaveBeenCalledOnce();
      expect(await deleteAiProvider("z-next", "synthetic-owner")).toEqual({ ok: true });
      expect((await db.query("SELECT provider FROM ai_settings")).rows).toEqual([{ provider: "a-next" }]);
      expect((await deleteAiProvider("a-next", "synthetic-owner")).ok).toBe(false);
    } finally {
      await db.close();
    }
  });

  it("commits all provider priority updates under the registry write lock", async () => {
    await reorderAiProviders(["synthetic-b", "synthetic-a"], "synthetic-owner");
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN", "LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE",
      "UPDATE ai_providers SET priority = $1 WHERE id = $2",
      "UPDATE ai_providers SET priority = $1 WHERE id = $2", "COMMIT",
    ]);
    expect(query.mock.calls[2][1]).toEqual([1, "synthetic-b"]);
    expect(query.mock.calls[3][1]).toEqual([2, "synthetic-a"]);
    expect(release).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledOnce();
    expect(audit.mock.calls[0][0].details).toEqual({ orderedIds: ["synthetic-b", "synthetic-a"] });
  });

  it("rolls back priority updates and suppresses the success audit on a mid-list write failure", async () => {
    query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("UPDATE") && params[1] === "synthetic-a") {
        throw new Error("synthetic write failure");
      }
      return { rows: [], rowCount: 1 };
    });
    await expect(reorderAiProviders(["synthetic-b", "synthetic-a"], "synthetic-owner"))
      .rejects.toThrow("synthetic write failure");
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(query.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    expect(audit).not.toHaveBeenCalled();
  });

  it("preserves persisted priorities when a reorder contains a missing provider in isolated SQL", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE ai_providers (id text PRIMARY KEY, priority integer NOT NULL)");
      await db.exec("INSERT INTO ai_providers VALUES ('synthetic-a', 1), ('synthetic-b', 2)");
      query.mockImplementation(async (sql: string, params: unknown[] = []) => {
        const result = await db.query(sql, params);
        return { rows: result.rows, rowCount: result.affectedRows };
      });
      await expect(reorderAiProviders(["synthetic-b", "synthetic-missing"], "synthetic-owner"))
        .rejects.toThrow(/غير موجود/);
      expect((await db.query("SELECT id, priority FROM ai_providers ORDER BY id")).rows)
        .toEqual([{ id: "synthetic-a", priority: 1 }, { id: "synthetic-b", priority: 2 }]);
      expect(audit).not.toHaveBeenCalled();
      await reorderAiProviders(["synthetic-b", "synthetic-a"], "synthetic-owner");
      expect((await db.query("SELECT id, priority FROM ai_providers ORDER BY id")).rows)
        .toEqual([{ id: "synthetic-a", priority: 2 }, { id: "synthetic-b", priority: 1 }]);
      expect(audit).toHaveBeenCalledOnce();
    } finally {
      await db.close();
    }
  });

  it("serializes interleaved saves so a rotation cannot be overwritten by an older saved row", async () => {
    // A deterministic lock witness: each checked-out client must acquire the
    // exclusive registry write lock before it can read or mutate credentials.
    let unlock!: () => void;
    const releasedA = new Promise<void>(resolve => { unlock = resolve; });
    let signalA!: () => void;
    const syncingA = new Promise<void>(resolve => { signalA = resolve; });
    let resumeA!: () => void;
    const pauseA = new Promise<void>(resolve => { resumeA = resolve; });
    let signalB!: () => void;
    const waitingB = new Promise<void>(resolve => { signalB = resolve; });
    let registryKey = "synthetic-K1";
    let legacyKey = registryKey;
    const events: string[] = [];
    const makeClient = (which: "A" | "B") => ({
      release: vi.fn(),
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.startsWith("LOCK TABLE")) {
          events.push(which + ":lock");
          if (which === "B") { signalB(); await releasedA; }
        }
        if (sql.includes("INSERT INTO ai_providers")) {
          events.push(which + ":save");
          if (params[7]) registryKey = String(params[7]);
          return { rows: [{ ...row, api_key_enc: registryKey, is_default: true }], rowCount: 1 };
        }
        if (sql.includes("UPDATE ai_settings")) {
          if (which === "A") { signalA(); await pauseA; }
          legacyKey = String(params[3]);
          events.push(which + ":sync");
        }
        if (sql === "COMMIT") {
          events.push(which + ":commit");
          if (which === "A") unlock();
        }
        return { rows: [], rowCount: 1 };
      }),
    });
    const clientA = makeClient("A"), clientB = makeClient("B");
    connect.mockResolvedValueOnce(clientA).mockResolvedValueOnce(clientB);
    encryptSecret.mockReturnValue("synthetic-K2");
    const input = {
      id: row.id, name: row.name, protocolType: "openai-responses" as const,
      baseUrl: row.base_url, model: row.model, isDefault: true,
    };
    const first = saveAiProvider(input, "synthetic-owner");
    await syncingA;
    const second = saveAiProvider({ ...input, apiKey: "synthetic-rotated-key" }, "synthetic-owner");
    await waitingB;
    expect(events).toEqual(["A:lock", "A:save", "B:lock"]);
    resumeA();
    await Promise.all([first, second]);
    expect(events).toEqual(["A:lock", "A:save", "B:lock", "A:sync", "A:commit", "B:save", "B:sync", "B:commit"]);
    expect(registryKey).toBe("synthetic-K2");
    expect(legacyKey).toBe(registryKey);
    expect(clientA.release).toHaveBeenCalledOnce();
    expect(clientB.release).toHaveBeenCalledOnce();
  });
});
