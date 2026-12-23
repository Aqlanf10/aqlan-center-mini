#!/usr/bin/env node
/**
 * مشغّل ومراقب خادم النموذج المحلي للتشغيل التطويري/المحلي (Auto-Start / Stop / Status)
 *
 * يُستخدم في بيئة التشغيل المحلية فقط (وليس على Railway السحابي):
 *   node scripts/local-ai-server.mjs start   # تشغيل الخادم المحلي من القرص D (دون استنزاف C)
 *   node scripts/local-ai-server.mjs status  # فحص الحالة والنموذج وزمن الاستجابة
 *   node scripts/local-ai-server.mjs stop    # إيقاف الخادم المحلي بأمان
 */

import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const ROOT_DIR = process.env.LOCAL_LLM_HOME || "D:\\aqlan-local-llm";
const BIN_PATH = process.env.LLAMA_SERVER_BIN || join(ROOT_DIR, "bin", "llama-server.exe");
const MODEL_PROFILE = process.env.LOCAL_LLM_MODEL || "qwen2.5-1.5b-instruct-q4_k_m";
const MODEL_PATH =
  process.env.LOCAL_LLM_MODEL_PATH ||
  (existsSync(join(ROOT_DIR, "models", `${MODEL_PROFILE}.gguf`))
    ? join(ROOT_DIR, "models", `${MODEL_PROFILE}.gguf`)
    : join(ROOT_DIR, "models", "qwen2.5-0.5b-instruct-q4_k_m.gguf"));
const PORT = Number(process.env.LOCAL_LLM_PORT || 8088);
const PID_FILE = join(ROOT_DIR, "llama-server.pid");

async function checkHealth() {
  const t0 = Date.now();
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { running: false, status: res.status };
    const body = await res.json().catch(() => ({}));
    return { running: body?.status === "ok", latencyMs: Date.now() - t0, modelPath: MODEL_PATH, port: PORT };
  } catch {
    return { running: false, port: PORT };
  }
}

async function cmdStart() {
  const health = await checkHealth();
  if (health.running) {
    console.log(JSON.stringify({ ok: true, alreadyRunning: true, ...health }));
    return;
  }
  if (!existsSync(BIN_PATH)) {
    console.error(JSON.stringify({ ok: false, error: `llama-server binary not found at ${BIN_PATH}` }));
    process.exit(1);
  }
  if (!existsSync(MODEL_PATH)) {
    console.error(JSON.stringify({ ok: false, error: `GGUF model not found at ${MODEL_PATH}` }));
    process.exit(1);
  }

  const child = spawn(
    BIN_PATH,
    [
      "--model", MODEL_PATH,
      "--alias", MODEL_PROFILE,
      "--host", "127.0.0.1",
      "--port", String(PORT),
      "--ctx-size", String(process.env.LOCAL_LLM_CTX_SIZE || 2048),
      "--threads", String(process.env.LOCAL_LLM_THREADS || 4),
      "--jinja",
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  child.unref();
  writeFileSync(PID_FILE, String(child.pid), "utf8");

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const h = await checkHealth();
    if (h.running) {
      console.log(JSON.stringify({ ok: true, started: true, pid: child.pid, ...h }));
      return;
    }
  }
  console.error(JSON.stringify({ ok: false, error: "Timed out waiting for local llama-server /health" }));
  process.exit(1);
}

async function cmdStop() {
  if (!existsSync(PID_FILE)) {
    console.log(JSON.stringify({ ok: true, stopped: false, reason: "No PID file found" }));
    return;
  }
  const pid = Number(readFileSync(PID_FILE, "utf8").trim());
  try {
    if (Number.isInteger(pid) && pid > 0) process.kill(pid);
  } catch {
    // already exited
  }
  try { unlinkSync(PID_FILE); } catch {}
  console.log(JSON.stringify({ ok: true, stopped: true, pid }));
}

const cmd = process.argv[2] || "status";
if (cmd === "start") {
  await cmdStart();
} else if (cmd === "stop") {
  await cmdStop();
} else {
  console.log(JSON.stringify(await checkHealth(), null, 2));
}
