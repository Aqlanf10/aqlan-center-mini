import { createHash } from "node:crypto";
import { isRole, type Role } from "./roles";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "./staff-permission-envelope";
import {
  DEFAULT_MODULE_VISIBILITY,
  MODULE_VISIBILITY_KEYS,
  isModuleVisibilityKey,
  normalizeModuleVisibility,
  type ModuleVisibilityKey,
  type ModuleVisibilityMap,
  type ModuleVisibilityPatch,
} from "./module-visibility";

export interface ModuleVisibilityAuthorityRow {
  id: number;
  role: string;
  is_active: boolean;
  permissions: string | null;
}

export function moduleVisibilityRevision(row: ModuleVisibilityAuthorityRow): string | null {
  if (!isRole(row.role) || !Number.isSafeInteger(row.id) || row.id <= 0) return null;
  if (classifyStaffPermissionEnvelope(row.permissions).kind !== "legacy") return null;
  return createHash("sha256")
    .update(JSON.stringify([3, row.id, row.role, row.is_active, row.permissions]))
    .digest("hex");
}

export function moduleVisibilityView(row: ModuleVisibilityAuthorityRow): {
  role: Role;
  revision: string;
  visibility: ModuleVisibilityMap;
  explicitKeys: ModuleVisibilityKey[];
} | null {
  const revision = moduleVisibilityRevision(row);
  if (!revision || row.is_active !== true || !isRole(row.role)) return null;
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  if (envelope.kind !== "legacy") return null;
  const rawRecord = envelope.value?.moduleVisibility;
  const visibility = normalizeModuleVisibility(rawRecord);
  const explicitKeys: ModuleVisibilityKey[] = [];
  if (rawRecord && typeof rawRecord === "object" && !Array.isArray(rawRecord)) {
    const rec = rawRecord as Record<string, unknown>;
    for (const key of MODULE_VISIBILITY_KEYS) {
      if (Object.hasOwn(rec, key) && typeof rec[key] === "boolean") {
        explicitKeys.push(key);
      }
    }
  }
  return {
    role: row.role,
    revision,
    visibility,
    explicitKeys,
  };
}

export function parseModuleVisibilityPatch(raw: unknown): ModuleVisibilityPatch | null {
  if (!isPlainCapabilityRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (!keys.length) return null;
  const out: ModuleVisibilityPatch = {};
  for (const key of keys) {
    if (!isModuleVisibilityKey(key) || typeof raw[key] !== "boolean") return null;
    out[key] = raw[key] as boolean;
  }
  return out;
}

export type ModuleVisibilityPatchResult =
  | { readonly kind: "unsupported" }
  | { readonly kind: "invalid" }
  | { readonly kind: "conflict"; readonly view: NonNullable<ReturnType<typeof moduleVisibilityView>> }
  | { readonly kind: "unchanged"; readonly view: NonNullable<ReturnType<typeof moduleVisibilityView>> }
  | {
      readonly kind: "changed";
      readonly role: Role;
      readonly saved: string;
      readonly view: NonNullable<ReturnType<typeof moduleVisibilityView>>;
      readonly modified: ModuleVisibilityKey[];
      readonly before: Partial<Record<ModuleVisibilityKey, boolean>>;
      readonly after: Partial<Record<ModuleVisibilityKey, boolean>>;
    };

/**
 * تعديل خيارات إظهار وإخفاء الوحدات داخل `users.permissions.moduleVisibility`
 * مع إبقاء كل صلاحيات العمليات الأخرى دون أي مساس (لا منح ولا سحب صامت).
 */
export function applyModuleVisibilityPatch(
  row: ModuleVisibilityAuthorityRow,
  expectedRevision: string,
  changes: unknown,
): ModuleVisibilityPatchResult {
  const view = moduleVisibilityView(row);
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  if (!view || envelope.kind !== "legacy" || !isRole(row.role)) {
    return { kind: "unsupported" };
  }
  if (view.revision !== expectedRevision) return { kind: "conflict", view };
  const validated = parseModuleVisibilityPatch(changes);
  if (!validated) return { kind: "invalid" };

  const modified = MODULE_VISIBILITY_KEYS.filter(
    (key) => typeof validated[key] === "boolean" && validated[key] !== view.visibility[key],
  );
  if (!modified.length) return { kind: "unchanged", view };

  const nextVisibility: ModuleVisibilityMap = { ...view.visibility };
  const before: Partial<Record<ModuleVisibilityKey, boolean>> = {};
  const after: Partial<Record<ModuleVisibilityKey, boolean>> = {};
  for (const key of modified) {
    before[key] = view.visibility[key];
    nextVisibility[key] = validated[key]!;
    after[key] = validated[key]!;
  }

  // نحتفظ بالمفاتيح الصريحة فقط أو بكل المفاتيح المحددة بحيث يظل حجم JSONB صغيرًا ونظيفًا.
  const storedVisibility: Partial<Record<ModuleVisibilityKey, boolean>> = {};
  for (const key of MODULE_VISIBILITY_KEYS) {
    if (nextVisibility[key] !== DEFAULT_MODULE_VISIBILITY[key]) {
      storedVisibility[key] = nextVisibility[key];
    }
  }

  const rest: Record<string, unknown> = { ...(envelope.value ?? {}) };
  if (Object.keys(storedVisibility).length > 0) {
    rest.moduleVisibility = storedVisibility;
  } else {
    delete rest.moduleVisibility;
  }

  const saved = JSON.stringify(rest);
  const afterView = moduleVisibilityView({ ...row, permissions: saved });
  if (!afterView) return { kind: "invalid" };

  return {
    kind: "changed",
    role: row.role,
    saved,
    view: afterView,
    modified,
    before,
    after,
  };
}
