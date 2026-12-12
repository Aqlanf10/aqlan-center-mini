import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const script = resolve(process.cwd(), "scripts/openai-live-witness.mjs");

describe("isolated OpenAI operator witness", () => {
  it.each([
    [{}, "OPT_IN_REQUIRED"],
    [{ AQLAN_OPENAI_WITNESS: "1", DATABASE_URL: "synthetic" }, "ISOLATED_ENVIRONMENT_REQUIRED"],
    [{ AQLAN_OPENAI_WITNESS: "1", NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "TLS_VERIFICATION_REQUIRED"],
    [{ AQLAN_OPENAI_WITNESS: "1" }, "API_KEY_REQUIRED"],
    [{ AQLAN_OPENAI_WITNESS: "1", OPENAI_API_KEY: "synthetic" }, "MODEL_REQUIRED"],
    [{ AQLAN_OPENAI_WITNESS: "1", OPENAI_API_KEY: "synthetic", AQLAN_WITNESS_MODEL: "gpt-4o", AQLAN_WITNESS_PROTOCOL: "invalid" }, "INVALID_PROTOCOL"],
  ] as const)("refuses invalid invocation before provider imports", (env, code) => {
    const child = spawnSync(process.execPath, [script], { env: { NODE_ENV: "test", ...env }, encoding: "utf8", timeout: 5000 });
    expect(child.status).toBe(1);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout)).toEqual({ ok: false, code });
  });

  it("accepts only the exact model or a dated snapshot without invoking the API", () => {
    const child = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { isExpectedModel } from ${JSON.stringify(pathToFileURL(script).href)};
      console.log(JSON.stringify(["gpt-4o", "gpt-4o-2024-08-06", "gpt-4o-mini", "gpt-4o-other", "", null].map(actual => isExpectedModel("gpt-4o", actual))));`
    ], { env: { NODE_ENV: "test" }, encoding: "utf8", timeout: 5000 });
    expect(child.status).toBe(0);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout)).toEqual([true, true, false, false, false, false]);
  });
});
