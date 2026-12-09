import { afterEach, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { DEVICE_RESTORE_CHUNK_BYTES, deviceRestoreConfig } from "../lib/restore/device-policy";
import { cancelDeviceRestoreUpload, deviceRestoreStatus, runDeviceRestore, sendDeviceRestoreChunk, startDeviceRestore } from "../lib/restore/device";
import { isDeviceRestoreOwner } from "../lib/restore/device-owner";
import { readTarGzEntries } from "../lib/restore/archive";

const user = 27;
const sample = Buffer.from("synthetic archive bytes");
const base = {
  DATABASE_ENVIRONMENT: "test", DATABASE_URL: "postgres://owner@127.0.0.1:54355/trial",
  DOCUMENTS_DIR: "/private/documents", RAILWAY_VOLUME_MOUNT_PATH: "/private",
  DEVICE_RESTORE_PRIVATE_TARGET: "true", DEVICE_RESTORE_ENABLED: "true",
  DEVICE_RESTORE_TRUSTED_SHA256: createHash("sha256").update(sample).digest("hex"),
  DEVICE_RESTORE_TRUSTED_BYTES: String(sample.length), DEVICE_RESTORE_DATABASE_URL: "postgres://restore@127.0.0.1:54356/aqlan_restore_trial",
  DEVICE_RESTORE_PRIVATE_DIR: "/private/restore",
};
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "device-restore-qa-"));
  dirs.push(root);
  return deviceRestoreConfig({ ...base, DEVICE_RESTORE_PRIVATE_DIR: root })!;
}

it("fails closed on Production, uncertain targets, URL overrides, missing pins and shared documents", () => {
  expect(deviceRestoreConfig(base)).toBeTruthy();
  for (const bad of [
    { DATABASE_ENVIRONMENT: "production" }, { RAILWAY_ENVIRONMENT_NAME: "production" },
    { RAILWAY_PROJECT_ID: "synthetic" }, { DEVICE_RESTORE_ENABLED: "false" },
    { DEVICE_RESTORE_TRUSTED_SHA256: "" }, { DEVICE_RESTORE_TRUSTED_BYTES: "0" },
    { DEVICE_RESTORE_PRIVATE_DIR: "/private/documents/restore" }, { DEVICE_RESTORE_PRIVATE_DIR: "/private" },
    { DEVICE_RESTORE_DATABASE_URL: "postgres://restore@127.0.0.1:54355/aqlan_restore_trial" },
    { DEVICE_RESTORE_DATABASE_URL: base.DEVICE_RESTORE_DATABASE_URL + "?sslmode=disable" },
    { DEVICE_RESTORE_DATABASE_URL: base.DEVICE_RESTORE_DATABASE_URL.replace("127.0.0.1", "example.com") },
    { PGHOST: "host" },
  ]) expect(deviceRestoreConfig({ ...base, ...bad })).toBeNull();
});

it("supports a large synthetic archive size without weakening the per-request limit", () => {
  expect(deviceRestoreConfig({ ...base, DEVICE_RESTORE_TRUSTED_BYTES: "150000000" })?.bytes).toBe(150000000);
  expect(DEVICE_RESTORE_CHUNK_BYTES).toBe(1048576);
});

it("rejects a shared directory", async () => {
  const config = await fixture();
  await chmod(config.root, 0o755);
  await expect(deviceRestoreStatus(config, user)).rejects.toMatchObject({ status: 503 });
});

it("resumes only the same owner's upload and cancels just the temporary input", async () => {
  const config = await fixture();
  const bytes = Buffer.alloc(DEVICE_RESTORE_CHUNK_BYTES, 1);
  config.bytes = bytes.length + sample.length;
  const first = await startDeviceRestore(config, user, config.bytes);
  await expect(startDeviceRestore(config, user + 1, config.bytes)).rejects.toMatchObject({ status: 409 });
  await expect(sendDeviceRestoreChunk(config, user + 1, first.id!, 0, bytes)).rejects.toMatchObject({ status: 409 });
  const multiple = await Promise.allSettled([
    sendDeviceRestoreChunk(config, user, first.id!, 0, bytes),
    sendDeviceRestoreChunk(config, user, first.id!, 0, bytes),
  ]);
  expect(multiple.filter((res) => res.status === "fulfilled")).toHaveLength(1);
  expect(await startDeviceRestore(config, user, config.bytes)).toMatchObject({ id: first.id, received: bytes.length });
  await expect(sendDeviceRestoreChunk(config, user, first.id!, bytes.length, sample.subarray(1))).rejects.toMatchObject({ status: 400 });
  expect(await sendDeviceRestoreChunk(config, user, first.id!, bytes.length, sample)).toEqual({ received: config.bytes });
  expect(await cancelDeviceRestoreUpload(config, user, first.id!)).toEqual({ phase: "idle" });
  await expect(stat(path.join(config.root, "incoming.tar.gz"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects wrong archive bytes before opening the target or rechecking authority", async () => {
  const config = await fixture();
  const first = await startDeviceRestore(config, user, config.bytes);
  await sendDeviceRestoreChunk(config, user, first.id!, 0, Buffer.alloc(config.bytes, 8));
  const proveOwner = vi.fn();
  await expect(runDeviceRestore(config, user, first.id!, proveOwner)).rejects.toMatchObject({ status: 422 });
  expect(proveOwner).not.toHaveBeenCalled();
  expect(await deviceRestoreStatus(config, user)).toMatchObject({ phase: "uploading", received: 0 });
});

it("bounds expanded archive size", async () => {
  const config = await fixture();
  const archive = path.join(config.root, "synthetic.tar.gz");
  await writeFile(archive, gzipSync(Buffer.alloc(2048)));
  await expect(readTarGzEntries(archive, 1024)).rejects.toThrow("Expanded backup exceeds restore limit.");
});

it("requires both explicitly bound Mini owner identifiers and the live admin role", () => {
  const session = { userId: 27, username: "qa-owner", role: "admin", partyId: null };
  const env = { DEVICE_RESTORE_OWNER_USER_ID: "27", DEVICE_RESTORE_OWNER_USERNAME: "qa-owner" };
  expect(isDeviceRestoreOwner(session, env)).toBe(true);
  expect(isDeviceRestoreOwner(session, {})).toBe(false);
  expect(isDeviceRestoreOwner({ ...session, userId: 28 }, env)).toBe(false);
  expect(isDeviceRestoreOwner({ ...session, username: "other" }, env)).toBe(false);
  expect(isDeviceRestoreOwner({ ...session, role: "doctor" }, env)).toBe(false);
});

it("requires Mini Staging identity and dedicated CA rather than accepting the other project's settings", () => {
  const mainCa = "-----BEGIN CERTIFICATE-----\nSYNTHETIC-APP-ANCHOR\n-----END CERTIFICATE-----";
  const restoreCa = "-----BEGIN CERTIFICATE-----\nSYNTHETIC-MINI-RESTORE-ANCHOR\n-----END CERTIFICATE-----";
  const hosted = { ...base, DATABASE_ENVIRONMENT: "staging", RAILWAY_ENVIRONMENT_NAME: "staging",
    RAILWAY_PROJECT_ID: "synthetic-mini", RAILWAY_ENVIRONMENT_ID: "synthetic-mini-staging",
    DEVICE_RESTORE_RAILWAY_PROJECT_ID: "synthetic-mini", DEVICE_RESTORE_RAILWAY_ENVIRONMENT_ID: "synthetic-mini-staging",
    DATABASE_URL: "postgresql://app@mini-active.railway.internal/clinic",
    DEVICE_RESTORE_DATABASE_URL: "postgresql://restore@mini-restore.railway.internal/aqlan_restore_trial",
    PGSSL_ROOT_CERT_PEM: mainCa };
  expect(deviceRestoreConfig(hosted)).toBeNull();
  expect(deviceRestoreConfig({ ...hosted, DEVICE_RESTORE_TLS_ROOT_CERT_PEM: mainCa })).toBeNull();
  const ready = { ...hosted, DEVICE_RESTORE_TLS_ROOT_CERT_PEM: restoreCa };
  expect(deviceRestoreConfig(ready)?.tls).toEqual({ rootCertPem: restoreCa });
  expect(deviceRestoreConfig({ ...ready, DEVICE_RESTORE_RAILWAY_PROJECT_ID: "synthetic-experimental" })).toBeNull();
  expect(deviceRestoreConfig({ ...ready, DEVICE_RESTORE_RAILWAY_ENVIRONMENT_ID: "synthetic-experimental-trial" })).toBeNull();
  expect(deviceRestoreConfig({ ...ready, RAILWAY_ENVIRONMENT_NAME: "production" })).toBeNull();
  expect(ready.PGSSL_ROOT_CERT_PEM).toBe(mainCa);
});
