import { beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const m = vi.hoisted(() => ({ query: vi.fn(), audit: vi.fn() }));
vi.mock("../lib/db", () => ({ getPool: () => ({ query: m.query }), recordAudit: m.audit }));
vi.mock("../lib/secretbox", () => ({
  encryptSecret: (value: string) => "synthetic-encrypted:" + value,
  decryptSecret: () => "synthetic-key",
  maskKey: () => "••••",
}));
vi.mock("../lib/safe-outbound-url", () => ({ assertSafeOutboundUrl: async () => ({ ok: true }) }));

import { getAiSettings, saveAiSettings, testAiConnection, toAiSettingsView } from "../lib/ai";

const stored = {
  enabled: true, provider: "openai", base_url: "https://api.openai.com/v1",
  model: "synthetic-model", api_key_enc: "synthetic-stored-ciphertext",
  last_test_at: null, last_test_ok: null, last_test_message: null,
  updated_at: new Date("2026-11-28T13:00:00.123Z"), updated_by: null,
  saved_revision: "2026-11-28 13:00:00.123456+00",
};
const transport = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.resetAllMocks();
  m.query.mockResolvedValueOnce({ rows: [stored] }).mockResolvedValue({ rowCount: 1, rows: [] });
  transport.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "synthetic-reply" } }] }), { status: 200 }));
});

describe("legacy AI connection evidence — synthetic transport only", () => {
  it("returns temporary-key test success without overwriting the saved-key proof", async () => {
    const result = await testAiConnection({ apiKey: "synthetic-unsaved-key" }, "synthetic-admin", "admin", transport);
    expect(result.ok).toBe(true);
    expect(transport).toHaveBeenCalledOnce();
    expect(m.query).toHaveBeenCalledOnce();
    expect(m.audit.mock.calls[0][0].details.with_new_key).toBe(true);
  });

  it("binds a saved test result to the exact stored configuration", async () => {
    const result = await testAiConnection({}, "synthetic-admin", "admin", transport);
    expect(result.ok).toBe(true);
    expect(transport).toHaveBeenCalledOnce();
    expect(m.query).toHaveBeenCalledTimes(2);
    const [sql, params] = m.query.mock.calls[1];
    expect(sql).toContain("api_key_enc IS NOT DISTINCT FROM $3");
    expect(sql).toContain("enabled = $4 AND provider = $5 AND base_url = $6 AND model = $7");
    expect(sql).toContain("updated_at::text IS NOT DISTINCT FROM $8");
    expect(params.slice(2)).toEqual([stored.api_key_enc, stored.enabled, stored.provider, stored.base_url, stored.model, stored.saved_revision]);
  });

  it("uses the raw registry provider ID for the saved proof predicate, not the compatibility fallback", async () => {
    const registryProvider = { ...stored, provider: "openai-test" };
    m.query.mockReset().mockResolvedValueOnce({ rows: [registryProvider] }).mockImplementationOnce(async (_sql, params) => ({
      rowCount: params[4] === registryProvider.provider ? 1 : 0, rows: [],
    }));
    const result = await testAiConnection({}, "synthetic-admin", "admin", transport);
    expect(result.ok).toBe(true);
    expect(m.query.mock.calls[1][1][4]).toBe(registryProvider.provider);
  });

  it("does not report saved connection success if the configuration changed during the test", async () => {
    m.query.mockReset().mockResolvedValueOnce({ rows: [stored] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
    const result = await testAiConnection({}, "synthetic-admin", "admin", transport);
    expect(transport).toHaveBeenCalledOnce();
    expect(result.ok).toBe(false);
    expect(m.audit.mock.calls[0][0].details.ok).toBe(false);
  });

  it("does not certify an in-flight test after an identical-fields save or A-B-A revision change", async () => {
    m.query.mockReset().mockResolvedValueOnce({ rows: [stored] }).mockImplementationOnce(async (_sql, params) => ({
      rowCount: params[7] === "2026-11-28 13:00:00.123457+00" ? 1 : 0, rows: [],
    }));
    const result = await testAiConnection({}, "synthetic-admin", "admin", transport);
    expect(result.ok).toBe(false);
    expect(m.query.mock.calls[1][1][7]).toBe(stored.saved_revision);
    expect(m.audit.mock.calls[0][0].details.ok).toBe(false);
  });

  it.each([null, undefined, "", " ", 123])("does not contact a provider to certify a missing saved revision (%s)", async saved_revision => {
    m.query.mockReset().mockResolvedValueOnce({ rows: [{ ...stored, saved_revision }] });
    expect((await testAiConnection({}, "synthetic-admin", "admin", transport)).ok).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect(m.query).toHaveBeenCalledOnce();
  });

  it("permits a temporary-key test without certifying a missing saved revision", async () => {
    m.query.mockReset().mockResolvedValueOnce({ rows: [{ ...stored, saved_revision: null }] });
    expect((await testAiConnection({ apiKey: "synthetic-unsaved-key" }, "synthetic-admin", "admin", transport)).ok).toBe(true);
    expect(transport).toHaveBeenCalledOnce();
    expect(m.query).toHaveBeenCalledOnce();
  });

  it("does not include the internal saved revision in the settings view", async () => {
    const view = toAiSettingsView(await getAiSettings());
    expect(view).not.toHaveProperty("savedRevision");
    expect(view).not.toHaveProperty("storedProvider");
    expect(view).not.toHaveProperty("apiKeyEnc");
  });

  it("invalidates old connection evidence on settings save", async () => {
    await saveAiSettings({ enabled: true, provider: "openai", baseUrl: stored.base_url, model: stored.model }, "synthetic-admin", "admin");
    const [sql] = m.query.mock.calls[0];
    expect(sql).toContain("clock_timestamp()");
    expect(sql).toContain("last_test_at = NULL");
    expect(sql).toContain("last_test_ok = NULL");
    expect(sql).toContain("last_test_message = NULL");
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("legacy saved credential destination binding — isolated SQL fixture", () => {
  it("keeps the old destination and credential unless a fresh key is supplied", async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE TABLE ai_settings (
        id integer PRIMARY KEY, enabled boolean, provider text, base_url text,
        model text, api_key_enc text, updated_by text, updated_at timestamptz,
        last_test_at timestamptz, last_test_ok boolean, last_test_message text
      )`);
      await db.query("INSERT INTO ai_settings VALUES (1, true, $1, $2, $3, $4, NULL, now(), now(), true, 'synthetic proof')",
        [stored.provider, stored.base_url, stored.model, stored.api_key_enc]);
      m.query.mockReset().mockImplementation(async (sql: string, params: unknown[]) => {
        const result = await db.query(sql, params);
        return { rows: result.rows, rowCount: result.affectedRows };
      });
      const changed = { enabled: true, provider: "openai" as const, baseUrl: "https://synthetic.invalid/v1", model: stored.model };
      await expect(saveAiSettings(changed, "synthetic-admin", "admin")).rejects.toThrow(/مفتاحًا جديدًا/);
      await expect(saveAiSettings({ ...changed, enabled: false }, "synthetic-admin", "admin")).rejects.toThrow(/مفتاحًا جديدًا/);
      await expect(saveAiSettings({ ...changed, provider: "custom", baseUrl: stored.base_url }, "synthetic-admin", "admin")).rejects.toThrow(/مفتاحًا جديدًا/);
      expect(m.audit).not.toHaveBeenCalled();
      expect((await db.query("SELECT provider, base_url, api_key_enc, last_test_ok FROM ai_settings")).rows).toEqual([
        { provider: stored.provider, base_url: stored.base_url, api_key_enc: stored.api_key_enc, last_test_ok: true },
      ]);
      await saveAiSettings({ ...changed, baseUrl: stored.base_url, model: "new-synthetic-model" }, "synthetic-admin", "admin");
      expect((await db.query("SELECT api_key_enc, last_test_ok FROM ai_settings")).rows).toEqual([
        { api_key_enc: stored.api_key_enc, last_test_ok: null },
      ]);
      await saveAiSettings({ ...changed, apiKey: "synthetic-replacement" }, "synthetic-admin", "admin");
      expect((await db.query("SELECT base_url, api_key_enc FROM ai_settings")).rows).toEqual([
        { base_url: changed.baseUrl, api_key_enc: "synthetic-encrypted:synthetic-replacement" },
      ]);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      await db.close();
    }
  });
});
