import type { DbClient } from "./db";
export const STAFF_LIFECYCLE_LOCK_KEY: "aqlan.canonical.identity.substrate.v1:public";
export const MIGRATION_TARGET_HELD: "MIGRATION_TARGET_HELD";
export function requireLegacyTarget(client: Pick<DbClient, "query">): Promise<void>;
export function acquireRestoreLifecycleLock(client: Pick<DbClient, "query">): Promise<void>;
