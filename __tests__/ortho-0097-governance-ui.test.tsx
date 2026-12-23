import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_AI_PRIVACY_NOTICE_AR,
  Ortho0097GovernanceBar,
  type Ortho0097GovernanceState,
} from "@/components/ortho/Ortho0097GovernanceBar";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  changed: false,
  effects: new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>(),
  memos: new Map<number, { deps?: readonly unknown[]; value: unknown }>(),
  pending: [] as Array<() => void>,
  enabled: false,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const slot = (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return index;
  };
  const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
    !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!hooks.enabled) return react.useState(initial);
      const index = slot(typeof initial === "function" ? (initial as () => unknown)() : initial);
      return [
        hooks.values[index],
        (value: unknown) => {
          const next = typeof value === "function" ? (value as (prev: unknown) => unknown)(hooks.values[index]) : value;
          if (!Object.is(next, hooks.values[index])) hooks.changed = true;
          hooks.values[index] = next;
        },
      ];
    },
    useRef: (initial: unknown) => {
      if (!hooks.enabled) return react.useRef(initial);
      return hooks.values[slot({ current: initial })];
    },
    useCallback: (callback: unknown, deps?: readonly unknown[]) => {
      if (!hooks.enabled) return react.useCallback(callback as never, deps as never);
      const index = slot(undefined);
      const previous = hooks.memos.get(index);
      if (previous && same(previous.deps, deps)) return previous.value;
      hooks.memos.set(index, { deps, value: callback });
      return callback;
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!hooks.enabled) return react.useEffect(effect, deps);
      const index = slot(undefined);
      const previous = hooks.effects.get(index);
      if (previous && same(previous.deps, deps)) return;
      hooks.pending.push(() => {
        previous?.cleanup?.();
        const cleanup = effect();
        hooks.effects.set(index, { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
      });
    },
  };
});

type Element = ReactElement<Record<string, unknown>>;

const collectNodes = (node: ReactNode): Element[] =>
  Array.isArray(node)
    ? node.flatMap(collectNodes)
    : node && typeof node === "object" && "props" in node
      ? [node as Element, ...collectNodes((node as Element).props.children as ReactNode)]
      : [];

const collectText = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(collectText).join("")
      : node && typeof node === "object" && "props" in node
        ? collectText((node as Element).props.children as ReactNode)
        : "";

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function sampleGovernance(overrides: Partial<Ortho0097GovernanceState> = {}): Ortho0097GovernanceState {
  return {
    educationalPhotoConsent: false,
    diagnosisApproved: false,
    diagnosisApprovedBy: null,
    diagnosisApprovedAt: null,
    planApproved: false,
    planApprovedBy: null,
    planApprovedAt: null,
    cephClinicianApproved: false,
    cephApprovedBy: null,
    cephApprovedByUserId: null,
    cephSecondApprovedBy: null,
    cephSecondApprovedByUserId: null,
    ...overrides,
  };
}

const sampleWorkspace = {
  id: "ortho-case-42",
  caseNumber: "ORT-100-42",
  fullName: "مريض اختباري",
  consents: {
    treatmentConsent: true,
    photoClinicalConsent: true,
    photoEducationalConsent: false,
    shareConsent: false,
    externalAiConsent: false,
  },
  diagnosis: {
    objectiveFindingsSummary: "",
    clinicalInterpretation: "",
    skeletalClass: "Class I",
    dentalClass: "Class I",
    verticalPattern: "Normodivergent",
    missingDataNotes: "",
  },
  treatmentPlan: {
    estimatedDurationMonths: 18,
    cooperationRequirements: "",
    referrals: [],
    phases: [],
    goals: [],
    alternatives: [],
    mechanotherapy: {},
    versions: [],
  },
  analyses: [],
  media: [],
  sessions: [],
};

const fetchMock = vi.fn();

function renderBar(caseId = 42) {
  let tree: ReturnType<typeof Ortho0097GovernanceBar> | null = null;
  let round = 0;
  do {
    if (++round > 20) throw new Error("Ortho0097GovernanceBar did not settle");
    hooks.cursor = 0;
    hooks.changed = false;
    tree = Ortho0097GovernanceBar({ caseId });
    hooks.pending.splice(0).forEach((fn) => fn());
  } while (hooks.changed);
  return tree;
}

async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function resetHooks() {
  hooks.effects.forEach((e) => e.cleanup?.());
  hooks.effects.clear();
  hooks.memos.clear();
  hooks.values = [];
  hooks.cursor = 0;
  hooks.changed = false;
  hooks.pending = [];
}

describe("Ortho0097GovernanceBar UI", () => {
  beforeEach(() => {
    resetHooks();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    hooks.enabled = false;
    resetHooks();
    vi.unstubAllGlobals();
  });

  it("renders collapsed by default in RTL with zero network calls on SSR/initial mount", () => {
    hooks.enabled = false;
    const html = renderToStaticMarkup(<Ortho0097GovernanceBar caseId={42} />);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("حوكمة الحالة السريرية والمساعد المحلي (0097)");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("توليد مسودة محلية");
    expect(fetchMock).not.toHaveBeenCalled();

    hooks.enabled = true;
    const initialTree = renderBar(42);
    expect(collectText(initialTree)).toContain("حوكمة الحالة السريرية والمساعد المحلي (0097)");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches GET /api/ortho/:id/workspace only upon expanding and displays governance controls & local AI privacy disclosure", async () => {
    hooks.enabled = true;
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        caseId: 42,
        patientId: 10,
        version: 3,
        governance: sampleGovernance(),
        workspace: sampleWorkspace,
      }),
    );

    const collapsed = renderBar(42);
    expect(fetchMock).not.toHaveBeenCalled();

    const toggleBtn = collectNodes(collapsed).find(
      (n) => n.type === "button" && n.props["data-testid"] === "ortho-0097-governance-toggle",
    );
    expect(toggleBtn).toBeDefined();
    (toggleBtn!.props.onClick as () => void)();
    await settle();
    const expandedTree = renderBar(42);
    const expandedText = collectText(expandedTree);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/ortho/42/workspace", expect.objectContaining({ cache: "no-store" }));

    expect(expandedText).toContain("الإصدار #v3");
    expect(expandedText).toContain("اعتماد التشخيص");
    expect(expandedText).toContain("اعتماد خطة العلاج");
    expect(expandedText).toContain("اعتماد السيفالو ومراجعته الاختيارية");
    expect(expandedText).toContain("اعتماد الطبيب المسؤول");
    expect(expandedText).toContain("تسجيل المراجعة الثانية");
    expect(expandedText).toContain("موافقة استخدام الصور التعليمية");
    expect(expandedText).toContain("مطفأة افتراضيًا");
    expect(expandedText).toContain("مساعد التقويم المحلي — حتمي 100%");
    expect(expandedText).toContain(LOCAL_AI_PRIVACY_NOTICE_AR);
    expect(expandedText).toContain("توليد مسودة محلية");
  });

  it("handles 409 self_second_review_forbidden and displays unapproved local AI draft badge", async () => {
    hooks.enabled = true;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          caseId: 42,
          patientId: 10,
          version: 4,
          governance: sampleGovernance({
            cephApprovedBy: "dr_ahmad",
            cephApprovedByUserId: 7,
          }),
          workspace: sampleWorkspace,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            ok: false,
            code: "self_second_review_forbidden",
            message: "لا يجوز لنفس الطبيب تسجيل المراجعة الثانية؛ يلزم طبيب ثانٍ مستقل.",
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          mode: "local_deterministic",
          providerId: "local",
          draftOnly: true,
          autoApproved: false,
          action: "completeness_audit",
          report: {
            scorePct: 63,
            approvedSummaryAr: ["الفحص السريري معتمد."],
            missingItemsAr: ["التشخيص النهائي لم يُعتمد بعد."],
          },
        }),
      );

    // 1. Expand bar
    const collapsed = renderBar(42);
    const toggleBtn = collectNodes(collapsed).find(
      (n) => n.type === "button" && n.props["data-testid"] === "ortho-0097-governance-toggle",
    );
    (toggleBtn!.props.onClick as () => void)();
    await settle();
    const afterLoad = renderBar(42);

    // 2. Attempt second review -> 409 self_second_review_forbidden
    const secondReviewBtn = collectNodes(afterLoad).find(
      (n) => n.type === "button" && n.props["data-testid"] === "ortho-0097-ceph-second-review",
    );
    expect(secondReviewBtn).toBeDefined();
    expect(secondReviewBtn!.props.disabled).toBe(false);
    (secondReviewBtn!.props.onClick as () => void)();
    await settle();
    const afterConflict = renderBar(42);
    const conflictText = collectText(afterConflict);
    expect(conflictText).toContain("لا يجوز لنفس الطبيب تسجيل المراجعة الثانية");
    expect(conflictText).toContain("إعادة تحميل الحالة");

    // Verify PUT payload sent expectedVersion + idempotency key + command
    const putCall = fetchMock.mock.calls[1];
    expect(putCall[0]).toBe("/api/ortho/42/workspace");
    expect(putCall[1]?.method).toBe("PUT");
    const putBody = JSON.parse(String(putCall[1]?.body));
    expect(putBody.command).toBe("approve_ceph");
    expect(putBody.expectedVersion).toBe(4);
    expect(typeof putBody.clientRequestId).toBe("string");

    // 3. Trigger local deterministic AI draft generation
    const genBtn = collectNodes(afterConflict).find(
      (n) => n.type === "button" && n.props["data-testid"] === "ortho-0097-generate-draft",
    );
    expect(genBtn).toBeDefined();
    (genBtn!.props.onClick as () => void)();
    await settle();
    const afterAi = renderBar(42);
    const aiText = collectText(afterAi);

    expect(aiText).toContain("مسودة غير معتمدة");
    expect(aiText).toContain("clinicianApproved: false");
    expect(aiText).toContain("63%");

    const aiCall = fetchMock.mock.calls[2];
    expect(aiCall[0]).toBe("/api/ai/aqlan-ortho");
    expect(aiCall[1]?.method).toBe("POST");
    const aiBody = JSON.parse(String(aiCall[1]?.body));
    expect(aiBody.mode).toBe("local_deterministic");
    expect(aiBody.providerId).toBe("local");
    expect(aiBody.action).toBe("completeness_audit");
    expect(aiBody.caseId).toBe(42);
  });
});
