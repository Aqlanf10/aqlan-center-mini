import { createHash } from "node:crypto";
import { sessionCredentialVersion, sessionPermissionVersion, type SessionPayload } from "./auth";
import { CLINIC_TIME_ZONE, getPool, insertAuditRow, usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { parseDoctorPermissions } from "./doctor-permissions";
import { inventoryIntegrationActions } from "./inventory-domain/staff-actions";
import { inventoryIntegrationEnabled } from "./inventory-domain/rollout-flag";
import { isRole } from "./roles";
import { STAFF_ACCESS_ACTIONS, staffActionDefinition } from "./staff-access-actions";
import { refuseStaffAccess, StaffAccessError } from "./staff-access-error";
import { readStaffOwnerScope, verifiesStaffOwnerCredential } from "./owner-proof-runtime";
import { legacyPermissionRevision } from "./staff-access-legacy-revision";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "./staff-permission-envelope";
import type { StaffAccessDirectory, StaffAccessEdit, StaffAccessSummary, StaffAccessTarget } from "./staff-access-types";
import { withTransaction } from "./transactions";
import { receptionHistoryChanges } from "./staff-reception-access-history";

type Reader = Pick<DbPool, "query">;
interface StaffRow {
  id: number; username: string; created_us: string; is_active: boolean;
  display_name: string;
  role: string;
  party_id: number | null;
  password_hash: string;
  permissions: string | null;
  staff_access: unknown;
}
interface Policy {
  revision: number;
  overrides: Record<string, boolean>;
  delegable: string[];
}
const emptyPolicy = (): Policy => ({ revision: 0, overrides: {}, delegable: [] });
const columns = `id, username, display_name, role, is_active, party_id, password_hash, permissions, staff_access,
  (extract(epoch from created_at)*1000000)::bigint::text AS created_us`;
const keys = () => STAFF_ACCESS_ACTIONS.map((action) => action.key);
const isKnown = (key: string) => !!staffActionDefinition(key);
function strictKeys(value: Record<string, unknown>, permitted: string[]) {
  return Object.keys(value).every((key) => permitted.includes(key));
}
function actionList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every((key) => typeof key === "string" && isKnown(key))
  );
}
function policyOf(raw: unknown): Policy | null {
  if (raw === null) return emptyPolicy();
  if (
    !isPlainCapabilityRecord(raw) ||
    !strictKeys(raw, ["revision", "overrides", "delegable"]) ||
    typeof raw.revision !== "number" ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision <= 0 ||
    !isPlainCapabilityRecord(raw.overrides) ||
    !actionList(raw.delegable) ||
    !Object.entries(raw.overrides).every(([key, value]) => isKnown(key) && typeof value === "boolean")
  )
    return null;
  return { revision: raw.revision, overrides: raw.overrides as Record<string, boolean>, delegable: raw.delegable };
}
function available(key: string) {
  return !inventoryIntegrationActions.has(key) || inventoryIntegrationEnabled();
}
function eligibleFor(row: { role: string }, key: string) {
  const action = staffActionDefinition(key);
  return (
    !!action && available(key) && isRole(row.role) && !action.ownerOnly && (!action.eligibleRoles || action.eligibleRoles.includes(row.role))
  );
}
function portable(key: string) {
  const action = staffActionDefinition(key);
  return (
    !!action &&
    !action.requiresVerifiedOwnerGrant &&
    action.allowDelegation !== false &&
    !/(?:^|[.-])own(?:$|[.-])/.test(key)
  );
}
const CANCEL = "finance.invoices.cancel";
function canonicalCancellationOverride(row: Pick<StaffRow, "permissions">) {
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  const value = envelope.kind === "legacy" && envelope.value?.canCancelMistakenInvoices;
  return envelope.kind === "legacy" && typeof value === "boolean" ? value : null;
}

function defaultsOf(row: { role: string; permissions: unknown }): Record<string, boolean> {
  const permissions = parseDoctorPermissions(row.permissions, row.role);
  return Object.fromEntries(
    STAFF_ACCESS_ACTIONS.map((action) => [
      action.key,
      action.legacy(row.role, permissions),
    ]),
  );
}
/** Legacy-only rows keep route-specific defaults. A revoked prerequisite closes explicit dependents too. */
function effectiveOverrides(
  row: { role: string; permissions: unknown },
  policy: Policy,
  ownerVerified: boolean,
): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  const defaults = defaultsOf(row);
  function resolve(key: string, seen: Set<string>): boolean | undefined {
    if (!available(key) || seen.has(key)) return false;
    const definition = staffActionDefinition(key);
    // Published Stage cancellation grants have one source, including during a proof-service outage.
    if (definition?.requiresVerifiedOwnerGrant) return defaults[key];
    const value = policy.overrides[key];
    if (value === false || (value === true && (!ownerVerified || !eligibleFor(row, key)))) return false;
    const deps = definition?.dependencies ?? [];
    for (const dependency of deps) {
      const dep = resolve(dependency, new Set([...seen, key]));
      if (dep === false || (value === true && !(dep ?? defaults[dependency]))) return false;
    }
    return value;
  }
  for (const key of keys()) {
    const override = resolve(key, new Set());
    if (override !== undefined) result[key] = override;
  }
  return result;
}
function validSession(session: SessionPayload, row?: StaffRow) {
  if (
    !row ||
    !row.is_active ||
    !isRole(row.role) ||
    row.id !== session.userId ||
    row.role !== session.role ||
    !Number.isFinite(session.expiresAt) ||
    session.expiresAt <= Date.now() ||
    row.username.toLowerCase() !== session.username?.toLowerCase() ||
    !session.credentialVersion ||
    sessionCredentialVersion(row.password_hash) !== session.credentialVersion
  )
    return false;
  return (
    !["cashier", "accountant"].includes(row.role) ||
    session.permissionVersion ===
      sessionPermissionVersion(row.role, parseDoctorPermissions(row.permissions, row.role).financeAccess)
  );
}
async function rowById(reader: Reader, id: number, lock: "" | " FOR SHARE" | " FOR UPDATE" = "") {
  const { rows } = await reader.query<StaffRow>(`SELECT ${columns} FROM users WHERE id=$1${lock}`, [id]);
  return rows[0];
}
async function verifiedBinding(reader: Reader, lock: boolean, existing?: StaffRow, binding?: Awaited<ReturnType<typeof readStaffOwnerScope>>) {
  binding ??= await readStaffOwnerScope();
  if (!binding.id) return { binding, verified: false };
  const row = existing?.id === binding.id ? existing : await rowById(reader, binding.id, lock ? " FOR SHARE" : "");
  return { binding, verified: await verifiesStaffOwnerCredential(binding, row) };
}

async function resolvedFreshOverrides(
  reader: Reader | undefined,
  row: { id: number; role: string; permissions: unknown },
  policy: Policy,
  lock: boolean,
  current?: StaffRow,
) {
  const binding = await readStaffOwnerScope();
  const candidate = row.id === binding.id;
  const granted = Object.entries(policy.overrides).some(([key, value]) => value && !staffActionDefinition(key)?.requiresVerifiedOwnerGrant);
  if (!candidate && !granted) return effectiveOverrides(row, policy, false);
  const owner = await verifiedBinding(reader ?? getPool(), lock, current, binding);
  const effective = effectiveOverrides(row, policy, owner.verified);
  if (candidate && owner.verified) effective[CANCEL] = true;
  return effective;
}

export async function readStaffActionOverrides(
  session: SessionPayload,
  client?: DbClient,
  readMode?: "snapshot",
): Promise<Record<string, boolean> | null> {
  const reader = client ?? getPool();
  const lock = !!client && readMode !== "snapshot";
  const row = await rowById(reader, session.userId, lock ? " FOR SHARE" : "");
  if (!validSession(session, row)) return null;
  const policy = policyOf(row.staff_access);
  if (!policy) return null;
  const overrides = await resolvedFreshOverrides(reader, row, policy, lock, row);
  return validSession(session, row) ? overrides : null;
}

/** Use the supplied transaction for mutations. The row SHARE lock serializes a concurrent revocation. */
export async function readStaffActionOverride(
  session: SessionPayload,
  key: string,
  client?: DbClient,
  readMode?: "snapshot",
): Promise<boolean | undefined> {
  if (!isKnown(key)) return false;
  const result = await readStaffActionOverrides(session, client, readMode);
  return result ? result[key] : false;
}

/** Existing DB command already proved actor credentials and pinned this account. No identity is accepted from HTTP fields. */
export async function readStaffActionOverrideForAccount(
  client: Reader,
  id: number,
  key: string,
): Promise<boolean | undefined> {
  if (!isKnown(key)) return false;
  const row = await rowById(client, id, " FOR SHARE");
  if (!row?.is_active || !isRole(row.role)) return false;
  const policy = policyOf(row.staff_access);
  if (!policy) return false;
  return (await resolvedFreshOverrides(client, row, policy, true, row))[key];
}

interface Editor {
  row: StaffRow;
  ownerId: number;
  isOwner: boolean;
  verified: boolean;
  binding: Awaited<ReturnType<typeof readStaffOwnerScope>>;
  bounds: string[];
  held: Set<string>;
}
async function editor(reader: Reader, session: SessionPayload, lock: boolean, actor?: StaffRow): Promise<Editor> {
  const row = actor ?? (await rowById(reader, session.userId, lock ? " FOR SHARE" : ""));
  if (!validSession(session, row)) refuseStaffAccess("session-expired");
  const { binding, verified } = await verifiedBinding(reader, lock, row);
  const isOwner = verified && row.id === binding.id;
  const policy = policyOf(row.staff_access);
  const defaults = defaultsOf(row);
  const overrides = policy && effectiveOverrides(row, policy, verified);
  const bounds =
    verified && overrides && policy
      ? policy.delegable.filter((key) => portable(key) && eligibleFor(row, key) && (overrides[key] ?? defaults[key]))
      : [];
  if (!validSession(session, row)) refuseStaffAccess("session-expired");
  const held = new Set(keys().filter((key) => eligibleFor(row, key) && (overrides?.[key] ?? defaults[key])));
  return { row, ownerId: binding.id, binding, isOwner, verified, bounds, held };
}
function requireEditor(actor: Editor) {
  if (!actor.verified) refuseStaffAccess("owner-unverified");
  if (!actor.isOwner && !actor.bounds.length) refuseStaffAccess("forbidden");
}
export async function requireStaffAccessEditor(session: SessionPayload) {
  requireEditor(await editor(getPool(), session, false));
}
export async function staffAccessAvailability(session: SessionPayload) {
  const actor = await editor(getPool(), session, false);
  return { available: actor.isOwner || actor.bounds.length > 0, ownerVerified: actor.verified, isOwner: actor.isOwner };
}
function summary(
  row: Pick<StaffRow, "id" | "username" | "display_name" | "role" | "is_active">,
  actor: Editor,
): StaffAccessSummary {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    isOwner: actor.verified && row.id === actor.ownerId,
    isSelf: row.id === actor.row.id,
  };
}
export async function staffAccessDirectory(
  session: SessionPayload,
  query: string,
  offset: number,
): Promise<StaffAccessDirectory> {
  const reader = getPool();
  const actor = await editor(reader, session, false);
  if (!actor.verified && actor.row.role === "admin") return { ownerVerified: false, users: [], total: 0 };
  requireEditor(actor);
  const where = `WHERE strpos(lower(username), lower($1)) > 0 OR strpos(lower(display_name), lower($1)) > 0`;
  const {
    rows: [{ total }],
  } = await reader.query<{ total: number }>(`SELECT count(*)::int AS total FROM users ${where}`, [query]);
  const { rows } = await reader.query<StaffRow>(
    `SELECT id, username, display_name, role, is_active FROM users ${where}
    ORDER BY is_active DESC, lower(display_name), id LIMIT 50 OFFSET $2`,
    [query, offset],
  );
  return { ownerVerified: true, total, users: rows.map((row) => summary(row, actor)) };
}
function revisionOf(row: StaffRow, actor: Editor) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        row.id,
        row.username,
        row.created_us,
        row.role,
        row.is_active,
        row.party_id,
        row.permissions,
        row.staff_access,
        actor.ownerId, actor.binding.generation, actor.binding.config?.clinic, actor.binding.config?.environment,
      ]),
    )
    .digest("hex");
}
function targetView(actor: Editor, target: StaffRow): StaffAccessTarget {
  const policy = policyOf(target.staff_access);
  if (!policy || classifyStaffPermissionEnvelope(target.permissions).kind !== "legacy") refuseStaffAccess("invalid-profile");
  const base = summary(target, actor);
  const eligible = keys().filter((key) => eligibleFor(target, key));
  const defaults = defaultsOf(target);
  const grants = { ...defaults, ...effectiveOverrides(target, policy, actor.verified) };
  if (base.isOwner) grants[CANCEL] = true;
  // A narrower editor cannot manage a peer, a legacy unrestricted admin, or a subject with individually elevated rights beyond the mandate.
  const outsideBounds =
    !actor.isOwner &&
    (target.role === "admin" ||
      policy.delegable.length > 0 ||
      eligible.some((key) => grants[key] && !actor.held.has(key)) ||
      Object.entries(policy.overrides).some(([key, value]) => value && !actor.bounds.includes(key)));
  const dedicatedConnection = process.env.USE_LOCAL_DB !== "true" && !usesSharedLocalDatabaseConnection();
  const editable = dedicatedConnection && target.is_active && isRole(target.role) && !base.isOwner && !base.isSelf && !outsideBounds;
  const delegable = editable ? eligible.filter((key) => actor.isOwner || actor.bounds.includes(key)) : [];
  const cancel = canonicalCancellationOverride(target);
  const visibleOverrides = Object.fromEntries(Object.entries(policy.overrides).filter(([key]) => available(key)));
  delete visibleOverrides[CANCEL];
  if (eligible.includes(CANCEL) && cancel !== null) visibleOverrides[CANCEL] = cancel;
  const actions = STAFF_ACCESS_ACTIONS.filter(action => available(action.key)).map(({ key, module, label, scope, page, dependencies }) => ({
    key,
    module,
    label,
    scope,
    page,
    dependencies,
  }));
  return {
    ...base,
    revision: revisionOf(target, actor),
    editable: editable && (actor.isOwner || delegable.length > 0),
    canManageDelegation: editable && actor.isOwner,
    actions,
    eligible,
    delegable,
    delegated: policy.delegable.filter(available),
    delegationOptions: actor.isOwner && editable ? eligible.filter(portable) : [],
    overrides: visibleOverrides,
    defaults: Object.fromEntries(actions.map(({ key }) => [key, key === CANCEL ? false : defaults[key]])),
    grants: Object.fromEntries(actions.map(({ key }) => [key, grants[key]])),
  };
}
export async function staffAccessTarget(session: SessionPayload, targetId: number): Promise<StaffAccessTarget> {
  const reader = getPool();
  const actor = await editor(reader, session, false);
  requireEditor(actor);
  const target = await rowById(reader, targetId);
  if (!target) refuseStaffAccess("missing-target");
  return targetView(actor, target);
}
export function staffReceptionAccessHistory(session: SessionPayload, targetId: number) {
  return withTransaction(getPool(), async client => {
    const actor = await editor(client, session, true);
    if (!actor.isOwner || actor.row.id === targetId) refuseStaffAccess("forbidden");
    const target = await rowById(client, targetId, " FOR SHARE");
    if (!target) refuseStaffAccess("missing-target");
    if (target.role !== "reception" || !target.is_active || !policyOf(target.staff_access)
      || classifyStaffPermissionEnvelope(target.permissions).kind !== "legacy") refuseStaffAccess("invalid-profile");
    const { rows } = await client.query<{ id: string; actor: string; created_at: Date; changes: unknown }>(
      `SELECT id::text, actor, created_at, details->'changes' AS changes
         FROM audit_log WHERE entity='user' AND entity_id=$1 AND (
            (action='user.finance-permissions.update' AND jsonb_typeof(details->'changes')='object'
             AND (details->'changes') ?| ARRAY['canCollectPayments','canPrintOwnReceipts'])
            OR (action='staff.access.update' AND jsonb_typeof(details->'changes')='array'
             AND ((details->'changes') @> '[{"key":"finance.payments.collect"}]'
                  OR (details->'changes') @> '[{"key":"finance.receipts.print-own"}]')))
         ORDER BY audit_log.id DESC LIMIT 20`, [String(targetId)]);
    if (!validSession(session, actor.row)) refuseStaffAccess("session-expired");
    return { staffId: targetId, timeZone: CLINIC_TIME_ZONE, audit: rows.flatMap(row => {
      const changes = receptionHistoryChanges(row.changes);
      return Object.keys(changes).length
        ? [{ id: row.id, actor: row.actor, createdAt: row.created_at.toISOString(), changes }]
        : [];
    }) };
  });
}
export function parseStaffAccessEdit(raw: unknown): StaffAccessEdit {
  if (
    !isPlainCapabilityRecord(raw) ||
    !strictKeys(raw, ["expectedRevision", "grants", "delegable", "reason"]) ||
    typeof raw.reason !== "string" || !raw.reason.trim() || raw.reason.trim().length > 240 ||
    typeof raw.expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/.test(raw.expectedRevision) ||
    !isPlainCapabilityRecord(raw.grants) ||
    !Object.entries(raw.grants).every(([key, v]) => isKnown(key) && (typeof v === "boolean" || v === null)) ||
    (Object.hasOwn(raw, "delegable") && !actionList(raw.delegable))
  )
    refuseStaffAccess("invalid-edit");
  return raw as unknown as StaffAccessEdit;
}
export async function updateStaffAccess(
  session: SessionPayload,
  targetId: number,
  raw: unknown,
): Promise<StaffAccessTarget> {
  const change = parseStaffAccessEdit(raw);
  if (process.env.USE_LOCAL_DB === "true" || usesSharedLocalDatabaseConnection())
    refuseStaffAccess("separate-connection-required");
  const preflight = await readStaffOwnerScope();
  return withTransaction(getPool(), async (client) => {
    // Every policy editor locks subjects in the same order. The owner can never be a policy target.
    const ownerId = preflight.id;
    const ids = [session.userId, targetId].filter((id) => id !== ownerId);
    const { rows } = await client.query<StaffRow>(
      `SELECT ${columns} FROM users WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`,
      [ids],
    );
    const actor = await editor(
      client,
      session,
      true,
      rows.find((row) => row.id === session.userId),
    );
    requireEditor(actor);
    if (actor.ownerId !== preflight.id || actor.binding.generation !== preflight.generation) refuseStaffAccess("stale-revision");
    if (targetId === actor.ownerId) refuseStaffAccess("protected-owner");
    if (targetId === session.userId) refuseStaffAccess("self-edit");
    const target = rows.find((row) => row.id === targetId);
    if (!target) refuseStaffAccess("missing-target");
    if (!target.is_active) refuseStaffAccess("inactive");
    const view = targetView(actor, target);
    if (!view.editable) refuseStaffAccess("delegation-bound");
    if (view.revision !== change.expectedRevision) refuseStaffAccess("stale-revision");
    if (change.delegable && !actor.isOwner) refuseStaffAccess("delegation-bound");
    const policy = policyOf(target.staff_access)!;
    const overrides = { ...policy.overrides };
    for (const [key, value] of Object.entries(change.grants)) {
      if (!view.delegable.includes(key)) refuseStaffAccess("delegation-bound");
      if (value === null) delete overrides[key];
      else overrides[key] = value;
    }
    if (change.delegable?.some(key => !available(key))) refuseStaffAccess("delegation-bound");
    const delegable = change.delegable
      ? [...policy.delegable.filter(key => !available(key)), ...change.delegable].sort()
      : [...policy.delegable].sort();
    const cancelBefore = canonicalCancellationOverride(target);
    const cancelAfter = Object.hasOwn(change.grants, CANCEL) ? change.grants[CANCEL] : cancelBefore;
    delete overrides[CANCEL];
    let nextPermissions = target.permissions;
    if (cancelBefore !== cancelAfter) {
      const envelope = classifyStaffPermissionEnvelope(target.permissions);
      if (envelope.kind !== "legacy") refuseStaffAccess("invalid-profile");
      const saved = { ...envelope.value };
      if (cancelAfter === null) delete saved.canCancelMistakenInvoices;
      else saved.canCancelMistakenInvoices = cancelAfter;
      nextPermissions = JSON.stringify(saved);
    }
    const next = { revision: policy.revision + 1, overrides, delegable };
    const projected = { ...view.defaults, ...overrides };
    for (const action of STAFF_ACCESS_ACTIONS) {
      if (
        available(action.key) && projected[action.key] &&
        action.dependencies?.some(
          (key) => !projected[key] && (overrides[action.key] === true || Object.hasOwn(change.grants, key)),
        )
      )
        refuseStaffAccess("missing-prerequisite");
    }
    if (delegable.some((key) => available(key) && (!portable(key) || !view.eligible.includes(key) || !projected[key])))
      refuseStaffAccess("delegation-bound");
    const after = { ...view.defaults, ...effectiveOverrides({ ...target, permissions: nextPermissions }, next, true) };
    // Re-enabling a prerequisite can revive a previously suppressed inherited action. Every affected action must be reviewed.
    if (keys().some((key) => available(key) && after[key] !== view.grants[key] && !Object.hasOwn(change.grants, key))) {
      refuseStaffAccess("missing-prerequisite");
    }
    const changed = keys().filter((key) => key === CANCEL ? cancelBefore !== cancelAfter : overrides[key] !== policy.overrides[key]);
    if (!changed.length && JSON.stringify(delegable) === JSON.stringify([...policy.delegable].sort()))
      refuseStaffAccess("no-changes");
    // The lock and expected token cover legacy permissions, role, clinician link and existing overrides in a single CAS.
    await client.query(`UPDATE users SET staff_access=$2::jsonb, permissions=$3 WHERE id=$1`, [targetId, JSON.stringify(next), nextPermissions]);
    await insertAuditRow(client, {
      action: "staff.access.update",
      entity: "user",
      entityId: targetId,
      entityLabel: target.username,
      actor: actor.row.username,
      actorRole: actor.row.role,
      details: {
        actorUserId: actor.row.id,
        previousRevision: policy.revision,
        revision: next.revision,
        reason: change.reason.trim(),
        changes: changed.map((key) => ({ key, before: key === CANCEL ? cancelBefore : policy.overrides[key] ?? null, after: key === CANCEL ? cancelAfter : overrides[key] ?? null })),
        delegatedBefore: policy.delegable,
        delegatedAfter: delegable,
      },
    });
    // JSONB's canonical key order forms the next token. Re-prove the independent
    // authority after every potentially blocking application write, including audit.
    const saved = await rowById(client, targetId);
    const final = await verifiedBinding(client, true, actor.row);
    if (!final.verified) refuseStaffAccess("owner-unverified");
    if (final.binding.id !== actor.ownerId || final.binding.generation !== actor.binding.generation ||
        final.binding.config?.clinic !== actor.binding.config?.clinic ||
        final.binding.config?.environment !== actor.binding.config?.environment) refuseStaffAccess("stale-revision");
    if (!validSession(session, actor.row)) refuseStaffAccess("session-expired");
    return targetView(actor, saved);
  });
}

/** Trusted account contract for the session reader, immediately after it validates the current row. */
export async function staffOverridesForFreshAccount(
  row: { id: number; role: string; permissions: unknown; staff_access: unknown },
  reader?: Reader,
  lock = !!reader,
): Promise<Record<string, boolean> | null> {
  const policy = policyOf(row.staff_access);
  if (!policy || !isRole(row.role)) return null;
  return resolvedFreshOverrides(reader, row, policy, lock);
}

type LegacyPatch = { displayName?: string; role?: string; isActive?: boolean; permissions?: unknown; passwordHash?: string };
/** Runs inside the existing account command's own transaction, prior to any domain write. */
export async function guardLegacyAccountWrite(
  client: DbClient,
  session: SessionPayload,
  targetId: number | null,
  operation: "create" | "link" | "update",
  patch?: LegacyPatch,
  expectedRevision?: unknown,
) {
  // Serialize legacy last-admin checks. Acquire all editable account locks in the same order as the editor.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('staff-account-maintenance'))`);
  const binding = await readStaffOwnerScope();
  const ids = [session.userId, targetId].filter((id) => id && id !== binding.id);
  const { rows } = await client.query<StaffRow>(
    `SELECT ${columns} FROM users WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  const actor = await editor(
    client,
    session,
    true,
    rows.find((row) => row.id === session.userId),
  );
  if (actor.ownerId !== binding.id || actor.binding.generation !== binding.generation) refuseStaffAccess("stale-revision");
  if (session.role !== "admin" && !actor.isOwner) refuseStaffAccess("forbidden");
  if (targetId !== null && targetId === actor.ownerId &&
      (!actor.isOwner || patch?.isActive === false || (patch?.role && patch.role !== actor.row.role) || patch?.permissions))
    refuseStaffAccess("protected-owner");
  const target = targetId === session.userId ? actor.row : rows.find((row) => row.id === targetId);
  if (targetId !== null && !target) refuseStaffAccess("missing-target");
  // Legacy forms submit the current role and all checkboxes on a simple display-name edit.
  // Drop unchanged values before SQL so a concurrent grant or unrelated legacy field survives.
  if (target?.id === session.userId && patch?.isActive === false) refuseStaffAccess("self-edit");
  if (target && patch) {
    if (patch.role === target.role) delete patch.role;
    if (patch.isActive === target.is_active) delete patch.isActive;
    if (patch.permissions !== undefined) {
      if (!actor.isOwner && actor.binding.configured) refuseStaffAccess("forbidden");
      if (expectedRevision !== legacyPermissionRevision(target)) refuseStaffAccess("stale-revision");
      const envelope = classifyStaffPermissionEnvelope(target.permissions);
      if (envelope.kind !== "legacy" || !isPlainCapabilityRecord(patch.permissions)) refuseStaffAccess("invalid-profile");
      const previous = envelope.value ?? {};
      const nestedFinance = patch.permissions.financeAccess;
      const role = patch.role ?? target.role;
      const allowed = role === "doctor"
        ? ["canViewAllPatients", "canViewPlans", "canEditPlans", "canViewAllAppointments", "canViewExpenses",
           "canViewClinicProfits", "canViewOtherDoctorsAccounts", "canViewOwnCommissions", "canViewServicePrices",
           "canViewCashDrawer", "canUseAiChat"]
        : role === "reception" ? ["canUseAiChat"] : [];
      const financeKeys = role === "cashier" ? ["operateShift", "createExpenses"] : role === "accountant"
        ? ["viewSuppliers", "viewCommissions", "viewReconciliation"] : [];
      const current = parseDoctorPermissions(target.permissions, role);
      const updates: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(patch.permissions)) {
        if (key === "financeAccess") continue;
        if (value === current[key as keyof typeof current]) continue;
        if (!allowed.includes(key) || typeof value !== "boolean") refuseStaffAccess("managed-target");
        updates[key] = value;
      }
      if (nestedFinance !== undefined) {
        if (!isPlainCapabilityRecord(nestedFinance)) refuseStaffAccess("invalid-edit");
        const finance: Record<string, unknown> = isPlainCapabilityRecord(previous.financeAccess) ? { ...previous.financeAccess } : {};
        for (const [key, value] of Object.entries(nestedFinance)) {
          if (value === current.financeAccess?.[key as keyof typeof current.financeAccess]) continue;
          if (!financeKeys.includes(key) || typeof value !== "boolean") refuseStaffAccess("managed-target");
          finance[key] = value;
          updates.financeAccess = finance;
        }
      }
      if (Object.keys(updates).length) patch.permissions = { ...previous, ...updates };
      else delete patch.permissions;
    }
    if (target.staff_access !== null && patch.role) {
      const policy = policyOf(target.staff_access);
      if (!policy || Object.keys(policy.overrides).length || policy.delegable.length)
        refuseStaffAccess("role-policy-review");
    }
    if (target.role === "admin" && target.is_active && (patch.role || patch.isActive === false)) {
      const {
        rows: [row],
      } = await client.query<{ total: number }>("SELECT count(*)::int AS total FROM users WHERE role='admin' AND is_active");
      if (row.total <= 1) throw new StaffAccessError(409, "last-admin", "لا يمكن إيقاف آخر مدير أو تغيير دوره.");
    }
  }
  const renamesUnlinkedDoctor =
    target?.role === "doctor" &&
    target.party_id === null &&
    patch?.displayName !== undefined &&
    patch.displayName !== target.display_name;
  const sensitive =
    renamesUnlinkedDoctor ||
    operation !== "update" ||
    !!(patch?.passwordHash || patch?.permissions || patch?.role || patch?.isActive !== undefined);
  // Removing or mistyping server configuration can never reopen authority through the old editor on a managed installation.
  const protectedInstallation =
    binding.configured ||
    (
      await client.query<{ managed: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM users WHERE staff_access IS NOT NULL) AS managed",
      )
    ).rows[0].managed;
  if (protectedInstallation && !actor.verified) refuseStaffAccess("owner-unverified");
  if (sensitive && protectedInstallation && !actor.isOwner) refuseStaffAccess("forbidden");
  if (!actor.isOwner && (operation === "link" || patch?.passwordHash || (target && patch?.role) ||
      (!target && (patch?.role === "admin" || (isPlainCapabilityRecord(patch?.permissions) && patch.permissions.canCancelMistakenInvoices === true))) ||
      (target?.role === "admin" && target.id !== session.userId))) refuseStaffAccess("forbidden");
}

/** Self-service password rotation already verified the old password outside the transaction. Pin the exact credential and role at the write. */
export async function guardOwnPasswordChange(client: DbClient, session: SessionPayload, checkedPasswordHash: string) {
  const row = await rowById(client, session.userId, " FOR UPDATE");
  if (!validSession(session, row) || row.password_hash !== checkedPasswordHash) refuseStaffAccess("session-expired");
}
