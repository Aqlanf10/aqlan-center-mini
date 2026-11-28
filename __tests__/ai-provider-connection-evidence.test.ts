import { beforeEach, describe, expect, it, vi } from "vitest";
import { getProviderAdapter } from "../lib/ai-providers/adapters";
import { deleteAiProvider, executeAiChatWithDefault, saveAiProvider, testAiProviderConnection } from "../lib/ai-providers/registry";

const { query, connect, release, audit, testConnection, encryptSecret } = vi.hoisted(() => ({
  query: vi.fn(), connect: vi.fn(), release: vi.fn(), audit: vi.fn(), testConnection: vi.fn(), encryptSecret: vi.fn(),
}));
vi.mock("../lib/db", () => ({ getPool: () => ({ query, connect }), recordAudit: audit }));
vi.mock("../lib/secretbox", () => ({
  encryptSecret, decryptSecret: vi.fn(), maskKey: vi.fn(),
}));
vi.mock("../lib/ai-providers/adapters", () => ({
  getProviderAdapter: vi.fn(() => ({ testConnection })),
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
    vi.mocked(getProviderAdapter).mockReturnValue({ testConnection } as ReturnType<typeof getProviderAdapter>);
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

  it.each([row.api_key_enc, null])("atomically synchronizes the successor on default deletion (%s)", async api_key_enc => {
    const removed = { ...row, id: "synthetic-removed", is_default: true };
    const next = { ...row, api_key_enc, is_default: false };
    query.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith("SELECT *") ? [removed, next] : sql.includes("UPDATE ai_providers SET is_default") ? [next] : [],
      rowCount: 1,
    }));
    expect(await deleteAiProvider(removed.id, "synthetic-owner")).toEqual({ ok: true });
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe("BEGIN");
    expect(statements[1]).toBe("LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE");
    expect(statements[2]).toContain("SELECT * FROM ai_providers");
    expect(statements[3]).toContain("DELETE FROM ai_providers");
    expect(statements[4]).toContain("ORDER BY priority ASC, id ASC");
    const [sql, params] = query.mock.calls[5];
    expect(sql).toContain("api_key_enc = $4");
    expect(sql).toContain("last_test_at = NULL");
    expect(sql).toContain("last_test_ok = NULL");
    expect(sql).toContain("last_test_message = NULL");
    expect(params).toEqual([next.id, next.base_url, next.model, api_key_enc, next.enabled]);
    expect(statements[6]).toBe("COMMIT");
    expect(audit).toHaveBeenCalledOnce();
  });

  it("checks the last-provider invariant only after acquiring the registry lock", async () => {
    query.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith("SELECT *") ? [{ ...row, is_default: true }] : [], rowCount: 1,
    }));
    expect(await deleteAiProvider(row.id, "synthetic-owner")).toMatchObject({ ok: false });
    expect(query.mock.calls[1][0]).toContain("LOCK TABLE");
    expect(query.mock.calls.some(([sql]) => /DELETE FROM|UPDATE ai_settings/.test(sql))).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rolls back default deletion if legacy successor synchronization fails", async () => {
    const removed = { ...row, id: "synthetic-removed", is_default: true };
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("UPDATE ai_settings")) throw new Error("synthetic sync failure");
      return { rows: sql.startsWith("SELECT *") ? [removed, row] : sql.includes("UPDATE ai_providers SET is_default") ? [row] : [], rowCount: 1 };
    });
    await expect(deleteAiProvider(removed.id, "synthetic-owner")).rejects.toThrow("synthetic sync failure");
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(query.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("single-provider clinical transport", () => {
  const options = { messages: [{ role: "user" as const, content: "synthetic measurement" }] };
  const success = { ok: true, content: "synthetic response", model: row.model, latencyMs: 1 };
  const chat = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getProviderAdapter).mockReturnValue({ protocol: "openai-compatible", chat, testConnection });
    chat.mockResolvedValue(success);
  });
  it.each(["openai-responses", "google-gemini", "anthropic-compatible", "openai-compatible"])("uses the saved default protocol %s", async protocol_type => {
    query.mockResolvedValue({ rows: [{ ...row, is_default: true, protocol_type }] });
    expect(await executeAiChatWithDefault(options)).toEqual(success);
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][0]).toContain("WHERE is_default = TRUE");
    expect(getProviderAdapter).toHaveBeenCalledWith(protocol_type);
    expect(chat).toHaveBeenCalledOnce();
    expect(chat.mock.calls[0][1]).toMatchObject({ id: row.id, protocolType: protocol_type, apiKeyEnc: row.api_key_enc });
  });
  it.each([
    { rows: [] },
    { rows: [{ ...row, enabled: false }] },
    { rows: [{ ...row, api_key_enc: null }] },
    { rows: [row, row] },
  ])("fails closed on an unavailable or ambiguous default (%#)", async ({ rows }) => {
    query.mockResolvedValue({ rows });
    expect((await executeAiChatWithDefault(options)).ok).toBe(false);
    expect(getProviderAdapter).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });
  it("does not contact a second provider after a failed default", async () => {
    query.mockResolvedValue({ rows: [{ ...row, is_default: true }] });
    chat.mockResolvedValue({ ...success, ok: false, content: "" });
    expect((await executeAiChatWithDefault(options)).ok).toBe(false);
    expect(chat).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledOnce();
  });
});
