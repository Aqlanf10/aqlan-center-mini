import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdvancedOrthoWorkspace, type AdvancedOrthoWorkspaceProps } from "@/components/ortho/AdvancedOrthoWorkspace";
import { QuestionnaireTab } from "@/components/ortho/orthocore/components/tabs/QuestionnaireTab";
import { createDefaultOrthoWorkspace, type OrthoWorkspaceRecord } from "@/lib/ortho-workspace-types";
import type { PatientCase } from "@/components/ortho/orthocore/types/ortho";

// Deterministic component lifecycle/handler test. Does not replace the actual
// hosted Chromium + PostgreSQL scenarios in ortho-workspace-case-switch-ui.
const hooks = vi.hoisted(() => ({
  values: [] as unknown[], cursor: 0, changed: false,
  effects: new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>(),
  memos: new Map<number, { deps?: readonly unknown[]; value: unknown }>(),
  pending: [] as (() => void)[],
}));
vi.mock("react", async original => {
  const react = await original<typeof import("react")>();
  const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
    !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const memo = (factory: () => unknown, deps?: readonly unknown[]) => {
    const idx = hooks.cursor++, prior = hooks.memos.get(idx);
    if (prior && same(prior.deps, deps)) return prior.value;
    const value = factory(); hooks.memos.set(idx, { value, deps }); return value;
  };
  return { ...react,
    useState: (initial: unknown) => {
      const idx = hooks.cursor++;
      if (!(idx in hooks.values)) hooks.values[idx] = typeof initial === "function" ? initial() : initial;
      return [hooks.values[idx], (update: unknown) => {
        const next = typeof update === "function" ? update(hooks.values[idx]) : update;
        if (!Object.is(next, hooks.values[idx])) hooks.changed = true;
        hooks.values[idx] = next;
      }];
    },
    useRef: (initial: unknown) => {
      const idx = hooks.cursor++;
      if (!(idx in hooks.values)) hooks.values[idx] = { current: initial };
      return hooks.values[idx];
    },
    useMemo: memo,
    useCallback: (callback: unknown, deps?: readonly unknown[]) => memo(() => callback, deps),
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const idx = hooks.cursor++, prior = hooks.effects.get(idx);
      if (prior && same(prior.deps, deps)) return;
      hooks.pending.push(() => {
        prior?.cleanup?.();
        const cleanup = effect();
        hooks.effects.set(idx, { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
      });
    },
  };
});
vi.mock("@/components/SessionProvider", () => ({ useSession: () => ({ username: "synthetic", role: "doctor" }) }));
vi.mock("@/components/ortho/useOrthoPermissions", () => ({
  useOrthoPermissions: () => ({
    loading: false, moduleVisible: true, can: (name: string) => ["records.read", "records.edit"].includes(name),
    canSection: (name: string) => ["overview", "medical_history", "exam", "sessions"].includes(name), canField: () => true,
  }),
}));
vi.mock("@/components/PatientOrtho", () => ({ PatientOrtho: () => null }));
vi.mock("@/components/ortho/MiniCephAnalysis", () => ({ MiniCephAnalysis: () => null }));
vi.mock("@/components/ortho/MiniCephArchive", () => ({ MiniCephArchive: () => null }));
vi.mock("@/components/ortho/MiniCastAnalysis", () => ({ MiniCastAnalysis: () => null }));
vi.mock("@/components/ortho/MiniFrontalAnalysis", () => ({ MiniFrontalAnalysis: () => null }));
vi.mock("@/components/ortho/MiniFacialPhotoAnalysis", () => ({ MiniFacialPhotoAnalysis: () => null }));
vi.mock("@/components/ortho/MiniManualCephPanel", () => ({ MiniManualCephPanel: () => null }));
vi.mock("@/components/ortho/orthocore/components/Model3DViewer", () => ({ Model3DViewer: () => null }));
vi.mock("@/components/ortho/orthocore/components/CbctStudio", () => ({ CbctStudio: () => null }));

type Element = ReactElement<Record<string, unknown>>;
type Reply = { ok: boolean; status: number; json: () => Promise<unknown> };
type RequestBody = { expectedRevision: number; workspace: OrthoWorkspaceRecord };
type Pending = { body: RequestBody; resolve: (response: Reply) => void; reject: (error: Error) => void };
const reply = (body: unknown, status = 200): Reply => ({ ok: status >= 200 && status < 300, status, json: async () => body });
function nodes(node: ReactNode): Element[] {
  return Array.isArray(node) ? node.flatMap(nodes)
    : node && typeof node === "object" && "props" in node
      ? [node as Element, ...nodes((node as Element).props.children as ReactNode)] : [];
}
function words(node: ReactNode): string {
  return Array.isArray(node) ? node.map(words).join("")
    : node && typeof node === "object" && "props" in node ? words((node as Element).props.children as ReactNode)
      : typeof node === "string" ? node : "";
}
let requests: Pending[], navGuard: (() => boolean) | undefined;
const unload = new Map<string, (event: Event) => void>();
const props: AdvancedOrthoWorkspaceProps = {
  patientId: 11, patientName: "Synthetic", patientGender: "male", patientCode: "QA",
  hasActiveOrthoCase: true, initialTab: "questionnaire", context: { orthoCaseId: 22 },
  onNavigationGuardChange: guard => { navGuard = guard; return () => { navGuard = undefined; }; },
};
const fetchMock = vi.fn((url: string, init?: RequestInit): Promise<Reply> => {
  if (init?.method === "PUT") return new Promise((resolve, reject) => {
    expect(url).toBe("/api/ortho/workspace/11?orthoCaseId=22");
    requests.push({ body: JSON.parse(init.body as string), resolve, reject });
  });
  if (url === "/api/ortho?patientId=11") return Promise.resolve(reply({ cases: [{ id: 22, status: "active" }] }));
  if (url === "/api/ortho/workspace/11?orthoCaseId=22") return Promise.resolve(reply({ workspace: createDefaultOrthoWorkspace(11, 22) }));
  throw new Error("Unexpected network request: " + url);
});
function render() {
  const wrapper = AdvancedOrthoWorkspace(props);
  let tree: ReactNode = null;
  let rounds = 0;
  do {
    if (++rounds > 25) throw new Error("Workspace did not settle");
    hooks.changed = false; hooks.cursor = 0;
    tree = (wrapper.type as (props: AdvancedOrthoWorkspaceProps) => ReactNode)(props);
    hooks.pending.splice(0).forEach(effect => effect());
  } while (hooks.changed);
  return tree;
}
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function form(tree = render()) {
  const element = nodes(tree).find(node => node.type === QuestionnaireTab);
  expect(element).toBeDefined();
  return element!.props as { patient: PatientCase; onChange: (next: PatientCase) => void };
}
function edit(text: string) {
  const { patient, onChange } = form();
  onChange({ ...patient, chiefComplaintPatientWords: text });
  render();
}
function confirm(index: number) {
  const pending = requests[index];
  pending.resolve(reply({ workspace: { ...pending.body.workspace,
    revision: pending.body.expectedRevision + 1, updatedBy: "server",
    orthoCoreCase: { ...pending.body.workspace.orthoCoreCase, serverMarker: "authority" },
  } }));
}
function button(label: string, tree = render()) {
  return nodes(tree).find(node => node.type === "button" && words(node.props.children as ReactNode) === label)!;
}
function cleanup() {
  for (const effect of hooks.effects.values()) effect.cleanup?.();
  hooks.effects.clear(); hooks.memos.clear(); hooks.values = []; hooks.pending = [];
}

describe("orthodontics questionnaire pending writes", () => {
  beforeEach(async () => {
    vi.useFakeTimers(); requests = []; navGuard = undefined; unload.clear();
    vi.stubGlobal("fetch", fetchMock); fetchMock.mockClear();
    vi.stubGlobal("window", {
      addEventListener: (name: string, callback: (event: Event) => void) => unload.set(name, callback),
      removeEventListener: (name: string) => unload.delete(name),
    });
    render(); await settle(); render();
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("keeps input enabled, serializes Arabic edits and retains the authoritative response fields", async () => {
    edit("ملاحظة");
    expect(navGuard?.()).toBe(false);
    await vi.advanceTimersByTimeAsync(750);
    expect(requests.map(p => p.body.expectedRevision)).toEqual([0]);
    expect(nodes(render()).find(n => n.type === "fieldset")?.props.disabled).toBe(false);
    edit("ملاحظة جديدة");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toHaveLength(1);
    confirm(0); await settle(); render();
    expect(form().patient.chiefComplaintPatientWords).toBe("ملاحظة جديدة");
    expect(navGuard?.()).toBe(false);
    expect(words(render())).not.toContain("تم الحفظ");
    await vi.advanceTimersByTimeAsync(750);
    expect(requests.map(p => p.body.expectedRevision)).toEqual([0, 1]);
    expect(requests[1].body.workspace.orthoCoreCase).toMatchObject({ chiefComplaintPatientWords: "ملاحظة جديدة", serverMarker: "authority" });
    confirm(1); await settle(); render();
    expect(form().patient.chiefComplaintPatientWords).toBe("ملاحظة جديدة");
    expect(words(render())).toContain("تم الحفظ");
    expect(navGuard?.()).toBe(true);
  });

  it("retains the newest local text on network error and retries only explicitly", async () => {
    edit("ملاحظة");
    await vi.advanceTimersByTimeAsync(750);
    edit("ملاحظة بعد التأخير");
    requests[0].reject(new Error("Synthetic network failure"));
    await settle(); render();
    expect(form().patient.chiefComplaintPatientWords).toBe("ملاحظة بعد التأخير");
    expect(words(render())).toContain("تعديلاتك غير المحفوظة باقية");
    edit("ملاحظة بعد الخطأ");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toHaveLength(1);
    expect(navGuard?.()).toBe(false);
    const warning = new Event("beforeunload", { cancelable: true });
    unload.get("beforeunload")?.(warning);
    expect(warning.defaultPrevented).toBe(true);
    (button("حفظ الآن").props.onClick as () => void)();
    expect(requests.map(p => p.body.expectedRevision)).toEqual([0, 0]);
    expect(requests[1].body.workspace.questionnaire.chiefComplaint).toBe("ملاحظة بعد الخطأ");
    confirm(1); await settle(); render();
    expect(navGuard?.()).toBe(true);
  });

  it("does not advance the local revision or overwrite a concurrent edit after a 409", async () => {
    edit("تعديلي");
    await vi.advanceTimersByTimeAsync(750);
    edit("تعديلي الجديد");
    requests[0].resolve(reply({ message: "تغيّر إصدار السجل", currentRevision: 1 }, 409));
    await settle(); render();
    expect(form().patient.chiefComplaintPatientWords).toBe("تعديلي الجديد");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toHaveLength(1);
    (button("حفظ الآن").props.onClick as () => void)();
    expect(requests.map(p => p.body.expectedRevision)).toEqual([0, 0]);
    expect(navGuard?.()).toBe(false);
  });

  it("does not dispatch a queued follow-up after workspace unmount", async () => {
    edit("قبل الحفظ");
    await vi.advanceTimersByTimeAsync(750);
    edit("قبل الإغلاق");
    cleanup();
    confirm(0); await settle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toHaveLength(1);
  });
});
