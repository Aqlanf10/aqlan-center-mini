import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, sessionCredentialVersion } from "../lib/auth";
import { sanitizeDetails } from "../lib/audit";
import type { Appointment } from "../lib/schedule";
import type { DbClient, StaffUser } from "../lib/db";

process.env.SESSION_SECRET ??= "perf-queries-and-idempotency-test-secret-0123456789abcdef";

interface StoredAuditRow {
  id: number;
  action: string;
  entity: string | null;
  entity_id: string | null;
  details: Record<string, unknown> | null;
}

const state = vi.hoisted(() => ({
  authHeader: "" as string,
  cookieToken: "" as string,
  appointments: [] as Appointment[],
  auditRows: [] as StoredAuditRow[],
  advisoryLocks: [] as string[],
  nextApptId: 100,
  nextAuditId: 1,
}));

const dbMocks = vi.hoisted(() => ({
  findUserByUsername: vi.fn(),
  countBookingRequests: vi.fn(),
  listBookingRequests: vi.fn(),
  unreadAndUrgentMessageCounts: vi.fn(),
  unreadMessageCount: vi.fn(),
  urgentUnreadMessageCount: vi.fn(),
  staffConversationList: vi.fn(),
  broadcastMessages: vi.fn(),
  markConversationRead: vi.fn(),
  labCounts: vi.fn(),
  listLabOrders: vi.fn(),
  listLabNames: vi.fn(),
  listLabServices: vi.fn(),
  listTodayVisits: vi.fn(),
  listAppointmentsByDate: vi.fn(),
  findPatientBookedAppointmentOnDate: vi.fn(),
  getSettings: vi.fn(),
  getPatient: vi.fn(),
  updatePatient: vi.fn(),
  createIntakeForm: vi.fn(),
  addVisit: vi.fn(),
  arriveAppointment: vi.fn(),
  recordAudit: vi.fn(),
  insertAppointmentOnClient: vi.fn(),
  getAppointmentOnClient: vi.fn(),
  insertAuditRow: vi.fn(),
  writeAppointmentInDay: vi.fn(),
  labWorkForPatients: vi.fn(),
  doctorOwnedPatientIds: vi.fn(),
  getAppointment: vi.fn(),
  lockAppointmentServiceForBooking: vi.fn(),
  moveAppointmentOnClient: vi.fn(),
  writeAppointmentAcrossDays: vi.fn(),
}));

const portalMocks = vi.hoisted(() => ({
  requirePortalSession: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(state.authHeader ? { authorization: state.authHeader } : {}),
  cookies: async () => ({
    get: (name: string) => (name === "aqlan_session" && state.cookieToken ? { value: state.cookieToken } : undefined),
  }),
}));

vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: vi.fn().mockResolvedValue({
    isVerifiedOwner: false,
    boundOwnerUserId: null,
  }),
}));

vi.mock("@/lib/portal-server", () => ({
  requirePortalSession: portalMocks.requirePortalSession,
}));

vi.mock("@/lib/security-rate-limit", () => ({
  consumeSecurityLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
}));

vi.mock("@/lib/appointment-doctor", () => ({
  APPOINTMENT_DOCTOR_UNAVAILABLE_MESSAGE: "الطبيب غير متاح",
  lockBookableAppointmentDoctor: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/capacity-context", () => ({
  loadCapacityContext: vi.fn().mockResolvedValue({
    shifts: [{ start: "08:00", end: "22:00" }],
    chairs: 3,
    nearCapacityPercent: 80,
    emergencyReserveMinutes: 0,
    newPatientDailyLimit: 0,
  }),
  resolveService: vi.fn().mockResolvedValue(null),
  prepareCapacityEvaluator: vi.fn().mockResolvedValue(() => ({
    state: "AVAILABLE",
    occupiedChairs: 0,
    chairs: 3,
    dayPercent: 10,
    outsideHours: false,
    message: "متاح",
    reasons: [],
  })),
}));

vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  ActiveVisitExists: class ActiveVisitExists extends Error {
    constructor(readonly visitId: number, readonly status: string) {
      super("active visit exists");
    }
  },
  ...dbMocks,
}));

import { requireSession, getSessionLiveUser } from "../lib/session";
import { hasLiveReceptionPermission } from "../lib/reception-permissions-server";
import { GET as getBookingRequests } from "../app/api/booking-requests/route";
import { POST as postAppointment } from "../app/api/appointments/route";
import { GET as getMessages } from "../app/api/messages/route";
import { GET as getLab } from "../app/api/lab/route";
import { POST as postCheckin } from "../app/api/checkin/route";

const PASSWORD_HASH = "scrypt$test-salt$test-hash";

function makeStaffUser(
  overrides: Partial<Omit<StaffUser, "permissions">> & { permissions?: Record<string, unknown> } = {},
): StaffUser {
  const { permissions, ...rest } = overrides;
  return {
    id: 42,
    username: "rec_perf",
    displayName: "موظفة الاستقبال",
    passwordHash: PASSWORD_HASH,
    role: "reception",
    isActive: true,
    partyId: null,
    specialty: null,
    branch: null,
    permissions: {
      canViewAppointments: true,
      canCreateAppointments: true,
      canViewLabOrders: true,
      canViewPatients: true,
      ...(permissions ?? {}),
    },
    commissionConfig: undefined,
    createdAt: new Date("2026-01-01T00:00:00Z").toISOString(),
    ...rest,
  } as unknown as StaffUser;
}

function setSignedSessionFor(user: StaffUser) {
  state.authHeader = `Bearer ${createSessionToken({
    userId: user.id,
    username: user.username,
    role: user.role,
    partyId: user.partyId ?? null,
    expiresAt: Date.now() + 60_000,
    credentialVersion: sessionCredentialVersion(user.passwordHash),
  })}`;
  state.cookieToken = "";
}

function createTransactionalClient(): DbClient {
  return {
    query: vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes("pg_advisory_xact_lock")) {
        state.advisoryLocks.push(String(values[0] ?? ""));
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM audit_log") && sql.includes("details->>'idempotencyKey'")) {
        const key = String(values[0] ?? "");
        const matched = state.auditRows.find(
          (row) =>
            row.entity === "appointment" &&
            row.action === "appointment.create" &&
            row.details?.idempotencyKey === key,
        );
        return {
          rows: matched
            ? [
                {
                  entity_id: matched.entity_id,
                  request_digest:
                    typeof matched.details?.requestDigest === "string"
                      ? matched.details.requestDigest
                      : null,
                },
              ]
            : [],
          rowCount: matched ? 1 : 0,
        };
      }
      return { rows: [], rowCount: 0 };
    }),
  } as unknown as DbClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.authHeader = "";
  state.cookieToken = "";
  state.appointments = [];
  state.auditRows = [];
  state.advisoryLocks = [];
  state.nextApptId = 100;
  state.nextAuditId = 1;

  const defaultReception = makeStaffUser();
  setSignedSessionFor(defaultReception);
  dbMocks.findUserByUsername.mockResolvedValue(defaultReception);
  dbMocks.countBookingRequests.mockResolvedValue(7);
  dbMocks.listBookingRequests.mockResolvedValue([]);
  dbMocks.unreadAndUrgentMessageCounts.mockResolvedValue({ unread: 5, urgent: 2 });
  dbMocks.staffConversationList.mockResolvedValue({ staff: [], patients: [], broadcast: { unread: 0 } });
  dbMocks.broadcastMessages.mockResolvedValue([]);
  dbMocks.markConversationRead.mockResolvedValue(undefined);
  dbMocks.labCounts.mockResolvedValue({ outstanding: 3, late: 1, dueToday: 1, waitingFitting: 1 });
  dbMocks.listLabOrders.mockResolvedValue([]);
  dbMocks.listLabNames.mockResolvedValue([]);
  dbMocks.listLabServices.mockResolvedValue([]);
  dbMocks.recordAudit.mockResolvedValue(undefined);

  dbMocks.insertAppointmentOnClient.mockImplementation(async (_client, input) => {
    const appt: Appointment = {
      id: state.nextApptId++,
      patientId: input.patientId,
      patientName: `مريض #${input.patientId}`,
      patientPhone: null,
      scheduledDate: input.date,
      scheduledTime: input.time,
      durationMinutes: input.durationMinutes,
      appointmentType: input.appointmentType ?? null,
      note: input.note ?? null,
      status: "booked",
      doctorId: input.doctorId ?? null,
      serviceId: input.serviceId ?? null,
    };
    state.appointments.push(appt);
    return appt;
  });

  dbMocks.getAppointmentOnClient.mockImplementation(async (_client, id: number) => {
    return state.appointments.find((a) => a.id === id) ?? null;
  });

  dbMocks.insertAuditRow.mockImplementation(async (_client, input) => {
    // Run the real sanitizeDetails() to verify idempotency metadata is never stripped.
    state.auditRows.push({
      id: state.nextAuditId++,
      action: input.action,
      entity: input.entity ?? null,
      entity_id: input.entityId == null ? null : String(input.entityId),
      details: sanitizeDetails(input.details),
    });
  });

  dbMocks.writeAppointmentInDay.mockImplementation(async ({ date, beforeLocks, judge, commit }) => {
    const client = createTransactionalClient();
    await beforeLocks?.(client);
    const sameDay = state.appointments.filter((a) => a.scheduledDate === date);
    const verdict = await judge(sameDay, client);
    if (!verdict.ok) {
      return { ok: false as const, conflict: verdict.conflict };
    }
    const value = await commit(client);
    return { ok: true as const, value };
  });
});

describe("1. Request-scoped WeakMap live user memoization", () => {
  it("avoids repeated findUserByUsername calls within one request session object while reading fresh on a new session or explicit tx client", async () => {
    const activeUser = makeStaffUser({
      permissions: { canViewPatients: true, canCreateAppointments: true, canViewAppointments: true },
    });
    setSignedSessionFor(activeUser);
    dbMocks.findUserByUsername.mockResolvedValue(activeUser);

    // Request 1: requireSession() performs 1 DB lookup and attaches live user to WeakMap
    const session1 = await requireSession();
    expect(session1).not.toBeNull();
    expect(getSessionLiveUser(session1)).toEqual(activeUser);
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(1);

    // Multiple live permission checks on the same request session reuse WeakMap (0 extra DB lookups)
    expect(await hasLiveReceptionPermission(session1, "canViewPatients")).toBe(true);
    expect(await hasLiveReceptionPermission(session1, "canCreateAppointments")).toBe(true);
    expect(await hasLiveReceptionPermission(session1, "canViewAppointments")).toBe(true);
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(1);

    // Explicit transactional client ALWAYS bypasses WeakMap to acquire fresh row lock
    const txClient = createTransactionalClient();
    const revokedUser = makeStaffUser({
      permissions: { canViewPatients: false, canCreateAppointments: false },
    });
    dbMocks.findUserByUsername.mockResolvedValueOnce(revokedUser);
    expect(await hasLiveReceptionPermission(session1, "canViewPatients", txClient)).toBe(false);
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(2);
    expect(dbMocks.findUserByUsername).toHaveBeenLastCalledWith(activeUser.username, txClient);

    // Request 2: a fresh requireSession() produces a new session object and immediately sees revocation
    dbMocks.findUserByUsername.mockResolvedValueOnce(revokedUser);
    const session2 = await requireSession();
    expect(session2).not.toBeNull();
    expect(session2).not.toBe(session1);
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(3);
    expect(await hasLiveReceptionPermission(session2, "canViewPatients")).toBe(false);
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(3);
  });
});

describe("2. Lightweight GET /api/booking-requests?status=new&countOnly=1 & no-store headers", () => {
  it("returns { count } with private, no-store and skips listBookingRequests when countOnly=1", async () => {
    const res = await getBookingRequests(
      new Request("http://test.invalid/api/booking-requests?status=new&countOnly=1"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ count: 7 });
    expect(dbMocks.countBookingRequests).toHaveBeenCalledExactlyOnceWith("new");
    expect(dbMocks.listBookingRequests).not.toHaveBeenCalled();
    // Request-scoped WeakMap ensures only 1 findUserByUsername call across requireSession + hasLiveReceptionPermission
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(1);
  });

  it("also returns private, no-store on regular GET /api/booking-requests", async () => {
    const res = await getBookingRequests(
      new Request("http://test.invalid/api/booking-requests?status=new"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(dbMocks.listBookingRequests).toHaveBeenCalledExactlyOnceWith("new");
    expect(dbMocks.countBookingRequests).not.toHaveBeenCalled();
  });
});

describe("3. Durable appointment booking idempotency on network drop + retry", () => {
  const payload = {
    patientId: 12,
    date: "2026-12-26",
    time: "10:00",
    doctorId: 3,
    durationMinutes: 30,
    appointmentType: "consultation",
  };

  const makePost = (body: Record<string, unknown>, idempotencyKey?: string) =>
    new Request("http://test.invalid/api/appointments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    });

  it("replays identical Idempotency-Key + identical body with HTTP 200 and idempotentReplay=true without creating duplicate rows", async () => {
    const key = "appt:retry-safe-key-001";

    // First attempt: creates appointment (201) + atomic audit_log row under advisory lock
    const first = await postAppointment(makePost(payload, key));
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody.id).toBe(100);
    expect(state.appointments).toHaveLength(1);
    expect(state.advisoryLocks).toEqual([key]);
    expect(state.auditRows).toHaveLength(1);
    expect(state.auditRows[0].details?.idempotencyKey).toBe(key);
    expect(typeof state.auditRows[0].details?.requestDigest).toBe("string");

    // Second attempt (network drop retry): identical Idempotency-Key + identical body -> HTTP 200 replay, ZERO duplicates!
    const replay = await postAppointment(makePost(payload, key));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("cache-control")).toBe("private, no-store");
    const replayBody = await replay.json();
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.appointment.id).toBe(100);
    expect(replayBody.id).toBe(100);
    expect(state.appointments).toHaveLength(1);
    expect(dbMocks.insertAppointmentOnClient).toHaveBeenCalledTimes(1);
  });

  it("returns 409 Conflict when the same Idempotency-Key is reused with a different booking payload", async () => {
    const key = "appt:conflict-key-002";

    const first = await postAppointment(makePost(payload, key));
    expect(first.status).toBe(201);
    expect(state.appointments).toHaveLength(1);

    const conflict = await postAppointment(
      makePost({ ...payload, time: "11:00" }, key),
    );
    expect(conflict.status).toBe(409);
    const conflictBody = await conflict.json();
    expect(conflictBody.code).toBe("idempotency_conflict");
    expect(conflictBody.message).toContain("مفتاح منع التكرار مستخدم لطلب حجز مختلف");
    expect(state.appointments).toHaveLength(1);
    expect(dbMocks.insertAppointmentOnClient).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed Idempotency-Key headers with HTTP 400", async () => {
    const res = await postAppointment(makePost(payload, "bad key!@#"));
    expect(res.status).toBe(400);
    expect(dbMocks.writeAppointmentInDay).not.toHaveBeenCalled();
  });
});

describe("4. Messages, Lab & Checkin hot-path query and no-store verifications", () => {
  it("GET /api/messages?unread=1 uses single-query unreadAndUrgentMessageCounts and reuses WeakMap live user", async () => {
    const res = await getMessages(new Request("http://test.invalid/api/messages?unread=1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.unread).toBe(5);
    expect(body.urgent).toBe(2);
    expect(body.sessionAccess?.username).toBe("rec_perf");
    expect(dbMocks.unreadAndUrgentMessageCounts).toHaveBeenCalledExactlyOnceWith(42);
    expect(dbMocks.unreadMessageCount).not.toHaveBeenCalled();
    expect(dbMocks.urgentUnreadMessageCount).not.toHaveBeenCalled();
    // 1x from requireSession(), 0x duplicate lookup in /api/messages
    expect(dbMocks.findUserByUsername).toHaveBeenCalledTimes(1);

    const convRes = await getMessages(new Request("http://test.invalid/api/messages?conversations=1"));
    expect(convRes.status).toBe(200);
    expect(convRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("GET /api/lab returns private, no-store on summary and full responses", async () => {
    const summaryRes = await getLab(new Request("http://test.invalid/api/lab?summary=1"));
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.headers.get("cache-control")).toBe("private, no-store");

    const listRes = await getLab(new Request("http://test.invalid/api/lab"));
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("POST /api/checkin avoids redundant listTodayVisits and full-clinic listAppointmentsByDate calls", async () => {
    portalMocks.requirePortalSession.mockResolvedValue({ patientId: 77, preview: false });
    dbMocks.getSettings.mockResolvedValue({ "display.privacy_mode": "first_initial" });
    dbMocks.listTodayVisits.mockResolvedValue([]);
    dbMocks.getPatient.mockResolvedValue({
      id: 77,
      patientNumber: "P-077",
      fullName: "أحمد علي",
      phone: "770000001",
      medicalAlert: null,
    });
    dbMocks.findPatientBookedAppointmentOnDate.mockResolvedValue(null);
    dbMocks.createIntakeForm.mockResolvedValue(undefined);
    dbMocks.addVisit.mockResolvedValue({
      id: 501,
      patientId: 77,
      patientName: "أحمد علي",
      status: "waiting",
      chair: null,
      arrivedAt: new Date().toISOString(),
      calledAt: null,
    });

    const res = await postCheckin(
      new Request("http://test.invalid/api/checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: "770000001",
          fullName: "أحمد علي",
          complaintId: "emergency_pain",
          complaintNote: "ألم في الضرس",
          conditions: [],
        }),
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(dbMocks.listTodayVisits).toHaveBeenCalledTimes(1);
    expect(dbMocks.findPatientBookedAppointmentOnDate).toHaveBeenCalledTimes(1);
    expect(dbMocks.listAppointmentsByDate).not.toHaveBeenCalled();
  });
});
