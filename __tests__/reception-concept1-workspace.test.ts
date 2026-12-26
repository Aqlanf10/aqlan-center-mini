import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  findUserByUsername: vi.fn(),
  getPatient: vi.fn(),
  getPatientFile: vi.fn(),
  updatePatient: vi.fn(),
  recordAudit: vi.fn(),
  getSettings: vi.fn(),
  doctorOwnsPatient: vi.fn(),
  patientHasVisitToday: vi.fn(),
  poolQuery: vi.fn(),
  patientStatementSnapshot: vi.fn(),
  ledgerBalancesByCurrency: vi.fn(),
  listPatientPlannedVisits: vi.fn(),
  canAccessPatient: vi.fn(),
  canViewPatientMoney: vi.fn(),
  readReceptionPatientAccount: vi.fn(),
  listPatientDocuments: vi.fn(),
  storageStatus: vi.fn(),
  getAssistantPatientFile: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: mocks.requireSession,
  getSessionLiveUser: () => undefined,
}));
vi.mock("@/lib/assistant-patient-file", () => ({
  getAssistantPatientFile: mocks.getAssistantPatientFile,
}));
vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: mocks.canAccessPatient,
  canViewPatientMoney: mocks.canViewPatientMoney,
}));
vi.mock("@/lib/reception-patient-account", () => ({
  readReceptionPatientAccount: mocks.readReceptionPatientAccount,
}));
vi.mock("@/lib/files", () => ({
  putFile: vi.fn(),
  storageStatus: mocks.storageStatus,
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  findUserByUsername: mocks.findUserByUsername,
  getPatient: mocks.getPatient,
  getPatientFile: mocks.getPatientFile,
  updatePatient: mocks.updatePatient,
  recordAudit: mocks.recordAudit,
  getSettings: mocks.getSettings,
  doctorOwnsPatient: mocks.doctorOwnsPatient,
  patientHasVisitToday: mocks.patientHasVisitToday,
  getPool: () => ({ query: mocks.poolQuery }),
  patientStatementSnapshot: mocks.patientStatementSnapshot,
  ledgerBalancesByCurrency: mocks.ledgerBalancesByCurrency,
  listPatientPlannedVisits: mocks.listPatientPlannedVisits,
  listPatientDocuments: mocks.listPatientDocuments,
  recordDocument: vi.fn(),
  validateDocumentAssociations: vi.fn(),
  DocumentAssociationError: class extends Error {},
  deletePatientCascade: vi.fn(),
}));

import { GET as getPatientRoute } from "../app/api/patients/[id]/route";
import { GET as getPatientDocuments } from "../app/api/patients/[id]/documents/route";

const receptionSession: SessionPayload = {
  userId: 55,
  username: "rec-desk-1",
  role: "reception",
  expiresAt: Date.now() + 60_000,
};

function receptionUser(permOverrides: Record<string, unknown> = {}) {
  return {
    id: 55,
    username: "rec-desk-1",
    role: "reception",
    isActive: true,
    permissions: JSON.stringify({
      canViewPatients: true,
      canEditPatient: true,
      canEditPatientName: true,
      canUploadXrays: true,
      canViewAppointments: true,
      canCreateAppointments: true,
      canEditAppointments: true,
      canViewVisits: true,
      canCreateVisits: true,
      canEditVisits: true,
      canViewPlans: true,
      canViewLabOrders: true,
      canViewPatientPayments: true,
      canViewInvoices: true,
      canCollectPayments: true,
      canPrintOwnReceipts: true,
      canCancelMistakenInvoices: false,
      canOperateShift: true,
      ...permOverrides,
    }),
  };
}

const PATIENT_ID = 42;

function setupSummaryPoolQueries() {
  mocks.poolQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM patients p") && sql.includes("patient_portal_accounts")) {
      return {
        rows: [
          {
            id: PATIENT_ID,
            fullName: "أحمد علي سالم",
            patientNumber: "P-0042",
            phone: "777123456",
            gender: "male",
            birthYear: 1992,
            referralSource: "توصية مريض",
            referredBy: "خالد",
            preferredChannel: "whatsapp",
            flags: ["VIP"],
            portalActive: true,
            // Synthetic sensitive columns to verify explicit whitelist stripping
            note: "SECRET_CLINICAL_NOTE",
            medicalAlert: "SECRET_MEDICAL_ALERT",
            photoDocumentId: 901,
          },
        ],
      };
    }
    if (sql.includes("FROM cashier_shifts")) {
      return {
        rows: [{ id: 18, opening_yer: 500000, total_cash_yer: 999999 }],
      };
    }
    if (sql.includes("FROM visits v")) {
      return {
        rows: [
          {
            id: 701,
            status: "waiting",
            chair: 2,
            arrivedAt: "2026-12-24T08:30:00.000Z",
            doctorName: "د. أروى",
            appointmentTime: "09:00",
            appointmentType: "follow_up",
            note: "SECRET_VISIT_CLINICAL_NOTE",
          },
        ],
      };
    }
    if (sql.includes("FROM appointments a")) {
      return {
        rows: [
          {
            id: 801,
            date: "2026-12-25",
            time: "10:00",
            durationMinutes: 30,
            doctorName: "د. أروى",
            appointmentType: "consultation",
            status: "booked",
            patientConfirmedAt: "2026-12-24T07:00:00.000Z",
            totalCount: 5,
            note: "SECRET_APPT_NOTE",
            cancelReason: "SECRET_CANCEL_REASON",
          },
          {
            id: 802,
            date: "2026-12-28",
            time: "11:30",
            durationMinutes: 15,
            doctorName: "د. عقلان",
            appointmentType: "follow_up",
            status: "booked",
            patientConfirmedAt: null,
            totalCount: 5,
          },
        ],
      };
    }
    if (sql.includes("FROM planned_visits v")) {
      return { rows: [{ count: 3 }] };
    }
    if (sql.includes("FROM lab_orders l")) {
      return {
        rows: [
          {
            id: 901,
            labName: "مختبر الابتسامة",
            workType: "تاج زيركون",
            status: "received",
            dueDate: "2026-12-24",
            readyCount: 1,
            openCount: 2,
            // Synthetic clinical/cost fields that must NEVER pass through
            details: "SECRET_LAB_DETAILS",
            toothNumbers: "11,12",
            shade: "A2",
            note: "SECRET_LAB_NOTE",
            costMinor: 45000,
          },
          {
            id: 902,
            labName: "مختبر الدقة",
            workType: "جسر خزف",
            status: "in_progress",
            dueDate: "2026-12-29",
            readyCount: 1,
            openCount: 2,
          },
        ],
      };
    }
    return { rows: [] };
  });
}

function setupMultiCurrencySnapshot() {
  mocks.patientStatementSnapshot.mockResolvedValue({
    ledger: {
      invoices: [
        { id: 11, patientId: PATIENT_ID, status: "open", baseCurrency: "YER" },
        { id: 12, patientId: PATIENT_ID, status: "open", baseCurrency: "SAR" },
        { id: 13, patientId: PATIENT_ID, status: "paid", baseCurrency: "USD" },
      ],
      payments: [{ id: 21, patientId: PATIENT_ID }],
      openings: [],
    },
    plans: [{ id: 31, patientId: PATIENT_ID }],
    planCurrencies: new Map(),
    reception: {
      openings: [],
      due: {
        currencies: [
          { currency: "YER", currentBalanceMinor: 120000, dueNowMinor: 40000, otherRemainingMinor: 80000, sources: [] },
          { currency: "SAR", currentBalanceMinor: 35000, dueNowMinor: 15000, otherRemainingMinor: 20000, sources: [] },
          { currency: "USD", currentBalanceMinor: 2500, dueNowMinor: 0, otherRemainingMinor: 2500, sources: [] },
        ],
      },
    },
  });
  mocks.ledgerBalancesByCurrency.mockReturnValue({
    YER: { dueMinor: 120000, collectedMinor: 80000 },
    SAR: { dueMinor: 35000, collectedMinor: 15000 },
    USD: { dueMinor: 2500, collectedMinor: 10000 },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireSession.mockResolvedValue(receptionSession);
  mocks.findUserByUsername.mockResolvedValue(receptionUser());
  mocks.canAccessPatient.mockResolvedValue(true);
  mocks.canViewPatientMoney.mockResolvedValue(true);
  mocks.doctorOwnsPatient.mockResolvedValue(true);
  mocks.patientHasVisitToday.mockResolvedValue(true);
  mocks.storageStatus.mockResolvedValue({ ready: true });
  setupSummaryPoolQueries();
  setupMultiCurrencySnapshot();
});

describe("Concept 1 reception-summary projection", () => {
  it("performs 1 live user lookup, returns independent YER/SAR/USD balances, uses sargable visit date range, and strips all clinical/cost fields", async () => {
    const res = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    // Exactly ONE live user lookup for the entire summary request
    expect(mocks.findUserByUsername).toHaveBeenCalledTimes(1);
    expect(mocks.findUserByUsername).toHaveBeenCalledWith("rec-desk-1");

    const body = await res.json();
    const rawJson = JSON.stringify(body);

    // Patient administrative fields + portalActive, NO clinical fields
    expect(body.patient).toEqual({
      id: PATIENT_ID,
      fullName: "أحمد علي سالم",
      patientNumber: "P-0042",
      phone: "777123456",
      gender: "male",
      birthYear: 1992,
      referralSource: "توصية مريض",
      referredBy: "خالد",
      preferredChannel: "whatsapp",
      flags: ["VIP"],
      portalActive: true,
    });
    expect(rawJson).not.toContain("SECRET_CLINICAL_NOTE");
    expect(rawJson).not.toContain("SECRET_MEDICAL_ALERT");
    expect(rawJson).not.toContain("photoDocumentId");

    // Shift status only — NO cash drawer totals
    expect(body.shift).toEqual({ open: true, shiftId: 18 });
    expect(rawJson).not.toContain("500000");
    expect(rawJson).not.toContain("999999");

    // Open visit present and queried with sargable range predicate (onClinicDaySql)
    expect(body.openVisit).toEqual({
      id: 701,
      status: "waiting",
      chair: 2,
      arrivedAt: "2026-12-24T08:30:00.000Z",
      doctorName: "د. أروى",
      appointmentTime: "09:00",
      appointmentType: "follow_up",
    });
    expect(rawJson).not.toContain("SECRET_VISIT_CLINICAL_NOTE");
    const visitSql = mocks.poolQuery.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("FROM visits v"),
    )?.[0] as string;
    expect(visitSql).toContain("v.arrived_at >=");
    expect(visitSql).toContain("v.arrived_at <");

    // Upcoming appointments (stripped of note & cancelReason) + counts
    expect(body.upcomingAppointments).toHaveLength(2);
    expect(body.upcomingAppointments[0]).toEqual({
      id: 801,
      date: "2026-12-25",
      time: "10:00",
      durationMinutes: 30,
      doctorName: "د. أروى",
      appointmentType: "consultation",
      status: "booked",
      patientConfirmedAt: "2026-12-24T07:00:00.000Z",
    });
    expect(body.upcomingAppointmentsCount).toBe(5);
    expect(body.plannedVisitsCount).toBe(3);
    expect(rawJson).not.toContain("SECRET_APPT_NOTE");
    expect(rawJson).not.toContain("SECRET_CANCEL_REASON");

    // Independent YER / SAR / USD balances — NEVER summed
    expect(body.accountSummary).toEqual({
      balances: [
        { currency: "YER", dueMinor: 120000, paidMinor: 80000, scheduledDueMinor: 40000, otherMinor: 80000 },
        { currency: "SAR", dueMinor: 35000, paidMinor: 15000, scheduledDueMinor: 15000, otherMinor: 20000 },
        { currency: "USD", dueMinor: 2500, paidMinor: 10000, scheduledDueMinor: 0, otherMinor: 2500 },
      ],
      openInvoicesCount: 2,
      canCollect: true,
      canPrintOwnReceipts: true,
      canCancelMistakenInvoices: false,
    });
    expect(body.accountSummary).not.toHaveProperty("totalMinor");
    expect(body.accountSummary).not.toHaveProperty("combinedDueMinor");

    // Lab logistics ONLY — NO details, toothNumbers, shade, note, or costs
    expect(body.labSummary).toEqual({
      readyCount: 1,
      openCount: 2,
      items: [
        { id: 901, labName: "مختبر الابتسامة", workType: "تاج زيركون", status: "received", dueDate: "2026-12-24" },
        { id: 902, labName: "مختبر الدقة", workType: "جسر خزف", status: "in_progress", dueDate: "2026-12-29" },
      ],
    });
    expect(rawJson).not.toContain("SECRET_LAB_DETAILS");
    expect(rawJson).not.toContain("SECRET_LAB_NOTE");
    expect(rawJson).not.toContain("toothNumbers");
    expect(rawJson).not.toContain("45000");

    // Documents upload-only separation
    expect(body.documentsAccess).toEqual({ canUpload: true, canView: false });
    expect(mocks.listPatientDocuments).not.toHaveBeenCalled();
  });

  it("omits unauthorized slices and skips their DB queries when permissions are revoked", async () => {
    mocks.findUserByUsername.mockResolvedValue(
      receptionUser({
        canOperateShift: false,
        canCollectPayments: false,
        canViewVisits: false,
        canCreateVisits: false,
        canViewAppointments: false,
        canViewPatientPayments: false,
        canViewLabOrders: false,
        canUploadXrays: false,
      }),
    );

    const res = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patient.id).toBe(PATIENT_ID);
    expect(body.shift).toBeUndefined();
    expect(body.openVisit).toBeUndefined();
    expect(body.upcomingAppointments).toBeUndefined();
    expect(body.upcomingAppointmentsCount).toBeUndefined();
    expect(body.plannedVisitsCount).toBeUndefined();
    expect(body.accountSummary).toBeUndefined();
    expect(body.labSummary).toBeUndefined();
    expect(body.documentsAccess).toEqual({ canUpload: false, canView: false });

    // Only the patient query should have run on pool.query
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
    expect(mocks.patientStatementSnapshot).not.toHaveBeenCalled();
  });

  it("returns 403 when canViewPatients is revoked or reception user is inactive", async () => {
    mocks.findUserByUsername.mockResolvedValueOnce(receptionUser({ canViewPatients: false }));
    const revoked = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );
    expect(revoked.status).toBe(403);
    expect(mocks.poolQuery).not.toHaveBeenCalled();

    mocks.findUserByUsername.mockResolvedValueOnce({ ...receptionUser(), isActive: false });
    const inactive = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );
    expect(inactive.status).toBe(403);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it.each(["admin", "doctor", "assistant", "cashier", "accountant"])(
    "denies non-reception role %s on projection=reception-summary with 403",
    async (role) => {
      mocks.requireSession.mockResolvedValue({
        userId: 9,
        username: `user-${role}`,
        role,
        expiresAt: Date.now() + 60_000,
      });
      const res = await getPatientRoute(
        new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary`),
        { params: Promise.resolve({ id: String(PATIENT_ID) }) },
      );
      expect(res.status).toBe(403);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(mocks.poolQuery).not.toHaveBeenCalled();
    },
  );

  it("rejects extra query params on projection=reception-summary with 400", async () => {
    const res = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary&extra=1`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("keeps document viewing hard-blocked (403) for reception even when canUploadXrays is true", async () => {
    const summaryRes = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-summary`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );
    expect(summaryRes.status).toBe(200);
    const summary = await summaryRes.json();
    expect(summary.documentsAccess).toEqual({ canUpload: true, canView: false });

    const docsRes = await getPatientDocuments(
      new Request(`http://localhost/api/patients/${PATIENT_ID}/documents`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );
    expect(docsRes.status).toBe(403);
    expect(docsRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.listPatientDocuments).not.toHaveBeenCalled();
  });
});

describe("Concept 1 ReceptionWorkspace UI & owner moduleVisibility guardrails", () => {
  it("preserves backward-compatible reception-booking projection", async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ openVisitId: null }] });
    mocks.listPatientPlannedVisits.mockResolvedValueOnce([]);

    const res = await getPatientRoute(
      new Request(`http://localhost/api/patients/${PATIENT_ID}?projection=reception-booking`),
      { params: Promise.resolve({ id: String(PATIENT_ID) }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ id: PATIENT_ID, openVisitId: null, plannedVisits: [] });
  });

  it("uses direct static imports (no next/dynamic perf splits) and reflects owner moduleVisibility across tabs, buttons, and direct links", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(process.cwd(), "app/patients/[id]/ReceptionWorkspace.tsx"), "utf8");
    expect(src).not.toContain('from "next/dynamic"');
    expect(src).toContain('import { PatientLedger } from "@/components/PatientLedger"');
    expect(src).toContain('import { TodayVisitTab } from "@/components/patient/TodayVisitTab"');
    expect(src).toContain('isModuleVisibleInNav("patients", navCtx)');
    expect(src).toContain('isModuleVisibleInNav("today", navCtx)');
    expect(src).toContain('isModuleVisibleInNav("finance", navCtx)');
    expect(src).toContain('isModuleVisibleInNav("appointments", navCtx)');
    expect(src).toContain('isModuleVisibleInNav("lab", navCtx)');
    expect(src).toContain('isModuleVisibleInNav("ortho", navCtx)');
    expect(src).toContain("activeTabHiddenByOwner");
    expect(src).toContain('data-testid="reception-tab-module-hidden"');
  });

  it("invalidates both detailed account paths after upper-account writes without remounting the ledger", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const ws = readFileSync(resolve(process.cwd(), "app/patients/[id]/ReceptionWorkspace.tsx"), "utf8");
    const ledger = readFileSync(resolve(process.cwd(), "components/PatientLedger.tsx"), "utf8");
    expect(ws).toContain("const ledgerReadVersion = ledgerVersion + externalLedgerVersion;");
    expect(ws).toContain("setExternalLedgerVersion((value) => value + 1);");
    expect(ws.match(/bookingVersion=\{ledgerReadVersion\}/g)).toHaveLength(2);
    expect(ws.match(/onClinicalChange=\{refreshSummary\}/g)).toHaveLength(2);
    expect(ledger).toContain("refreshKey={bookingVersion ?? patientId}");
    expect(ledger).toContain("key={scope} bookingVersion={bookingVersion}");
  });

  it("never lets ?checkoutVisit= bypass owner moduleVisibility for today or finance", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(process.cwd(), "app/patients/[id]/ReceptionWorkspace.tsx"), "utf8");
    // Removed all checkout === null / checkout !== null bypasses on today visibility & hidden/revoked gates
    expect(src).not.toContain('activeTab === "today" && !showTodayModule && checkout === null');
    expect(src).not.toContain('activeTab === "today" && !canViewTodayTab && checkout === null');
    expect(src).not.toContain("(canViewTodayTab && showTodayModule) || checkout !== null");
    expect(src).toContain("visible: canViewTodayTab && showTodayModule");
    expect(src).toContain("!todayHiddenByOwner");
    expect(src).toContain("!financeHiddenByOwner");
    expect(src).toContain("canCollect={liveCanCollectFromSummary && showFinanceModule}");
  });

  it("gates QuickAppointmentModal on appointments moduleVisibility and live permissions across ReceptionWorkspace, AppShell, and GlobalSearchModal", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const ws = readFileSync(resolve(process.cwd(), "app/patients/[id]/ReceptionWorkspace.tsx"), "utf8");
    const shell = readFileSync(resolve(process.cwd(), "components/AppShell.tsx"), "utf8");
    const search = readFileSync(resolve(process.cwd(), "components/GlobalSearchModal.tsx"), "utf8");
    const modal = readFileSync(resolve(process.cwd(), "components/QuickAppointmentModal.tsx"), "utf8");

    expect(ws).toContain("const canUseBookingModal = perms.canCreateAppointments && showAppointmentsModule;");
    expect(ws).toContain('data-testid={\n            modalAccessNotice.kind === "booking"\n              ? "reception-booking-access-closed"');
    expect(ws).toContain("bookingModalOpen && (canUseBookingModal || bookingModalPending)");
    expect(ws).toContain("accessBlocked={!canUseBookingModal}");
    expect(shell).toContain("if (!canQuickAppointment && appointmentModalOpen && !appointmentModalPending)");
    expect(shell).toContain("onOpenNewAppointment={canQuickAppointment ? () => setAppointmentModalOpen(true) : undefined}");
    expect(shell).toContain("isOpen={appointmentModalOpen && (canQuickAppointment || appointmentModalPending)}");
    expect(search).toContain("...(onOpenNewAppointment");
    expect(modal).toContain("if (accessBlocked)");
  });

  it("gates CollectPaymentModal on finance moduleVisibility and live permissions while preserving in-flight payment safety", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const ws = readFileSync(resolve(process.cwd(), "app/patients/[id]/ReceptionWorkspace.tsx"), "utf8");
    const modal = readFileSync(resolve(process.cwd(), "components/CollectPaymentModal.tsx"), "utf8");
    const todayTab = readFileSync(resolve(process.cwd(), "components/patient/TodayVisitTab.tsx"), "utf8");

    expect(ws).toContain("const canUseCollectModal = liveCanCollectFromSummary && showFinanceModule && !isCheckoutMode;");
    expect(ws).toContain("collectModal.open && (canUseCollectModal || collectModalPending)");
    expect(ws).toContain("holdTabForInFlightPayment");
    expect(ws).toContain("reception-collection-access-closed");
    expect(ws).toContain("reception-inflight-payment-confirmed");
    expect(ws).toContain("canCollect={canUseCollectModal}");
    expect(modal).toContain("hasPendingSubmission = busy || money.attempt?.phase === \"sending\"");
    expect(modal).toContain("if (accessBlocked && !retry)");
    expect(modal).toContain("confirmedKeyRef");
    expect(todayTab).toContain("preserveCheckoutOwner");
    expect(todayTab).toContain("isOpen={(canCollect || collectPending) && collectOpen");
  });
});
