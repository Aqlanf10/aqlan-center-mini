import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPatientInsuranceSummary, type PatientInsuranceSummary } from "../lib/insurance";

// ── Hoisted mocks for route + UI parity verification ──────────────────────────
const state = vi.hoisted(() => {
  type Store = {
    values: unknown[];
    cursor: number;
    changed: boolean;
    effects: Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>;
    memos: Map<number, { deps?: readonly unknown[]; value: unknown }>;
    pending: Array<() => void>;
  };
  const make = (): Store => ({
    values: [],
    cursor: 0,
    changed: false,
    effects: new Map(),
    memos: new Map(),
    pending: [],
  });
  return {
    make,
    current: make(),
    outer: make(),
    inner: make(),
    session: { username: "owner-admin", role: "admin", isOwner: true } as Record<string, unknown> | null,
    // Route mocks
    requireSession: vi.fn(),
    canAccessPatient: vi.fn(),
    hasLiveReceptionPermission: vi.fn(),
    readReceptionPatientAccount: vi.fn(),
    patientLedger: vi.fn(),
    listPatientPlans: vi.fn(),
    getSettings: vi.fn(),
    patientReceiptRemainders: vi.fn(),
    listLegacyBalanceArrangements: vi.fn(),
    listLegacyOpeningPositions: vi.fn(),
    patientReversedInstallmentRecoveries: vi.fn(),
    findUserByUsername: vi.fn(),
    readReceiptProvenance: vi.fn(),
    readAvailableAdvancesForPatient: vi.fn(),
    readPatientInsuranceSummary: vi.fn(),
    authorizeVisit: vi.fn(),
    getVisitOwner: vi.fn(),
    canSeeWalkout: vi.fn(),
    readVisitCheckout: vi.fn(),
    readReceptionHandoff: vi.fn(),
    checkoutWalkoutState: null as Record<string, unknown> | null,
    useCheckoutStateMode: false,
    checkoutCursor: 0,
  };
});

vi.mock("../lib/financial-command-journal", async (original) => ({
  ...(await original<typeof import("../lib/financial-command-journal")>()),
  readFinancialJournal: async () => ({ revision: 0, command: null }),
}));
vi.mock("../components/SessionProvider", () => ({
  useSession: () => state.session,
}));
vi.mock("@/lib/session", () => ({
  requireSession: state.requireSession,
}));
vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: state.canAccessPatient,
}));
vi.mock("@/lib/reception-permissions-server", () => ({
  hasLiveReceptionPermission: state.hasLiveReceptionPermission,
  receptionPermissionDenied: (key: string) => Response.json({ message: `denied:${key}` }, { status: 403 }),
}));
vi.mock("@/lib/reception-patient-account", () => ({
  readReceptionPatientAccount: state.readReceptionPatientAccount,
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  findUserByUsername: state.findUserByUsername,
  getPool: () => ({ connect: async () => ({ release: () => {} }) }),
  getSettings: state.getSettings,
  getVisitOwner: state.getVisitOwner,
  listPatientPlans: state.listPatientPlans,
  openingMinorsOf: () => ({ YER: 0, SAR: 0, USD: 0 }),
  patientLedger: state.patientLedger,
  patientReceiptRemainders: state.patientReceiptRemainders,
  patientReversedInstallmentRecoveries: state.patientReversedInstallmentRecoveries,
}));
vi.mock("@/lib/legacy-balance-arrangements-db", () => ({
  listLegacyBalanceArrangements: state.listLegacyBalanceArrangements,
  listLegacyOpeningPositions: state.listLegacyOpeningPositions,
}));
vi.mock("@/lib/receipt-provenance-db", () => ({
  readReceiptProvenance: state.readReceiptProvenance,
}));
vi.mock("@/lib/invoice-advance-allocation", () => ({
  readAvailableAdvancesForPatient: state.readAvailableAdvancesForPatient,
}));
vi.mock("@/lib/insurance-db", () => ({
  readPatientInsuranceSummary: state.readPatientInsuranceSummary,
}));
vi.mock("@/lib/operational-access", () => ({
  authorizeVisit: state.authorizeVisit,
}));
vi.mock("@/lib/walkout-access", () => ({
  canSeeWalkout: state.canSeeWalkout,
}));
vi.mock("@/lib/checkout-db", () => ({
  readVisitCheckout: state.readVisitCheckout,
}));
vi.mock("@/lib/reception-handoff-db", () => ({
  readReceptionHandoff: state.readReceptionHandoff,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const slot = (initial: unknown) => {
    const h = state.current;
    const index = h.cursor++;
    if (!(index in h.values)) h.values[index] = initial;
    return index;
  };
  const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
    !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const memo = (factory: () => unknown, deps?: readonly unknown[]) => {
    const h = state.current;
    const index = slot(undefined);
    const previous = h.memos.get(index);
    if (previous && same(previous.deps, deps)) return previous.value;
    const value = factory();
    h.memos.set(index, { deps, value });
    return value;
  };
  const effect = (run: () => void | (() => void), deps?: readonly unknown[]) => {
    const h = state.current;
    const index = slot(undefined);
    const previous = h.effects.get(index);
    if (previous && same(previous.deps, deps)) return;
    h.pending.push(() => {
      previous?.cleanup?.();
      const cleanup = run();
      h.effects.set(index, { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
    });
  };
  return {
    ...react,
    useState: (initial: unknown) => {
      if (state.useCheckoutStateMode) {
        const value =
          state.checkoutCursor++ === 0
            ? state.checkoutWalkoutState
            : typeof initial === "function"
              ? (initial as () => unknown)()
              : initial;
        return [value, () => undefined];
      }
      const h = state.current;
      const index = slot(typeof initial === "function" ? (initial as () => unknown)() : initial);
      if (!h.memos.has(index)) {
        h.memos.set(index, {
          value: (value: unknown) => {
            const next = typeof value === "function" ? (value as (prev: unknown) => unknown)(h.values[index]) : value;
            if (!Object.is(next, h.values[index])) h.changed = true;
            h.values[index] = next;
          },
        });
      }
      return [h.values[index], h.memos.get(index)!.value];
    },
    useId: () => `parity-${slot("id")}`,
    useRef: (initial: unknown) =>
      state.useCheckoutStateMode ? { current: initial } : state.current.values[slot({ current: initial })],
    useMemo: (factory: () => unknown, deps?: readonly unknown[]) =>
      state.useCheckoutStateMode ? factory() : memo(factory, deps),
    useCallback: (callback: unknown, deps?: readonly unknown[]) =>
      state.useCheckoutStateMode ? callback : memo(() => callback, deps),
    useEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!state.useCheckoutStateMode) effect(run, deps);
    },
    useLayoutEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!state.useCheckoutStateMode) effect(run, deps);
    },
  };
});

import { GET as getLedger } from "../app/api/patients/[id]/ledger/route";
import { GET as getWalkout } from "../app/api/visits/[id]/walkout/route";
import { PatientLedger } from "../components/PatientLedger";
import { InsuranceApprovalDialog } from "../components/InsuranceApprovalDialog";
import { InvoiceArchive, InvoiceArchiveList } from "../components/InvoiceArchive";
import { InvoiceAddService } from "../components/InvoiceAddService";
import { OwnerRecordActionMenu } from "../components/owner/OwnerRecordActionMenu";
import { CheckoutExtras, isCheckoutWalkout } from "../components/patient/CheckoutExtras";

type Element = ReactElement<Record<string, unknown>>;
const elements = (node: ReactNode): Element[] =>
  Array.isArray(node)
    ? node.flatMap(elements)
    : node && typeof node === "object" && "props" in node
      ? [node as Element, ...elements((node as Element).props.children as ReactNode)]
      : [];
const text = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Element).props.children as ReactNode)
        : "";

function sampleInsuranceSummary(): PatientInsuranceSummary {
  const summary = emptyPatientInsuranceSummary();
  const approval = {
    id: 501,
    insuranceCompanyId: 12,
    insurerName: "شركة التأمين الوطنية",
    patientId: 77,
    invoiceId: 301,
    invoiceNumber: "INV-0301",
    planId: null,
    approvalNumber: "APR-2026-77",
    approvalDate: "2026-12-20",
    approvedMinor: 60_000,
    currency: "YER" as const,
    status: "active" as const,
    voidReason: null,
    voidedBy: null,
    voidedAt: null,
    note: null,
    recordedBy: "owner-admin",
    createdAt: "2026-12-20T10:00:00.000Z",
    insurerCollectedMinor: 20_000,
    insurerRemainingMinor: 40_000,
  };
  summary.approvals = [approval];
  summary.byInvoice[301] = {
    invoiceId: 301,
    invoiceNumber: "INV-0301",
    currency: "YER",
    invoiceNetMinor: 100_000,
    insuranceApprovedMinor: 60_000,
    patientShareMinor: 40_000,
    patientSettledMinor: 50_000,
    patientRemainingMinor: 0,
    patientCreditMinor: 10_000,
    hasCreditBalanceAlert: true,
    insurerCollectedMinor: 20_000,
    insurerRemainingMinor: 40_000,
    approvals: [approval],
  };
  summary.byCurrency.YER = {
    currency: "YER",
    approvedMinor: 60_000,
    insurerCollectedMinor: 20_000,
    insurerRemainingMinor: 40_000,
    creditBalanceMinor: 10_000,
    hasCreditBalanceAlert: true,
  };
  summary.creditBalanceAlerts = [
    {
      invoiceId: 301,
      invoiceNumber: "INV-0301",
      currency: "YER",
      creditMinor: 10_000,
      patientShareMinor: 40_000,
      patientPaidMinor: 50_000,
      insuranceApprovedMinor: 60_000,
    },
  ];
  return summary;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.outer = state.make();
  state.inner = state.make();
  state.current = state.outer;
  state.useCheckoutStateMode = false;
  state.checkoutCursor = 0;
  state.checkoutWalkoutState = null;
  state.session = { username: "owner-admin", role: "admin", isOwner: true };

  state.requireSession.mockResolvedValue({ username: "owner-admin", role: "admin", userId: 1 });
  state.canAccessPatient.mockResolvedValue(true);
  state.hasLiveReceptionPermission.mockResolvedValue(true);
  state.getSettings.mockResolvedValue({});
  state.patientReceiptRemainders.mockResolvedValue({});
  state.listLegacyBalanceArrangements.mockResolvedValue([]);
  state.listLegacyOpeningPositions.mockResolvedValue([]);
  state.patientReversedInstallmentRecoveries.mockResolvedValue({ recoveries: [], reviews: [] });
  state.findUserByUsername.mockResolvedValue({ permissions: { canCancelMistakenInvoices: true } });
  state.readReceiptProvenance.mockResolvedValue({});
  state.readAvailableAdvancesForPatient.mockResolvedValue({ generalYerMinor: 5_000, byPlanId: {} });
  state.readPatientInsuranceSummary.mockResolvedValue(sampleInsuranceSummary());
  state.listPatientPlans.mockResolvedValue([]);
  state.patientLedger.mockResolvedValue({
    invoices: [
      {
        id: 301,
        patientId: 77,
        invoiceNumber: "INV-0301",
        status: "open",
        totalMinor: 100_000,
        discountMinor: 0,
        baseCurrency: "YER",
        note: null,
        createdAt: "2026-12-20T09:00:00.000Z",
        items: [{ id: 1, description: "حشوة تجميلية", quantity: 1, unitPriceMinor: 100_000, totalMinor: 100_000 }],
      },
      {
        id: 302,
        patientId: 77,
        invoiceNumber: "INV-0302",
        status: "open",
        totalMinor: 25_000,
        discountMinor: 0,
        baseCurrency: "YER",
        note: null,
        createdAt: "2026-12-20T09:30:00.000Z",
        items: [{ id: 2, description: "تنظيف أسنان", quantity: 1, unitPriceMinor: 25_000, totalMinor: 25_000 }],
      },
    ],
    payments: [],
    openings: [],
  });
  state.authorizeVisit.mockResolvedValue({ ok: true, patientId: 77 });
  state.getVisitOwner.mockResolvedValue({ found: true, patientId: 77 });
  state.canSeeWalkout.mockResolvedValue(true);
  state.readReceptionHandoff.mockResolvedValue(null);
  state.readVisitCheckout.mockResolvedValue({
    walkout: {
      visitId: 44,
      patientId: 77,
      patientName: "مريض اختبار التأمين",
      arrivedAt: "2026-12-20T08:00:00.000Z",
      signedAt: "2026-12-20T09:00:00.000Z",
      deferred: false,
      lines: [],
      orthoAdjustment: null,
      invoice: { id: 301, number: "INV-0301", currency: "YER", netMinor: 100_000 },
      balances: [{ currency: "YER", balanceMinor: 40_000 }],
      nextAppointment: null,
      checkout: {
        previous: { YER: 0, SAR: 0, USD: 0 },
        current: { YER: 40_000, SAR: 0, USD: 0 },
        invoicePaidMinor: 50_000,
        paymentsToday: [],
        openingPaidToday: [],
      },
    },
    summary: [],
    dueRecommendation: null,
    today: "2026-12-20",
  });
});

afterEach(() => {
  for (const h of [state.outer, state.inner]) h.effects.forEach((e) => e.cleanup?.());
  vi.unstubAllGlobals();
});

describe("Patient Account & Walkout API insurance parity", () => {
  it("returns insurance summary and per-invoice insuranceApprovedMinor in standard ledger branch while keeping Mini fields", async () => {
    const res = await getLedger(new Request("http://localhost/api/patients/77/ledger"), {
      params: Promise.resolve({ id: "77" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.insurance.byInvoice[301].insuranceApprovedMinor).toBe(60_000);
    expect(body.insurance.creditBalanceAlerts).toHaveLength(1);
    expect(body.invoices.find((i: { id: number }) => i.id === 301).insuranceApprovedMinor).toBe(60_000);
    expect(body.invoices.find((i: { id: number }) => i.id === 302)).not.toHaveProperty("insuranceApprovedMinor");
    expect(body.availableAdvances).toEqual({ generalYerMinor: 5_000, byPlanId: {} });
    expect(body.canCancelMistakenInvoices).toBe(true);
  });

  it("returns insurance summary in reception invoice-workspace branch with private no-store", async () => {
    state.requireSession.mockResolvedValue({ username: "front", role: "reception", userId: 2 });
    const emptyBucket = { billedMinor: 0, collectedMinor: 0, openingMinor: 0, dueMinor: 0 };
    state.readReceptionPatientAccount.mockResolvedValue({
      canCollect: true,
      canPrintOwnReceipts: true,
      canCancelMistakenInvoices: false,
      legacyOpeningPositions: [],
      targets: { invoices: [], plans: [] },
      openings: [],
      invoices: [],
      invoiceWorkspace: {
        balances: { YER: emptyBucket, SAR: emptyBucket, USD: emptyBucket },
        balance: emptyBucket,
        baseCurrency: "YER",
        invoices: [
          {
            id: 301,
            patientId: 77,
            invoiceNumber: "INV-0301",
            status: "open",
            totalMinor: 100_000,
            discountMinor: 0,
            baseCurrency: "YER",
            createdAt: "2026-12-20T09:00:00.000Z",
            note: null,
            items: [],
          },
        ],
        payments: [],
        plans: [],
        openings: [],
      },
    });
    const res = await getLedger(new Request("http://localhost/api/patients/77/ledger?view=account"), {
      params: Promise.resolve({ id: "77" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.insurance.byCurrency.YER.approvedMinor).toBe(60_000);
    expect(body.invoices[0].insuranceApprovedMinor).toBe(60_000);
    expect(body.availableAdvances).toEqual({ generalYerMinor: 5_000, byPlanId: {} });
  });

  it("returns walkout insurance summary and credit balance alerts for both admin and reception, and omits when empty", async () => {
    for (const role of ["admin", "reception"] as const) {
      state.requireSession.mockResolvedValue({ username: `${role}-u`, role, userId: 1 });
      const res = await getWalkout(new Request("http://localhost/api/visits/44/walkout"), {
        params: Promise.resolve({ id: "44" }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      const body = await res.json();
      expect(body.insurance).toBeDefined();
      expect(body.insurance.visitInvoice).toMatchObject({
        invoiceId: 301,
        invoiceNumber: "INV-0301",
        insuranceApprovedMinor: 60_000,
        patientShareMinor: 40_000,
        patientRemainingMinor: 0,
      });
      expect(body.insurance.creditBalanceAlerts).toHaveLength(1);
    }

    state.readPatientInsuranceSummary.mockResolvedValue(emptyPatientInsuranceSummary());
    state.requireSession.mockResolvedValue({ username: "admin-u", role: "admin", userId: 1 });
    const emptyRes = await getWalkout(new Request("http://localhost/api/visits/44/walkout"), {
      params: Promise.resolve({ id: "44" }),
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).not.toHaveProperty("insurance");
  });
});

describe("PatientLedger Account parity UI wiring", () => {
  const fetchMock = vi.fn();

  function renderLedger(): ReactNode {
    for (let round = 0; round < 30; round++) {
      for (const h of [state.outer, state.inner]) {
        h.cursor = 0;
        h.changed = false;
      }
      state.current = state.outer;
      const wrapper = PatientLedger({ patientId: 77 }) as Element;
      state.outer.pending.splice(0).forEach((run) => run());
      if (typeof wrapper.type !== "function") return wrapper;
      state.current = state.inner;
      const tree = (wrapper.type as (props: Record<string, unknown>) => ReactNode)(wrapper.props);
      state.inner.pending.splice(0).forEach((run) => run());
      if (!state.outer.changed && !state.inner.changed) return tree;
    }
    throw new Error("PatientLedger did not settle");
  }

  async function settleLedger() {
    for (let pass = 0; pass < 5; pass++) {
      for (let i = 0; i < 15; i++) await Promise.resolve();
      renderLedger();
    }
  }

  function setupLedgerFetch(insurance: PatientInsuranceSummary) {
    const bucket = { billedMinor: 100_000, collectedMinor: 50_000, openingMinor: 0, dueMinor: 50_000 };
    const zero = { billedMinor: 0, collectedMinor: 0, openingMinor: 0, dueMinor: 0 };
    const ledgerPayload = {
      clinicTimeZone: "Asia/Aden",
      invoices: [
        {
          id: 301,
          patientId: 77,
          invoiceNumber: "INV-0301",
          status: "open",
          totalMinor: 100_000,
          discountMinor: 0,
          baseCurrency: "YER",
          note: null,
          createdAt: "2026-12-20T09:00:00.000Z",
          insuranceApprovedMinor: 60_000,
          items: [{ id: 1, description: "حشوة", quantity: 1, unitPriceMinor: 100_000, totalMinor: 100_000 }],
        },
        {
          id: 302,
          patientId: 77,
          invoiceNumber: "INV-0302",
          status: "cancelled",
          totalMinor: 20_000,
          discountMinor: 0,
          baseCurrency: "YER",
          note: null,
          createdAt: "2026-12-20T09:30:00.000Z",
          items: [{ id: 2, description: "ملغاة", quantity: 1, unitPriceMinor: 20_000, totalMinor: 20_000 }],
        },
      ],
      payments: [
        {
          id: 901,
          receiptNumber: "RCP-0901",
          invoiceId: 301,
          kind: "payment",
          amountMinor: 50_000,
          currency: "YER",
          exchangeRate: 1,
          baseAmountMinor: 50_000,
          method: "cash",
          note: null,
          createdAt: "2026-12-20T10:00:00.000Z",
        },
      ],
      plans: [],
      opening: null,
      openings: [],
      openingAccess: { add: true, edit: true },
      baseCurrency: "YER",
      balance: bucket,
      balances: { YER: bucket, SAR: zero, USD: zero },
      insurance,
      availableAdvances: { generalYerMinor: 0, byPlanId: {} },
      canCancelMistakenInvoices: true,
    };
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/patients/77/ledger") return Promise.resolve(json(ledgerPayload));
      if (url === "/api/services") return Promise.resolve(json([]));
      return Promise.reject(new Error(`Unexpected mount route: ${url}`));
    });
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn(), confirm: vi.fn(() => true) });
    vi.stubGlobal("fetch", fetchMock);
  }

  it("wires insurance approval dialog, per-invoice split, credit alert, archive, add-service, and OwnerRecordActionMenu without extra mount fetches", async () => {
    setupLedgerFetch(sampleInsuranceSummary());
    renderLedger();
    await settleLedger();

    // Verify ZERO unexpected network fetches on mount (specifically no /api/invoices/archive fetch)
    const calledUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(calledUrls).toContain("/api/patients/77/ledger");
    expect(calledUrls.some((u) => u.includes("/api/invoices/archive"))).toBe(false);

    const tree = renderLedger();
    const all = elements(tree);

    // 1. Insurance credit balance alert banner & per-invoice split card
    expect(all.some((el) => el.props["data-testid"] === "insurance-credit-balance-alert")).toBe(true);
    expect(all.some((el) => el.props["data-testid"] === "invoice-insurance-split-301")).toBe(true);
    expect(text(tree)).toContain("موافقة تأمين");
    expect(text(tree)).toContain("المتبقي في ذمة التأمين");

    // 2. Insurance approval button on eligible non-cancelled invoice 301, NOT on cancelled invoice 302
    const approvalBtn = all.find((el) => el.props["data-testid"] === "invoice-insurance-approval-301");
    expect(approvalBtn).toBeDefined();
    expect(all.find((el) => el.props["data-testid"] === "invoice-insurance-approval-302")).toBeUndefined();

    // Clicking "موافقة تأمين" mounts InsuranceApprovalDialog with exact invoice props
    (approvalBtn!.props.onClick as () => void)();
    const afterApproval = elements(renderLedger());
    const dialog = afterApproval.find((el) => el.type === InsuranceApprovalDialog);
    expect(dialog).toBeDefined();
    expect(dialog!.props).toMatchObject({
      invoiceId: 301,
      invoiceNumber: "INV-0301",
      invoiceNetMinor: 100_000,
      alreadyApprovedMinor: 60_000,
      currency: "YER",
    });
    (dialog!.props.onClose as () => void)();
    renderLedger();

    // 3. OwnerRecordActionMenu wired on both invoices and payments
    const ownerMenus = all.filter((el) => el.type === OwnerRecordActionMenu);
    expect(ownerMenus.some((el) => el.props.entityKind === "invoice" && el.props.entityId === 301)).toBe(true);
    expect(ownerMenus.some((el) => el.props.entityKind === "payment" && el.props.entityId === 901)).toBe(true);

    // 4. Clicking "إضافة خدمة" mounts InvoiceAddService with Mini's exact props (actor, allowed, onSuccess)
    const addServiceBtn = elements(renderLedger()).find((el) => el.props["data-testid"] === "invoice-add-service-btn-301");
    expect(addServiceBtn).toBeDefined();
    expect(elements(renderLedger()).find((el) => el.props["data-testid"] === "invoice-add-service-btn-302")).toBeUndefined();
    (addServiceBtn!.props.onClick as () => void)();
    const addPanel = elements(renderLedger()).find((el) => el.type === InvoiceAddService);
    expect(addPanel).toBeDefined();
    expect(addPanel!.props).toMatchObject({
      patientId: 77,
      invoiceId: 301,
      actor: "owner-admin",
      allowed: true,
    });
    expect(typeof addPanel!.props.onSuccess).toBe("function");
    (addPanel!.props.onCancel as () => void)();
    renderLedger();

    // 5. Clicking "الأرشفة والاسترجاع" mounts InvoiceArchive
    const archiveBtn = elements(renderLedger()).find((el) => el.props["data-testid"] === "invoice-archive-btn-301");
    expect(archiveBtn).toBeDefined();
    (archiveBtn!.props.onClick as () => void)();
    const archivePanel = elements(renderLedger()).find((el) => el.type === InvoiceArchive);
    expect(archivePanel).toBeDefined();
    expect(archivePanel!.props).toMatchObject({
      patientId: 77,
      invoiceId: 301,
      actor: "owner-admin",
      allowed: true,
    });
    (archivePanel!.props.onCancel as () => void)();
    renderLedger();

    // 6. Lazy-loaded InvoiceArchiveList mounts only after user clicks load button
    expect(elements(renderLedger()).find((el) => el.type === InvoiceArchiveList)).toBeUndefined();
    const loadArchiveBtn = elements(renderLedger()).find((el) => el.props["data-testid"] === "invoice-archive-load-btn");
    expect(loadArchiveBtn).toBeDefined();
    (loadArchiveBtn!.props.onClick as () => void)();
    const archiveList = elements(renderLedger()).find((el) => el.type === InvoiceArchiveList);
    expect(archiveList).toBeDefined();
    expect(archiveList!.props).toMatchObject({ patientId: 77, canManage: true });
  });
});

describe("CheckoutExtras insurance parity & walkout print preservation", () => {
  const sampleWalkoutWithInsurance = {
    visitId: 44,
    patientId: 77,
    patientName: "مريض اختبار",
    deferred: false,
    lines: [],
    orthoAdjustment: null,
    nextAppointment: null,
    summary: [],
    insurance: {
      visitInvoice: {
        invoiceId: 301,
        invoiceNumber: "INV-0301",
        currency: "YER" as const,
        invoiceNetMinor: 100_000,
        insuranceApprovedMinor: 60_000,
        patientShareMinor: 40_000,
        patientSettledMinor: 50_000,
        patientRemainingMinor: 0,
        patientCreditMinor: 10_000,
        hasCreditBalanceAlert: true,
        approvals: [
          {
            id: 501,
            insurerName: "شركة التأمين الوطنية",
            approvalNumber: "APR-2026-77",
            approvalDate: "2026-12-20",
            approvedMinor: 60_000,
            currency: "YER" as const,
          },
        ],
      },
      creditBalanceAlerts: [
        {
          invoiceId: 301,
          invoiceNumber: "INV-0301",
          currency: "YER" as const,
          patientShareMinor: 40_000,
          patientPaidMinor: 50_000,
          creditMinor: 10_000,
        },
      ],
    },
  };

  it("validates insurance payload in isCheckoutWalkout and rejects malformed insurance shapes", () => {
    expect(isCheckoutWalkout(sampleWalkoutWithInsurance, 44)).toBe(true);
    expect(
      isCheckoutWalkout({ ...sampleWalkoutWithInsurance, insurance: { visitInvoice: null, creditBalanceAlerts: [] } }, 44),
    ).toBe(true);
    expect(isCheckoutWalkout({ ...sampleWalkoutWithInsurance, insurance: "invalid" }, 44)).toBe(false);
    expect(
      isCheckoutWalkout({ ...sampleWalkoutWithInsurance, insurance: { visitInvoice: { bad: true }, creditBalanceAlerts: [] } }, 44),
    ).toBe(false);
  });

  it("renders walkout-insurance-summary, walkout-credit-balance-alert, and preserves walkout print link for reception", () => {
    state.useCheckoutStateMode = true;
    state.checkoutCursor = 0;
    state.checkoutWalkoutState = sampleWalkoutWithInsurance;
    state.session = { username: "front", role: "reception", permissions: null };

    const html = renderToStaticMarkup(
      createElement(CheckoutExtras, {
        visitId: 44,
        expectedPatientId: 77,
        collected: false,
        suggestedDate: "2026-12-30",
        durationMinutes: 30,
        onChanged: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="walkout-insurance-summary"');
    expect(html).toContain("INV-0301");
    expect(html).toContain("شركة التأمين الوطنية");
    expect(html).toContain("APR-2026-77");
    expect(html).toContain('data-testid="walkout-credit-balance-alert"');
    expect(html).toContain('href="/print/walkout/44"');
  });
});

describe("Security & architecture guardrails on modified routes", () => {
  const root = path.resolve(__dirname, "..");

  it("uses zero raw body parsers and zero Classic-only staff/canonical imports in modified API routes", () => {
    for (const rel of [
      "app/api/patients/[id]/ledger/route.ts",
      "app/api/visits/[id]/walkout/route.ts",
    ]) {
      const src = readFileSync(path.join(root, rel), "utf8");
      expect(src).not.toMatch(/\b(request|_request|req)\.json\s*\(/);
      expect(src).not.toContain("selectRequestStaffEnvelope");
      expect(src).not.toContain("resolveLiveStaffAccess");
      expect(src).not.toContain("readCanonicalPatientLedger");
      expect(src).not.toContain("readCanonicalVisitWalkout");
      expect(src).toContain("readPatientInsuranceSummary");
    }
  });
});
