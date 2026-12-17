import { createHash } from "node:crypto";
import { parseDoctorPermissions } from "./doctor-permissions";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "./staff-permission-envelope";

export const RECEPTION_EDITOR_KEYS = ["canEditPatientName", "canCollectPayments", "canPrintOwnReceipts", "canCancelMistakenInvoices"] as const;
export type ReceptionEditorKey = typeof RECEPTION_EDITOR_KEYS[number];
export type ReceptionGrantPatch = Partial<Record<ReceptionEditorKey, boolean>>;

export interface ReceptionAuthorityRow {
  id: number;
  role: string;
  is_active: boolean;
  permissions: string | null;
}

/** Both editors must compare the exact same raw document, role and active state. */
export function receptionPermissionRevision(row: ReceptionAuthorityRow): string | null {
  if (row.role !== "reception" || !Number.isSafeInteger(row.id) || row.id <= 0 ||
    classifyStaffPermissionEnvelope(row.permissions).kind !== "legacy") return null;
  return createHash("sha256").update(JSON.stringify([1, row.id, row.role, row.is_active, row.permissions])).digest("hex");
}

/** Legacy permissions are read from this same column on the employee's next normal request. */
export function receptionPermissionsView(row: ReceptionAuthorityRow) {
  const revision = receptionPermissionRevision(row);
  if (!revision || row.is_active !== true) return null;
  const parsed = parseDoctorPermissions(row.permissions, "reception");
  return {
    revision,
    grants: {
      canEditPatientName: parsed.canEditPatientName === true,
      canCollectPayments: parsed.canCollectPayments === true,
      canPrintOwnReceipts: parsed.canPrintOwnReceipts === true,
      canCancelMistakenInvoices: parsed.canCancelMistakenInvoices === true,
    },
  };
}

export function parseReceptionGrantPatch(raw: unknown): ReceptionGrantPatch | null {
  if (!isPlainCapabilityRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (!keys.length || keys.some((key) => !RECEPTION_EDITOR_KEYS.some((allowed) => allowed === key) ||
      typeof raw[key] !== "boolean")) return null;
  return Object.fromEntries(keys.map((key) => [key, raw[key]])) as ReceptionGrantPatch;
}

/** Leaves every other legacy permission untouched, including an explicit false. */
export function applyReceptionGrantPatch(row: ReceptionAuthorityRow, expectedRevision: string, changes: ReceptionGrantPatch) {
  const view = receptionPermissionsView(row);
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  if (!view || envelope.kind !== "legacy") return { kind: "unsupported" } as const;
  if (view.revision !== expectedRevision) return { kind: "conflict", view } as const;
  const validated = parseReceptionGrantPatch(changes);
  if (!validated) return { kind: "invalid" } as const;
  const modified = RECEPTION_EDITOR_KEYS.filter((key) => typeof validated[key] === "boolean" && validated[key] !== view.grants[key]);
  if (!modified.length) return { kind: "unchanged", view } as const;
  const rest = { ...(envelope.value ?? {}) };
  for (const key of modified) rest[key] = validated[key]!;
  const saved = JSON.stringify(rest);
  const after = receptionPermissionsView({ ...row, permissions: saved });
  if (!after) return { kind: "invalid" } as const;
  return { kind: "changed", saved, view: after, modified } as const;
}
