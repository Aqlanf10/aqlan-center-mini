// Authorized synthetic administrator, already signed in to the verified Staging origin.
// Run as a browser DevTools Snippet. Never reads or prints cookies, API keys or raw responses.
// One saved-key probe; may consume a provider request, updates last-test state and audit only.
// No patient data, production requests, or retries. Pair positive evidence with deployed SHA;
// this is the application's probe witness, not raw upstream metadata or ordinary chat acceptance.
async function stagingOpenAiSavedKeyWitness(origin, transport, timeoutSignal) {
  const staging = "https://staging-web-staging-0d39.up.railway.app";
  const path = "/api/settings/ai/providers/openai/test";
  if (origin !== staging) return { ok: false, classification: "wrong_origin" };
  let response;
  try {
    response = await transport(staging + path, {
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: "{}", signal: timeoutSignal,
    });
  } catch {
    return { ok: false, classification: "transport_failure" };
  }
  const status = response.status;
  if (response.url !== staging + path || response.redirected) return { ok: false, classification: "unexpected_response_url", status };
  if (!response.ok) return { ok: false, classification: status === 401 || status === 403 ? "authorization_required" : status === 429 ? "rate_limited" : "http_failure", status };
  // The route sets exactly no-store. Reject ambiguous extension/quoted directives.
  if ((response.headers.get("cache-control") ?? "").trim().toLowerCase() !== "no-store") return { ok: false, classification: "cache_policy_missing", status };
  let outcome;
  try { outcome = await response.json(); } catch { return { ok: false, classification: "invalid_json", status }; }
  if (outcome?.ok !== true || typeof outcome.message !== "string") return { ok: false, classification: "provider_not_verified", status };
  const direct = /^الاتصال ناجح بـ OpenAI — النموذج ([A-Za-z0-9][A-Za-z0-9._:-]{0,127})(?: \(\d+ م\.ث\))?$/.exec(outcome.message);
  if (!direct || !Number.isFinite(outcome.latencyMs) || outcome.latencyMs < 0) return { ok: false, classification: "not_direct_saved_key_witness", status };
  return { ok: true, classification: "direct_saved_key_probe", status, model: direct[1], latencyMs: outcome.latencyMs, observedAt: new Date().toISOString() };
}

void stagingOpenAiSavedKeyWitness(globalThis.location?.origin, globalThis.fetch?.bind(globalThis), globalThis.AbortSignal?.timeout?.(45000))
  .then((result) => console.info(JSON.stringify(result)));
