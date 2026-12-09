import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../scripts/staging-openai-saved-key-witness.js", import.meta.url), "utf8");
const staging = "https://staging-web-staging-0d39.up.railway.app";
const path = "/api/settings/ai/providers/openai/test";

function witness(cacheControl: string, origin = staging, message = "الاتصال ناجح بـ OpenAI — النموذج synthetic-model", ok = true) {
  const transport = vi.fn(async () => ({
    status: 200, ok: true, redirected: false, url: staging + path,
    headers: { get: () => cacheControl },
    json: async () => ({ ok, message, latencyMs: 10 }),
  }));
  const outcome = new Promise<Record<string, unknown>>((resolve) => {
    runInNewContext(source, {
      location: { origin }, fetch: transport,
      console: { info: (line: string) => resolve(JSON.parse(line)) },
    });
  });
  return { outcome, transport };
}

describe("Staging saved-key witness script (synthetic, no network)", () => {
  it("makes exactly one empty POST to the verified staging origin", async () => {
    const { outcome, transport } = witness("no-store");
    expect(await outcome).toMatchObject({ ok: true, classification: "direct_saved_key_probe", model: "synthetic-model" });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(staging + path, expect.objectContaining({
      method: "POST", body: "{}", credentials: "same-origin", redirect: "error", cache: "no-store",
    }));
  });

  it.each(["", "public", "x-no-store", 'private="no-store"', "no-store, public", 'extension="x,no-store,y"'])(
    "rejects ambiguous or missing private cache policy: %s",
    async (header) => {
      expect(await witness(header).outcome).toMatchObject({ ok: false, classification: "cache_policy_missing" });
    },
  );

  it("never calls transport outside the exact staging origin", async () => {
    const { outcome, transport } = witness("no-store", staging + ".invalid");
    expect(await outcome).toMatchObject({ ok: false, classification: "wrong_origin" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not count temporary-key success as a saved-key witness", async () => {
    expect(await witness("no-store", staging, "الاتصال ناجح بـ OpenAI — النموذج synthetic-model — اختبار مفتاح مؤقت فقط").outcome)
      .toMatchObject({ ok: false, classification: "not_direct_saved_key_witness" });
  });

  it.each([
    ["لا يوجد مفتاح محفوظ للمزود.", "saved_key_missing"],
    ["لا يوجد مفتاح محفوظ لمزود OpenAI.", "saved_key_missing"],
    ["تعذر فك تشفير المفتاح — أعد إدخاله.", "saved_key_unreadable"],
    ["تغيّرت إعدادات المزود أثناء الاختبار؛ أعد الاختبار بالإعدادات الحالية.", "configuration_changed"],
    ["رفض OpenAI: المزوّد رفض بيانات الاعتماد. — synthetic-private-detail", "upstream_credentials_rejected"],
    ["رفض المزوّد (OpenAI): حصة المزوّد أو حدّ الاستخدام. — synthetic-private-detail", "upstream_quota_or_rate_limit"],
    ["رفض OpenAI: مسار المزوّد أو النموذج غير موجود.", "upstream_endpoint_or_model_missing"],
    ["رفض OpenAI: عطل لدى المزوّد.", "upstream_unavailable"],
    ["unknown synthetic-private-detail", "provider_not_verified"],
  ])("classifies failed probes without exposing their message: %s", async (message, classification) => {
    const result = await witness("no-store", staging, message, false).outcome;
    expect(result).toEqual({ ok: false, classification, status: 200 });
    expect(JSON.stringify(result)).not.toContain("synthetic-private-detail");
  });
});
