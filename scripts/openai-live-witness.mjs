#!/usr/bin/env node
// Opt-in operator witness. Run from an isolated checkout:
// node --import tsx scripts/openai-live-witness.mjs
// Set AQLAN_OPENAI_WITNESS=1, OPENAI_API_KEY and AQLAN_WITNESS_MODEL securely
// in the process environment. No application session, patient data or DB access.
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

// Accept the exact requested model or its dated snapshot, not a different
// model family variant (e.g. a mini model sharing the requested prefix).
export function isExpectedModel(requested, actual) {
  return typeof actual === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(actual) &&
    (actual === requested || (actual.startsWith(`${requested}-`) &&
      /^\d{4}-\d{2}-\d{2}$/.test(actual.slice(requested.length + 1))));
}

function fail(code) {
  console.log(JSON.stringify({ ok: false, code }));
  process.exitCode = 1;
}

async function main() {
  if (process.env.AQLAN_OPENAI_WITNESS !== "1") return fail("OPT_IN_REQUIRED");
  // Refuse application/hosting environments rather than reusing their secrets.
  if (Object.keys(process.env).some((name) =>
    /^(?:RAILWAY_|PG(?:HOST|PORT|DATABASE|USER|PASSWORD|SERVICE|SSLMODE)|DATABASE_|POSTGRES_|SOURCE_DATABASE_|TEST_DATABASE_|USE_LOCAL_DB|SESSION_SECRET)/.test(name)
  )) return fail("ISOLATED_ENVIRONMENT_REQUIRED");
  // A live witness must not accept a TLS connection with certificate checks disabled.
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return fail("TLS_VERIFICATION_REQUIRED");
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const model = process.env.AQLAN_WITNESS_MODEL?.trim();
  const protocol = process.env.AQLAN_WITNESS_PROTOCOL ?? "openai-compatible";
  if (!apiKey) return fail("API_KEY_REQUIRED");
  if (!model || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(model)) return fail("MODEL_REQUIRED");
  if (protocol !== "openai-compatible" && protocol !== "openai-responses") return fail("INVALID_PROTOCOL");
  // A temporary encryption key exists only in this process; never load a clinic key.
  process.env.SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.NODE_ENV = "production";
  const [{ getProviderAdapter }, { encryptSecret }] = await Promise.all([
    import("../lib/ai-providers/adapters.ts"), import("../lib/secretbox.ts"),
  ]);
  const config = {
    id: "openai-witness", name: "OpenAI witness", protocolType: protocol,
    baseUrl: "https://api.openai.com/v1", apiEndpoint: null,
    model, models: [model], apiKeyEnc: encryptSecret(apiKey), customHeaders: {},
    timeoutMs: 15000, maxTokens: 256, temperature: 0, enabled: true,
    isDefault: false, priority: 1,
  };
  // No injected fetch, registry fallback, or mock transport. The official adapter
  // enforces a completed response, actual model, no redirects and store:false.
  const result = await getProviderAdapter(protocol).chat({
    messages: [{ role: "user", content: "Reply with READY only." }],
    maxTokens: 256, timeoutMs: 15000, requireResponseModel: true,
  }, config);
  if (!result.ok || result.content.trim() !== "READY") return fail("PROVIDER_WITNESS_FAILED");
  if (!isExpectedModel(model, result.model)) return fail("UNEXPECTED_RESPONSE_MODEL");
  console.log(JSON.stringify({ ok: true, marker: "READY", model: result.model,
    protocol, latencyMs: result.latencyMs, at: new Date().toISOString(),
    scope: "direct-adapter-only-not-hosted-app-acceptance" }));
}

// Never print provider diagnostics, configuration, secrets or stack traces.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => fail("WITNESS_RUNTIME_FAILED"));
}
