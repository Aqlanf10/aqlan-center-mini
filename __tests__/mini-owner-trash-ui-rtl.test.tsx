import { type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  changed: false,
  effects: new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>(),
  pending: [] as Array<() => void>,
  session: { username: "syn-owner", role: "admin", isOwner: true } as { username: string; role: string; isOwner?: boolean } | null,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const i = hooks.cursor++;
      if (!(i in hooks.values)) hooks.values[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [
        hooks.values[i],
        (v: unknown) => {
          const next = typeof v === "function" ? (v as (prev: unknown) => unknown)(hooks.values[i]) : v;
          if (!Object.is(next, hooks.values[i])) hooks.changed = true;
          hooks.values[i] = next;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const i = hooks.cursor++;
      if (!(i in hooks.values)) hooks.values[i] = { current: initial };
      return hooks.values[i];
    },
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: () => true,
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const i = hooks.cursor++;
      const old = hooks.effects.get(i);
      if (old?.deps && deps && old.deps.length === deps.length && old.deps.every((d, j) => Object.is(d, deps[j]))) return;
      hooks.pending.push(() => {
        old?.cleanup?.();
        const cleanup = effect();
        hooks.effects.set(i, { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
      });
    },
  };
});

vi.mock("../components/SessionProvider", () => ({
  useSession: () => hooks.session,
}));

import { OwnerTrashModal } from "../components/hr/OwnerTrashModal";
import { OwnerRecordActionMenu } from "../components/owner/OwnerRecordActionMenu";
import { OWNER_RECORD_POLICY_CATALOG, OWNER_TRASH_MODULES } from "../lib/owner-trash-policy";

type Elem = ReactElement<Record<string, unknown>>;

function collectNodes(node: ReactNode): Elem[] {
  if (Array.isArray(node)) return node.flatMap(collectNodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as Elem;
  return [el, ...collectNodes(el.props.children as ReactNode)];
}

function renderModal() {
  let tree: ReactElement | null = null;
  for (let i = 0; i < 15; i++) {
    hooks.changed = false;
    hooks.cursor = 0;
    tree = OwnerTrashModal({ open: true, onClose: () => {} });
    const pending = hooks.pending.splice(0);
    pending.forEach((fn) => fn());
    if (!hooks.changed) break;
  }
  return { nodes: collectNodes(tree), html: renderToStaticMarkup(tree) };
}

function renderMenu(props: { isOwner?: boolean }) {
  hooks.cursor = 0;
  const tree = OwnerRecordActionMenu({
    entityKind: "hr_contract",
    entityId: 42,
    entityLabel: "SYN عقد طويل جدًا باللغة العربية",
    ...props,
  });
  return { tree, html: tree ? renderToStaticMarkup(tree) : "" };
}

const fetcher = vi.fn();

beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
  hooks.changed = false;
  hooks.effects.clear();
  hooks.pending = [];
  hooks.session = { username: "syn-owner", role: "admin", isOwner: true };
  fetcher.mockReset().mockResolvedValue({
    ok: true,
    json: async () => ({
      retentionDays: 30,
      autoPurge: false,
      liveMutationKinds: ["hr_contract"],
      modules: OWNER_TRASH_MODULES,
      policyCatalog: OWNER_RECORD_POLICY_CATALOG,
      activeItems: [
        {
          trashId: "11111111-1111-4111-8111-111111111111",
          moduleKey: "hr",
          moduleLabelAr: "الموارد البشرية والطاقم",
          entityKind: "hr_contract",
          entityLabelAr: "عقد أو ملحق عقد",
          entityId: 42,
          entityLabel: "SYN-CON-RTL-OVERFLOW-2026 — عقد طويل جدًا للتحقق من عدم الخروج في الجوال 360px/390px",
          trashedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 29 * 86_400_000).toISOString(),
          restoredAt: null,
          reason: "SYN سبب طويل للاختبار",
          windowStatus: "active",
          daysRemaining: 29,
        },
      ],
      restoredHistory: [],
      draftContracts: [],
    }),
  });
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  hooks.effects.forEach((e) => e.cleanup?.());
  vi.unstubAllGlobals();
});

describe("OwnerTrashModal & OwnerRecordActionMenu RTL containment (synthetic)", () => {
  it("renders Arabic RTL layout with guaranteed 360px/390px wrap & containment classes on ID input and preview button", async () => {
    renderModal();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const rendered = renderModal();

    expect(rendered.html).toContain('dir="rtl"');
    expect(rendered.html).toContain('data-testid="owner-trash-modal"');
    expect(rendered.html).toContain("overflow-x-hidden");
    expect(rendered.html).toContain("flex-col flex-wrap gap-2 sm:flex-row");

    const idInput = rendered.nodes.find((n) => n.type === "input" && n.props.id === "owner-trash-entity-id-input");
    expect(idInput).toBeTruthy();
    expect(String(idInput?.props.className)).toContain("min-w-0");
    expect(String(idInput?.props.className)).toContain("w-full");
    expect(String(idInput?.props.className)).toContain("max-w-full");

    const previewBtn = rendered.nodes.find(
      (n) => n.type === "button" && n.props["data-testid"] === "owner-trash-preview-button",
    );
    expect(previewBtn).toBeTruthy();
    expect(String(previewBtn?.props.className)).toContain("w-full");
    expect(String(previewBtn?.props.className)).toContain("max-w-full");
    expect(String(previewBtn?.props.className)).toContain("sm:w-auto");

    expect(rendered.html).toContain("overflow-wrap:anywhere");
    expect(rendered.html).not.toContain("w-52 rounded-lg");
    expect(rendered.html).toContain("sm:w-52");
    expect(rendered.html).toContain("SYN-CON-RTL-OVERFLOW-2026");
  });

  it("submits preview request when ID is entered and shows impact card with RTL wrapping", async () => {
    renderModal();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    let rendered = renderModal();

    const idInput = rendered.nodes.find((n) => n.type === "input" && n.props.id === "owner-trash-entity-id-input");
    (idInput?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "42" } });
    rendered = renderModal();

    fetcher.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        moduleKey: "hr",
        moduleLabelAr: "الموارد البشرية والطاقم",
        entityKind: "hr_contract",
        entityLabelAr: "عقد أو ملحق عقد",
        entityId: 42,
        entityLabel: "SYN مسودة",
        eligible: true,
        liveMutationEnabled: true,
        readOnly: false,
        retentionDays: 30,
        autoPurge: false,
        version: "rev-1",
        recommendedAlternative: "trash",
        actionLabelAr: "نقل مسودة العقد إلى السلة (30 يومًا)",
        willDisappearSummaryAr: "ستختفي المسودة مؤقتًا.",
        willRemainSummaryAr: "يبقى الموظف وسجل التدقيق محفوظين.",
        previewDigest: "a".repeat(64),
        status: "draft_eligible",
        blockers: [],
      }),
    });

    const previewBtn = rendered.nodes.find(
      (n) => n.type === "button" && n.props["data-testid"] === "owner-trash-preview-button",
    );
    (previewBtn?.props.onClick as () => void)();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    rendered = renderModal();

    expect(fetcher).toHaveBeenCalledWith(
      "/api/owner/trash",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ operation: "preview", entityKind: "hr_contract", entityId: 42 }),
      }),
    );
    expect(rendered.html).toContain('data-testid="owner-trash-impact-preview"');
    expect(rendered.html).toContain('data-testid="owner-trash-confirm-move"');
  });

  it("hides OwnerRecordActionMenu completely for non-owner admin and renders trigger for verified owner", () => {
    hooks.session = { username: "syn-admin", role: "admin", isOwner: false };
    expect(renderMenu({}).tree).toBeNull();

    hooks.session = { username: "syn-owner", role: "admin", isOwner: true };
    const ownerMenu = renderMenu({});
    expect(ownerMenu.html).toContain('data-testid="owner-record-menu-hr_contract-42"');
    expect(ownerMenu.html).toContain("إجراءات المالك");
  });
});
