import { expect, it, vi } from "vitest";
import { canLeaveMiniOrthoPane, initialMiniOrthoWorkspaceTab, MINI_ORTHO_TABS } from "../lib/mini-unified-ortho-navigation";

it("keeps the native tightenings as the first section and routes diagnostics to unified analysis", () => {
  expect(MINI_ORTHO_TABS[0].id).toBe("sessions");
  expect(MINI_ORTHO_TABS.some(item => item.id === "analysis")).toBe(true);
  expect(initialMiniOrthoWorkspaceTab("?tab=ortho&orthoTab=analysis")).toBe("analysis");
  expect(initialMiniOrthoWorkspaceTab("?tab=ortho&orthoTab=overview&orthoTab=plan")).toBe("sessions");
  expect(initialMiniOrthoWorkspaceTab("?tab=ortho", { pillar: "prescription" })).toBe("plan");
  expect(initialMiniOrthoWorkspaceTab("?tab=ortho", { pillar: "retention" })).toBe("retention");
  expect(initialMiniOrthoWorkspaceTab("?tab=ortho", { pillar: "diagnostics" })).toBe("analysis");
});

it("never silently leaves dirty native sessions or queued, in-flight and failed workspace writes", () => {
  const native = vi.fn(() => false);
  expect(canLeaveMiniOrthoPane(native, false, false, false)).toBe(false);
  expect(native).toHaveBeenCalledOnce();
  expect(canLeaveMiniOrthoPane(native, true, false, false)).toBe(false);
  expect(canLeaveMiniOrthoPane(native, false, true, false)).toBe(false);
  expect(canLeaveMiniOrthoPane(native, false, false, true)).toBe(false);
  expect(native).toHaveBeenCalledOnce();
  expect(canLeaveMiniOrthoPane(() => true, false, false, false)).toBe(true);
});
