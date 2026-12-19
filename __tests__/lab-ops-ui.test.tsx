import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabOperationsDashboardSnapshot, LabOrderCustodyDetail } from "@/lib/lab-operations-custody-types";
import type { LabOrder } from "@/lib/lab";

type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void };
type Frame = { slots: Slot[]; cursor: number; effects: (() => void)[] };
const runtime = vi.hoisted(() => ({ frame: null as Frame | null }));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const slot = () => {
    const f = runtime.frame!;
    const i = f.cursor++;
    return f.slots[i] ?? (f.slots[i] = {});
  };
  return {
    ...react,
    useState: (initial: unknown) => {
      const s = slot();
      if (!("value" in s)) s.value = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [
        s.value,
        (next: unknown) => {
          s.value = typeof next === "function" ? (next as (prev: unknown) => unknown)(s.value) : next;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const s = slot();
      if (!s.value) s.value = { current: initial };
      return s.value;
    },
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const s = slot();
      if (!s.deps || !deps || deps.some((v, i) => !Object.is(v, s.deps![i]))) {
        s.deps = deps;
        runtime.frame!.effects.push(() => {
          s.cleanup?.();
          s.cleanup = fn() || undefined;
        });
      }
    },
    useLayoutEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const s = slot();
      if (!s.deps || !deps || deps.some((v, i) => !Object.is(v, s.deps![i]))) {
        s.deps = deps;
        runtime.frame!.effects.push(() => {
          s.cleanup?.();
          s.cleanup = fn() || undefined;
        });
      }
    },
  };
});

vi.mock("../components/LabDentalChart", () => ({
  LabDentalChart: ({ value }: { value?: string }) => ({
    type: "div",
    props: { "data-testid": "mock-dental-chart", children: value ?? "" },
  }),
}));

import { LabOperationsQueuesPanel } from "../components/lab/LabOperationsQueuesPanel";
import { LabCustodyOperationsDrawer } from "../components/lab/LabCustodyOperationsDrawer";
import { LabAgreementModal } from "../components/lab/LabAgreementModal";
import { LabPrescriptionEditor } from "../components/LabPrescriptionEditor";
import { appendLabRetirement, newLabWorkDraft } from "../components/LabWorkDraftFields";

type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const e = node as Element;
  return [e, ...elements(e.props.children as ReactNode)];
}
function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node && typeof node === "object" && "props" in node ? text((node as Element).props.children as ReactNode) : "";
}
const turns = async () => {
  for (let i = 0; i < 25; i++) await Promise.resolve();
};
const okJson = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

function mount(fn: () => ReactNode) {
  const frame: Frame = { slots: [], cursor: 0, effects: [] };
  const render = () => {
    runtime.frame = frame;
    frame.cursor = 0;
    const tree = fn();
    frame.effects.splice(0).forEach((eff) => eff());
    return tree;
  };
  render();
  return {
    render,
    unmount: () => frame.slots.forEach((s) => s.cleanup?.()),
  };
}

const sampleDashboard: LabOperationsDashboardSnapshot = {
  today: "2026-12-20",
  queues: {
    overdueAtLab: [
      {
        orderId: 11,
        reference: "RX-11",
        patientId: 1,
        patientName: "أحمد علي",
        patientNumber: "P-1",
        workType: "جسر",
        labName: "مختبر الدقة",
        status: "sent",
        priority: "normal",
        dueDate: "2026-12-15",
        pieceLocation: "at_lab",
        pieceLocationLabel: "عند المعمل",
        storageDrawer: null,
        storageSlot: null,
        nextActionCode: "await_try_in_or_final",
        nextActionLabel: "متابعة التصنيع عند المعمل",
        nextActionOwnerUserId: 2,
        nextActionOwnerName: "منسق",
        tryInReadyAt: null,
        finalReadyAt: null,
        canBookTryIn: false,
        canBookFinal: false,
        doctorId: 7,
        openExceptionCount: 1,
      },
    ],
    arrivedWithoutAppointment: [
      {
        orderId: 12,
        reference: "RX-12",
        patientId: 2,
        patientName: "سارة محمد",
        patientNumber: "P-2",
        workType: "تاج",
        labName: "مختبر الأمل",
        status: "received",
        priority: "urgent",
        dueDate: "2026-12-20",
        pieceLocation: "clinic_drawer",
        pieceLocationLabel: "في درج العيادة",
        storageDrawer: "D-01",
        storageSlot: "S-03",
        nextActionCode: "book_final_delivery_appointment",
        nextActionLabel: "حجز موعد تركيب نهائي مع توفر الطبيب",
        nextActionOwnerUserId: 2,
        nextActionOwnerName: "منسق",
        tryInReadyAt: null,
        finalReadyAt: "2026-12-19T08:00:00Z",
        canBookTryIn: false,
        canBookFinal: true,
        doctorId: 7,
        openExceptionCount: 0,
      },
    ],
    urgentToday: [],
  },
  exceptions: [
    {
      id: 99,
      labOrderId: 11,
      reference: "RX-11",
      patientName: "أحمد علي",
      exceptionCode: "overdue_at_lab",
      labelAr: "متأخر عند المعمل",
      severity: "warning",
      status: "open",
      escalatedToOwner: false,
      assignedUserId: 2,
      assignedUserName: "منسق",
      summary: "الطلب RX-11 متأخر",
      detectedAt: "2026-12-16T08:00:00Z",
    },
  ],
  shiftSummary: {
    openOrdersTotal: 2,
    atLabCount: 1,
    inTransitCount: 0,
    inDrawerCount: 1,
    unbookedArrivedCount: 1,
    openExceptionCount: 1,
    ownerEscalatedCount: 0,
    doctorFollowUps: [],
    coordinatorFollowUps: [],
    latestDailyAudit: null,
  },
  drawerPieces: [
    {
      orderId: 12,
      reference: "RX-12",
      patientName: "سارة محمد",
      workType: "تاج",
      storageDrawer: "D-01",
      storageSlot: "S-03",
      stageLabel: "نهائي جاهز للتركيب",
    },
  ],
  handovers: [],
  staffDirectory: [{ id: 2, displayName: "منسق العيادة", role: "reception", partyId: null }],
};

const sampleDetail: LabOrderCustodyDetail = {
  orderId: 12,
  reference: "RX-12",
  patientId: 2,
  patientName: "سارة محمد",
  patientNumber: "P-2",
  workType: "تاج",
  labName: "مختبر الأمل",
  partyId: 3,
  status: "received",
  financialStatus: "payable_created",
  hasPayableLink: true,
  priority: "urgent",
  sentDate: "2026-12-10",
  dueDate: "2026-12-20",
  requiresTryIn: false,
  pieceLocation: "clinic_drawer",
  pieceLocationLabel: "في درج العيادة",
  storageDrawer: "D-01",
  storageSlot: "S-03",
  currentCycleNo: 1,
  tryInReadyAt: null,
  finalReadyAt: "2026-12-19T08:00:00Z",
  currentTryInReceived: false,
  currentFinalReceived: true,
  doctorClosedAt: null,
  doctorClosedByName: null,
  doctorClosingNotes: null,
  nextActionCode: "book_final_delivery_appointment",
  nextActionLabel: "حجز موعد تركيب نهائي مع توفر الطبيب",
  nextActionDueAt: null,
  nextActionOwnerUserId: 2,
  nextActionOwnerName: "منسق",
  lastHandedBy: "مندوب",
  lastReceivedBy: "ممرضة",
  responsibilities: {
    custodyNurse: { userId: null, name: null, effectiveUserId: null, effectiveName: null, substituteReason: null },
    coordinator: { userId: 2, name: "منسق", effectiveUserId: 2, effectiveName: "منسق", substituteReason: null },
    closingDoctor: { userId: null, name: null, effectiveUserId: null, effectiveName: null, substituteReason: null },
  },
  handoffs: [],
  linkedAppointments: [],
  contactAttempts: [],
  exceptions: [],
  agreementSnapshot: null,
};

const sampleOrder: LabOrder = {
  id: 12,
  patientId: 2,
  patientName: "سارة محمد",
  patientNumber: "P-2",
  patientPhone: null,
  labName: "لم يُحدَّد بعد",
  labPhone: null,
  partyId: null,
  labServiceId: null,
  workType: "تاج",
  details: null,
  toothNumbers: null,
  shade: null,
  stumpShade: null,
  priority: "normal",
  impressionType: "physical",
  sentDate: "2026-12-20",
  dueDate: "2026-12-27",
  status: "needed",
  receivedAt: null,
  deliveredAt: null,
  doctorId: 7,
  visitId: 50,
  toothCode: 11,
  source: "auto",
  qualityCheck: "pending",
  qualityNotes: null,
  remakeOriginalId: null,
  remakeReason: null,
  technicianName: null,
  note: null,
  createdAt: "2026-12-20T08:00:00Z",
  costMinor: null,
  costCurrency: null,
  baseCurrency: "YER",
  exchangeRate: 1,
  baseAmountMinor: null,
  payableId: null,
  financialStatus: "pending_delivery",
  expenseCategoryId: null,
  expenseAccountCode: null,
  payableAccountCode: null,
  isPosted: false,
};

beforeEach(() => {
  vi.stubGlobal("confirm", () => true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Lab operations UI screens & employee interactions", () => {
  it("renders LabOperationsQueuesPanel, switches tabs, opens audit modal, and submits daily audit", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return okJson({ matchedCount: 1, expectedCount: 1, discrepancyCount: 0 });
      }
      if (url === "/api/lab/operations") return okJson(sampleDashboard);
      return okJson({});
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOpenDrawer = vi.fn();
    const view = mount(() => LabOperationsQueuesPanel({ onOpenCustodyDrawer: onOpenDrawer }));
    await turns();
    const initialTree = view.render();
    const content = text(initialTree);
    expect(content).toContain("RX-12");
    expect(content).toContain("سارة محمد");
    expect(content).toContain("متأخر عند المعمل (1)");

    // Open daily audit modal and submit
    const auditBtn = elements(initialTree).find((e) => e.props["data-testid"] === "lab-daily-audit-open")!;
    (auditBtn.props.onClick as () => void)();
    const modalTree = view.render();
    expect(elements(modalTree).some((e) => e.props["data-testid"] === "lab-daily-audit-modal")).toBe(true);
    const submitBtn = elements(modalTree).find((e) => e.props["data-testid"] === "lab-daily-audit-submit")!;
    (submitBtn.props.onClick as () => void)();
    await turns();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/lab/operations",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"action":"submit_daily_piece_audit"'),
      }),
    );
    view.unmount();
  });

  it("renders LabCustodyOperationsDrawer, records handoff, and triggers liability-preserving operational cancel", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return okJson({ ok: true, waivedFinancialLiability: false });
      }
      if (url.includes("orderId=12")) return okJson({ detail: sampleDetail });
      return okJson(sampleDashboard);
    });
    vi.stubGlobal("fetch", fetchMock);

    const view = mount(() =>
      LabCustodyOperationsDrawer({
        orderId: 12,
        staffDirectory: sampleDashboard.staffDirectory,
        onClose: vi.fn(),
      }),
    );
    await turns();
    const tree = view.render();
    const fullText = text(tree);
    expect(fullText).toContain("RX-12");
    expect(fullText).toContain("9. توقيع الطبيب وإغلاق العمل");
    expect(fullText).toContain("لا يحذف الالتزام المالي");

    // Submit handoff
    const handoffBtn = elements(tree).find((e) => e.props["data-testid"] === "lab-record-handoff-submit")!;
    (handoffBtn.props.onClick as () => void)();
    await turns();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/lab/operations",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"action":"record_handoff"'),
      }),
    );

    // Fill operational cancel reason and submit cancel_order
    const cancelSection = elements(view.render()).find((e) => e.props["data-testid"] === "lab-operational-cancel-section")!;
    const cancelInput = elements(cancelSection).find((e) => e.type === "input")!;
    (cancelInput.props.onChange as (ev: { target: { value: string } }) => void)({
      target: { value: "إيقاف العمل بطلب الطبيب" },
    });
    const cancelBtn = elements(view.render()).find((e) => e.props["data-testid"] === "lab-operational-cancel-submit")!;
    (cancelBtn.props.onClick as () => void)();
    await turns();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/lab/operations",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"action":"cancel_order"'),
      }),
    );
    view.unmount();
  });

  it("renders LabAgreementModal, hides currency when redacted, and submits PUT payload", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return okJson({ agreement: { partyId: 3 } });
      return okJson({
        agreement: {
          partyId: 3,
          workTurnaroundDays: 7,
          tryInTurnaroundDays: 3,
          adjustmentTurnaroundDays: 2,
          glazeTurnaroundDays: 2,
          remakePolicy: "free_if_lab_fault",
          remakeWarrantyDays: 30,
          statementCadence: "monthly",
          statementDay: 1,
          notes: "ملاحظة اختبار",
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = mount(() => LabAgreementModal({ partyId: 3, labName: "مختبر الأمل", onClose: vi.fn() }));
    await turns();
    const tree = view.render();
    expect(text(tree)).toContain("العملة محجوبة حسب الصلاحية");
    const form = elements(tree).find((e) => e.type === "form")!;
    (form.props.onSubmit as (ev: { preventDefault: () => void }) => void)({ preventDefault: () => {} });
    await turns();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/laboratories/3/agreement",
      expect.objectContaining({ method: "PUT" }),
    );
    view.unmount();
  });

  it("validates incomplete dispatch in LabPrescriptionEditor and blocks submission", async () => {
    const fetchMock = vi.fn(async () => okJson({ laboratories: [{ id: 3, name: "مختبر الأمل", isActive: true }] }));
    vi.stubGlobal("fetch", fetchMock);
    const view = mount(() => LabPrescriptionEditor({ order: sampleOrder, onClose: vi.fn(), onSaved: vi.fn() }));
    await turns();
    const dispatchBtn = elements(view.render()).find(
      (e) => e.type === "button" && text(e.props.children as ReactNode).includes("تسجيل الإرسال الفعلي"),
    )!;
    (dispatchBtn.props.onClick as () => void)();
    await turns();
    expect(text(view.render())).toContain("راجع المختبر واللون وأدوار الأسنان");
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only GET /api/laboratories, NO PATCH!
    view.unmount();
  });

  it("creates and retires LabWorkDraft objects without mutating originals", () => {
    const draft = newLabWorkDraft("single");
    expect(draft.expectedRevision).toBe(0);
    expect(appendLabRetirement([], draft)).toEqual([]);

    const persisted = { ...draft, expectedRevision: 2 };
    const retired = appendLabRetirement([], persisted);
    expect(retired).toEqual([{ intentId: draft.intentId, expectedRevision: 2, memberIds: [draft.memberId] }]);
  });
});
