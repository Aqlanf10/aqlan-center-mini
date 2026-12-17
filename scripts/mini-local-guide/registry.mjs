// Synthetic, offline test adapter only. No identity or grants from the question.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { SYSTEM_FEATURES, findSystemFeature } from "../../lib/ai-tools/system-feature-registry.ts";
import { canUseAiChat, canViewFinancialReports, canManageInventory, canHandleMoney } from "../../lib/roles.ts";

// Numeric step references must be reviewed again if the source changes.
const body = readFileSync(new URL("../../lib/ai-tools/system-feature-registry.ts", import.meta.url),
  "utf8").replaceAll("\r\n", "\n");
const digest = createHash("sha256").update(body).digest("hex");
if (digest !== "2f070857d46e4407c14d3c149725d54d8f389fabaedb6adfc410ad8e50a0d1ab") throw new Error("Guide changed, review sections before use");
const fixtures = {
  owner: ["admin", null],
  desk: ["reception", { canUseAiChat: true }],
  disabled: ["reception", null],
  clinician: ["doctor", null],
  restricted: ["assistant", { canUseAiChat: true }],
};
const profiles = {};
for (const [name, [role, grants]] of Object.entries(fixtures)) {
  profiles[name] = SYSTEM_FEATURES.filter(f =>
    canUseAiChat(role, grants) && f.allowedRoles.includes(role)
    && (f.id !== "reports" || canViewFinancialReports(role))
    && (f.id !== "inventory" || canManageInventory(role))
    && (f.id !== "billing_invoices" || canHandleMoney(role))
  ).map(f => f.id);
}
const baseline = JSON.parse(readFileSync(0, "utf8")).map(([profile, text]) => {
  const [role, grants] = fixtures[profile];
  const start = performance.now();
  const result = canUseAiChat(role, grants) ? findSystemFeature(text, role)?.id : null;
  return [result ?? null, performance.now() - start];
});
console.log(JSON.stringify({ profiles, baseline, features: SYSTEM_FEATURES.map(
  ({ id, name, howToSteps }) => [id, { name, steps: howToSteps }]
)}));
