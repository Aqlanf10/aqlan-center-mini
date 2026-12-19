#!/usr/bin/env node
/**
 * أداة الإصدار والإلغاء المستقلة لهوية المالك (خارج اتصال التطبيق).
 *
 * هذه الأداة مستقلة كليًا عن التطبيق التشغيلي:
 *  - لا تقرأ DATABASE_URL الخاصة بالعيادة ولا تتصل بجدول users.
 *  - لا تقرأ SESSION_SECRET ولا تنشئ جلسات أو كلمات مرور.
 *  - تتصل حصريًا بقاعدة إثبات الهوية المستقلة عبر OWNER_PROOF_ISSUER_URL
 *    (بدور proof_issuer لإصدار رمز قصير العمر لمرة واحدة أو إلغاء الربط).
 *  - لا تحفظ الرمز الخام في القاعدة ولا تكتبه في سجلات النظام؛ يُعرض لمرة واحدة
 *    للمشغّل لتسليمه للمالك خلال نافذة الصلاحية (حتى 60 ثانية).
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;

const SCHEMA_SQL_PATH = fileURLToPath(
  new URL("../schema/owner-proof-authority.sql", import.meta.url),
);
const TARGET_PREFIX = "aqlan-owner-target:v1:";

function isValidScope(value) {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value, "utf8") >= 1 &&
    Buffer.byteLength(value, "utf8") <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}

function isValidCredentialVersion(value) {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value, "utf8") >= 1 &&
    Buffer.byteLength(value, "utf8") <= 128 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

function isValidAccountId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isValidPgIdentifier(value) {
  return (
    typeof value === "string" &&
    /^[a-z_][a-z0-9_]{0,62}$/.test(value) &&
    !value.startsWith("pg_") &&
    !["public", "none", "current_user", "session_user", "current_role", "user"].includes(value)
  );
}

function quotePgIdent(identifier) {
  if (!isValidPgIdentifier(identifier)) {
    throw new Error(`معرّف دور PostgreSQL غير صالح: ${String(identifier)}`);
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}

function parseTargetDescriptor(raw) {
  if (typeof raw !== "string" || !raw.startsWith(TARGET_PREFIX)) return null;
  const parts = raw.slice(TARGET_PREFIX.length).split(":");
  if (parts.length !== 4) return null;
  const [clinic, environment, accountRaw, credentialVersion] = parts;
  if (!/^[1-9][0-9]*$/.test(accountRaw)) return null;
  const accountId = Number(accountRaw);
  if (
    !isValidScope(clinic) ||
    !isValidScope(environment) ||
    !isValidAccountId(accountId) ||
    !isValidCredentialVersion(credentialVersion)
  ) {
    return null;
  }
  return { clinic, environment, accountId, credentialVersion };
}

function isLocalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = (parsed.hostname || "").toLowerCase();
    const socketHost = parsed.searchParams.get("host") || "";
    if (host.includes(".rlwy.net") || host.includes(".railway.internal")) {
      return false;
    }
    if (socketHost.startsWith("/")) return true;
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    const emptyHostMatch = /^postgres(?:ql)?:\/\/(?:[^/?#@]*@)?(\/.*)$/i.exec(rawUrl);
    if (!emptyHostMatch) return false;
    try {
      const parsed = new URL(`postgresql://localhost${emptyHostMatch[1]}`);
      return (parsed.searchParams.get("host") || "").startsWith("/");
    } catch {
      return false;
    }
  }
}

function sslModeFromUrl(rawUrl) {
  const match = /[?&]sslmode=([a-z-]+)/i.exec(rawUrl);
  return match ? match[1].toLowerCase() : null;
}

function isProductionTlsContext() {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.DATABASE_ENVIRONMENT === "production" ||
    Boolean(process.env.RAILWAY_PROJECT_ID) ||
    Boolean(process.env.RAILWAY_SERVICE_ID)
  );
}

function readTrustedRootCa(env = process.env) {
  const inline = (env.PGSSL_ROOT_CERT_PEM || "").trim();
  if (inline) {
    if (
      !inline.startsWith("-----BEGIN CERTIFICATE-----") ||
      !inline.endsWith("-----END CERTIFICATE-----")
    ) {
      throw new Error(
        "PGSSL_ROOT_CERT_PEM مضبوط لكن محتواه ليس شهادة PEM صالحة — التحقق الكامل لن يُخفَّض بصمت.",
      );
    }
    return `${inline}\n`;
  }
  const certPath = (env.PGSSL_ROOT_CERT || "").trim();
  if (!certPath) return null;
  try {
    return readFileSync(certPath, "utf8");
  } catch (error) {
    throw new Error(
      `PGSSL_ROOT_CERT مضبوط إلى «${certPath}» لكن تعذّرت قراءته (${error instanceof Error ? error.message : "خطأ غير معروف"}).`,
    );
  }
}

export function sslConfigFor(rawUrl, env = process.env) {
  const sslmode = sslModeFromUrl(rawUrl);
  if (sslmode === "disable") {
    if (isLocalUrl(rawUrl)) return false;
    const isProd =
      env.NODE_ENV === "production" ||
      env.DATABASE_ENVIRONMENT === "production" ||
      Boolean(env.RAILWAY_PROJECT_ID) ||
      Boolean(env.RAILWAY_SERVICE_ID) ||
      isProductionTlsContext();
    if (isProd) {
      throw new Error("رفض أمان TLS: sslmode=disable على مضيف بعيد في بيئة إنتاج أو Railway مرفوض.");
    }
    return false;
  }
  if (isLocalUrl(rawUrl)) return false;

  const ca = readTrustedRootCa(env);
  if (ca) {
    return { rejectUnauthorized: true, ca: [ca] };
  }
  if (sslmode === "verify-full" || sslmode === "verify-ca") {
    throw new Error(
      `sslmode=${sslmode} يطلب التحقق من الشهادة، لكن PGSSL_ROOT_CERT_PEM و PGSSL_ROOT_CERT غير مضبوطين.`,
    );
  }
  return { rejectUnauthorized: false };
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[arg.slice(2)] = next;
          i += 1;
        } else {
          flags[arg.slice(2)] = "true";
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: positional[0] ?? "help", flags };
}

function printHelp() {
  console.log(
    [
      "أداة جهة إثبات هوية المالك المستقلة (owner_proof)",
      "",
      "الأوامر:",
      "  1) إصدار رمز لمرة واحدة (صالح حتى 60 ثانية):",
      "     OWNER_PROOF_ISSUER_URL='postgresql://...' node scripts/owner-proof-authority.mjs issue \\",
      "       --target 'aqlan-owner-target:v1:<clinic>:<env>:<accountId>:<credentialVersion>' [--ttl 60]",
      "     أو بتمرير الحقول صراحةً:",
      "       --clinic <clinic> --environment <env> --account-id <id> --credential-version <ver> [--ttl 60]",
      "",
      "  2) إلغاء الربط القائم أو الدعوة المعلّقة فورًا:",
      "     OWNER_PROOF_ISSUER_URL='postgresql://...' node scripts/owner-proof-authority.mjs revoke \\",
      "       --clinic <clinic> --environment <env>",
      "",
      "  3) فحص حالة النطاق (بلا أسرار):",
      "     OWNER_PROOF_ISSUER_URL='postgresql://...' node scripts/owner-proof-authority.mjs status \\",
      "       --clinic <clinic> --environment <env>",
      "",
      "  4) تهيئة قاعدة إثبات معزولة للتجربة المحلية (Loopback فقط — ترفض القواعد غير الفارغة):",
      "     OWNER_PROOF_BOOTSTRAP_URL='postgresql://127.0.0.1:5432/owner_proof_rehearsal?sslmode=disable' \\",
      "       node scripts/owner-proof-authority.mjs provision-local [--json]",
    ].join("\n"),
  );
}

async function withClient(connectionString, work) {
  const client = new Client({
    connectionString,
    ssl: sslConfigFor(connectionString),
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function runProvisionLocal(flags) {
  const bootstrapUrl = (
    flags["bootstrap-url"] ||
    process.env.OWNER_PROOF_BOOTSTRAP_URL ||
    ""
  ).trim();
  if (!bootstrapUrl) {
    throw new Error("مرّر OWNER_PROOF_BOOTSTRAP_URL أو --bootstrap-url لقاعدة الإثبات المحلية الفارغة.");
  }
  if (!isLocalUrl(bootstrapUrl)) {
    throw new Error("أمر provision-local مخصّص لقواعد الاختبار المحلية (127.0.0.1 / localhost / Unix socket) فقط.");
  }

  const suffix = randomBytes(6).toString("hex");
  const issuerUser = flags["issuer-role"] || `owner_issuer_${suffix}`;
  const redeemerUser = flags["redeemer-role"] || `owner_redeemer_${suffix}`;
  if (!isValidPgIdentifier(issuerUser) || !isValidPgIdentifier(redeemerUser) || issuerUser === redeemerUser) {
    throw new Error("أسماء أدوار الاختبار غير صالحة أو متطابقة.");
  }
  const issuerPass = randomBytes(24).toString("hex");
  const redeemerPass = randomBytes(24).toString("hex");

  const sql = await readFile(SCHEMA_SQL_PATH, "utf8");

  await withClient(bootstrapUrl, async (client) => {
    const { rows: [check] } = await client.query(`
      SELECT
        (SELECT count(*)::int
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f')) AS public_tables,
        pg_catalog.to_regnamespace('owner_proof') IS NOT NULL AS has_owner_proof
    `);
    if (check.public_tables > 0) {
      throw new Error("قاعدة البيانات الهدف تحتوي جداول تطبيق في public — يجب أن تكون قاعدة إثبات مستقلة وفارغة.");
    }
    if (!check.has_owner_proof) {
      await client.query(sql);
    }
    await client.query(
      `CREATE ROLE ${quotePgIdent(issuerUser)} LOGIN PASSWORD '${issuerPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_issuer`,
    );
    await client.query(
      `CREATE ROLE ${quotePgIdent(redeemerUser)} LOGIN PASSWORD '${redeemerPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_redeemer`,
    );
  });

  const buildRoleUrl = (username, password) => {
    const parsed = new URL(bootstrapUrl);
    parsed.username = username;
    parsed.password = password;
    return parsed.toString();
  };

  const result = {
    ok: true,
    issuerUrl: buildRoleUrl(issuerUser, issuerPass),
    redeemerUrl: buildRoleUrl(redeemerUser, redeemerPass),
    issuerRole: issuerUser,
    redeemerRole: redeemerUser,
  };

  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    console.log("✓ جُهِّزت قاعدة إثبات الهوية المحلية المستقلة بنجاح.");
    console.log(`OWNER_PROOF_ISSUER_URL=${result.issuerUrl}`);
    console.log(`OWNER_PROOF_REDEEMER_URL=${result.redeemerUrl}`);
  }
}

function resolveScopeAndIdentity(flags, requireAccount) {
  const fromTarget = flags.target ? parseTargetDescriptor(flags.target) : null;
  if (flags.target && !fromTarget) {
    throw new Error("صيغة --target غير صالحة. انسخ معرّف هدف الربط كاملًا من بطاقة هوية المالك في الإعدادات.");
  }
  const clinic = fromTarget?.clinic ?? flags.clinic ?? process.env.OWNER_PROOF_CLINIC ?? "";
  const environment =
    fromTarget?.environment ?? flags.environment ?? flags.env ?? process.env.OWNER_PROOF_ENVIRONMENT ?? "";

  if (!isValidScope(clinic) || !isValidScope(environment)) {
    throw new Error("مرّر --clinic و --environment صالحين (حروف إنجليزية وأرقام و . _ - حتى 64 حرفًا).");
  }
  if (!requireAccount) {
    return { clinic, environment };
  }

  const accountId =
    fromTarget?.accountId ??
    (/^[1-9][0-9]*$/.test(String(flags["account-id"] ?? "")) ? Number(flags["account-id"]) : NaN);
  const credentialVersion =
    fromTarget?.credentialVersion ?? String(flags["credential-version"] ?? "").trim();

  if (!isValidAccountId(accountId)) {
    throw new Error("مرّر معرّف حساب موجبًا وصحيحًا عبر --account-id أو --target.");
  }
  if (!isValidCredentialVersion(credentialVersion)) {
    throw new Error("مرّر نسخة بيانات الدخول الصحيحة عبر --credential-version أو --target.");
  }
  return { clinic, environment, accountId, credentialVersion };
}

function requireIssuerUrl(flags) {
  const url = String(flags["issuer-url"] || process.env.OWNER_PROOF_ISSUER_URL || "").trim();
  if (!url) {
    throw new Error("مرّر رابط اتصال المُصدر المستقل عبر OWNER_PROOF_ISSUER_URL أو --issuer-url.");
  }
  return url;
}

async function runIssue(flags) {
  const issuerUrl = requireIssuerUrl(flags);
  const { clinic, environment, accountId, credentialVersion } = resolveScopeAndIdentity(flags, true);
  const ttlRaw = flags.ttl !== undefined ? Number(flags.ttl) : 60;
  if (!Number.isInteger(ttlRaw) || ttlRaw < 1 || ttlRaw > 60) {
    throw new Error("مدة صلاحية الرمز (--ttl) يجب أن تكون عددًا صحيحًا بين 1 و 60 ثانية.");
  }

  const rawCode = randomBytes(32);
  const digest = createHash("sha256").update(rawCode).digest();

  const accepted = await withClient(issuerUrl, async (client) => {
    const { rows: [row] } = await client.query(
      "SELECT owner_proof.issue($1, $2, $3, $4, $5, $6) AS ok",
      [clinic, environment, accountId, credentialVersion, digest, ttlRaw],
    );
    return row?.ok === true;
  });

  if (!accepted) {
    rawCode.fill(0);
    throw new Error(
      "رفضت جهة الإثبات إصدار الرمز — قد يوجد مالك مرتبط بالفعل في هذا النطاق (استخدم revoke أولًا عند الحاجة).",
    );
  }

  const hexCode = rawCode.toString("hex");
  rawCode.fill(0);

  if (flags["code-only"] === "true") {
    process.stdout.write(`${hexCode}\n`);
    return;
  }
  if (flags.json === "true") {
    process.stdout.write(
      `${JSON.stringify({ ok: true, clinic, environment, accountId, ttlSeconds: ttlRaw, code: hexCode })}\n`,
    );
    return;
  }

  console.log("✓ صدر رمز ربط هوية المالك لمرة واحدة (لا يُحفظ في السجلات):");
  console.log(`  العيادة: ${clinic} · البيئة: ${environment} · معرّف الحساب: ${accountId} · الصلاحية: ${ttlRaw} ثانية`);
  console.log(`  الرمز: ${hexCode}`);
}

async function runRevoke(flags) {
  const issuerUrl = requireIssuerUrl(flags);
  const { clinic, environment } = resolveScopeAndIdentity(flags, false);

  const revoked = await withClient(issuerUrl, async (client) => {
    const { rows: [row] } = await client.query(
      "SELECT owner_proof.revoke_binding($1, $2) AS ok",
      [clinic, environment],
    );
    return row?.ok === true;
  });

  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify({ ok: revoked, clinic, environment })}\n`);
    if (!revoked) process.exitCode = 1;
    return;
  }

  if (!revoked) {
    console.error(`لا يوجد ربط نشط أو دعوة معلّقة لإلغائها في النطاق (${clinic} / ${environment}).`);
    process.exitCode = 1;
    return;
  }
  console.log(`✓ أُلغي ربط هوية المالك (وأي دعوة معلّقة) فورًا للنطاق (${clinic} / ${environment}).`);
}

async function runStatus(flags) {
  const issuerUrl = requireIssuerUrl(flags);
  const { clinic, environment } = resolveScopeAndIdentity(flags, false);

  const summary = await withClient(issuerUrl, async (client) => {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
    try {
      const { rows } = await client.query(
        "SELECT * FROM owner_proof.issuer_scope_summary($1, $2)",
        [clinic, environment],
      );
      await client.query("COMMIT");
      return rows[0] ?? null;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  const payload = summary
    ? {
        clinic,
        environment,
        hasBoundOwner: Boolean(summary.has_bound_owner),
        boundAccountId: summary.bound_account_id ?? null,
        bindingVersion: String(summary.binding_version),
        hasPendingCode: Boolean(summary.has_pending_code),
        pendingAccountId: summary.pending_account_id ?? null,
        pendingExpiresAt: summary.pending_expires_at
          ? new Date(summary.pending_expires_at).toISOString()
          : null,
      }
    : {
        clinic,
        environment,
        hasBoundOwner: false,
        boundAccountId: null,
        bindingVersion: "0",
        hasPendingCode: false,
        pendingAccountId: null,
        pendingExpiresAt: null,
      };

  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return;
  }
  console.log(JSON.stringify(payload, null, 2));
}

async function main() {
  const { command, flags } = parseFlags(process.argv.slice(2));
  if (command === "help" || command === "-h" || command === "--help" || flags.help === "true") {
    printHelp();
    return;
  }
  if (command === "provision-local") {
    await runProvisionLocal(flags);
    return;
  }
  if (command === "issue") {
    await runIssue(flags);
    return;
  }
  if (command === "revoke") {
    await runRevoke(flags);
    return;
  }
  if (command === "status") {
    await runStatus(flags);
    return;
  }
  throw new Error(`أمر غير معروف: ${command}. شغّل بعلم --help لعرض الأوامر المدعومة.`);
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    // Never echo raw flags or secrets in error output.
    const safeMessage = error instanceof Error ? error.message : "فشل تنفيذ أمر جهة الإثبات.";
    console.error(`خطأ: ${safeMessage}`);
    process.exit(1);
  });
}
