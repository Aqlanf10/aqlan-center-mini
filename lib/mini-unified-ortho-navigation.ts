import { ORTHO_WORKSPACE_TABS, type OrthoWorkspaceTabId } from "./ortho-workspace-types";
import type { ClinicalNavigationContext } from "./patient-navigation";

export const MINI_ORTHO_TABS = [
  ...ORTHO_WORKSPACE_TABS.filter(tab => tab.id === "sessions"),
  ...ORTHO_WORKSPACE_TABS.filter(tab => tab.id !== "sessions"),
];

/** Keep tightening first; explicit ceph navigation enters unified analysis. */
export function initialMiniOrthoWorkspaceTab(search: string, context?: ClinicalNavigationContext): OrthoWorkspaceTabId {
  const query = new URLSearchParams(search);
  if (query.get("tab") === "ceph" || query.get("sub") === "ceph" || context?.pillar === "diagnostics") {
    return "analysis";
  }
  if (context?.pillar === "prescription") return "plan";
  if (context?.pillar === "retention") return "retention";
  if (context?.pillar === "wires") return "sessions";
  const hint = query.getAll("orthoTab");
  return hint.length === 1 ? MINI_ORTHO_TABS.find(tab => tab.id === hint[0])?.id ?? "sessions" : "sessions";
}

export function canLeaveMiniOrthoPane(guard: (() => boolean) | null,
  savePending: boolean, saveInFlight: boolean, saveError: boolean): boolean {
  if (savePending || saveInFlight || saveError) return false;
  return guard?.() ?? true;
}
