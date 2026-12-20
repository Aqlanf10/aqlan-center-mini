import { createHash } from "node:crypto";
import { financeAccessFor, type FinanceAccess } from "./finance-permissions";
import { storedPermissionOrigins } from "./permission-origin-state";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "./staff-permission-envelope";

const editorKeys = {
  cashier: ["operateShift", "collectPayments", "createExpenses", "viewPatientLedger"],
  accountant: ["viewPatientLedger", "viewReports", "viewSuppliers", "viewCommissions", "viewReconciliation"],
} as const satisfies Record<string, readonly (keyof FinanceAccess)[]>;

type Role = keyof typeof editorKeys;

export interface FinanceEditorRow {
  id: number;
  role: string;
  is_active: boolean;
  permissions: string | null;
}

function editableRole(role: string): role is Role {
  return role === "cashier" || role === "accountant";
}

function editorState(row: FinanceEditorRow) {
  if (!editableRole(row.role) || row.is_active !== true ||
    !Number.isSafeInteger(row.id) || row.id < 1) return null;
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  if (envelope.kind !== "legacy") return null;
  const record = envelope.value ?? {};
  const rawFinance = Object.hasOwn(record, "financeAccess") ? record.financeAccess : {};
  if (!isPlainCapabilityRecord(rawFinance)) return null;
  const effective = financeAccessFor(row.role, rawFinance);
  // Defaults only describe absent controls. Do not present malformed stored
  // controls as valid booleans in an editor, nor rewrite them on an unrelated save.
  if (Object.keys(effective).some(key => Object.hasOwn(rawFinance, key) && typeof rawFinance[key] !== "boolean")) return null;
  const keys: readonly (keyof FinanceAccess)[] = editorKeys[row.role];
  const grants = Object.fromEntries(keys.map((key) => [key, effective[key]]));
  const revision = createHash("sha256")
    .update(JSON.stringify(["finance-editor-v1", row.id, row.role, row.is_active, row.permissions]))
    .digest("hex");
  return { record, rawFinance, keys, effective, view: {
    role: row.role, revision, grants, origins: storedPermissionOrigins(keys, rawFinance),
  } };
}

export function financeEditorView(row: FinanceEditorRow) {
  return editorState(row)?.view ?? null;
}

/** Pure patch for an already authorized transaction; use a lock and revision at the write boundary. */
export function applyFinanceEditorPatch(row: FinanceEditorRow, expectedRevision: string, raw: unknown) {
  const state = editorState(row);
  if (!state) return { kind: "unsupported" } as const;
  if (state.view.revision !== expectedRevision) return { kind: "conflict" } as const;
  if (!isPlainCapabilityRecord(raw)) return { kind: "invalid" } as const;
  const submitted = Object.keys(raw);
  if (!submitted.length || submitted.some((key) => !state.keys.some((allowed) => allowed === key) ||
      typeof raw[key] !== "boolean")) return { kind: "invalid" } as const;
  const changed = state.keys.filter((key) => Object.hasOwn(raw, key) && raw[key] !== state.effective[key]);
  if (!changed.length) return { kind: "unchanged", view: state.view } as const;
  const financeAccess = { ...state.rawFinance };
  for (const key of changed) financeAccess[key] = raw[key] === true;
  const saved = JSON.stringify({ ...state.record, financeAccess });
  const view = financeEditorView({ ...row, permissions: saved });
  if (!view) return { kind: "invalid" } as const;
  return { kind: "changed", view, saved, changes: Object.fromEntries(changed.map((key) => [key, financeAccess[key]])) } as const;
}
