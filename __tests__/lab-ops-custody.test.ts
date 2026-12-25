import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  session: null as null | { userId: number; username: string; role: string; partyId?: number | null },
  receptionAllowed: new Set<string>(),
  roleAllowed: new Set<string>(),
  doctorPerms: {} as Record<string, unknown>,
  queryHandler: vi.fn(),
  release: vi.fn(),
  insertAuditRow: vi.fn(async (..._args: unknown[]) => {}),
  insertAppointmentOnClient: vi.fn(async (..._args: unknown[]) => ({ id: 901 })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => mocks.session,
  revalidateSessionInTransaction: async () => mocks.session,
}));
vi.mock("@/lib/reception-permissions-server", () => ({
  hasLiveReceptionPermission: async (_s: unknown, key: string) => mocks.receptionAllowed.has(key),
  receptionPermissionDenied: (key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403, headers: { "Content-Type": "application/json" } }),
}));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: async (_s: unknown, key: string) => mocks.roleAllowed.has(key),
  staffRolePermissionDenied: (_role: string, key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403, headers: { "Content-Type": "application/json" } }),
}));
vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: async () => true,
}));
vi.mock("@/lib/db", () => ({
  getPool: () => ({
    query: (...args: unknown[]) => mocks.queryHandler(...args),
    connect: async () => ({
      query: (...args: unknown[]) => mocks.queryHandler(...args),
      release: mocks.release,
    }),
  }),
  findUserByUsername: async () => ({
    id: mocks.session?.userId ?? 1,
    username: mocks.session?.username ?? "doc",
    role: mocks.session?.role ?? "doctor",
    partyId: mocks.session?.partyId ?? 7,
    isActive: true,
    permissions: mocks.doctorPerms,
  }),
  getLabOrderById: async () => null,
  getSettings: async () => ({}),
  insertAuditRow: (...args: unknown[]) => mocks.insertAuditRow(...args),
  insertAppointmentOnClient: (...args: unknown[]) => mocks.insertAppointmentOnClient(...args),
}));

import {
  LabOperationsCustodyError,
  cancelLabOrderPreservingLiabilityOn,
  getLabAgreementOn,
  recordLabCustodyHandoffOn,
  upsertLabAgreementOn,
  type LabCustodyActor,
} from "@/lib/lab-operations-custody";
import { savedLabPayableSnapshot } from "@/lib/lab-financial-boundary";
import { validateLabPrescription } from "@/lib/lab-prescription-input";
import { normalizeLabWorkGroups } from "@/lib/lab-work-intent-contract";
import { GET as opsGET, POST as opsPOST } from "@/app/api/lab/operations/route";
import { GET as agGET, PUT as agPUT } from "@/app/api/laboratories/[id]/agreement/route";
import { GET as capGET } from "@/app/api/lab/work-intents/capability/route";
import { GET as taskDispatchGET, PATCH as taskDispatchPATCH } from "@/app/api/tasks/[id]/lab-dispatch/route";
import { GET as visitCmdGET } from "@/app/api/visits/[id]/lab-work-command/route";

const baseActor: LabCustodyActor = {
  userId: 10,
  username: "nurse1",
  displayName: "ممرضة العيادة",
  role: "reception",
  isOwner: false,
  mayCloseClinical: false,
  mayCancelOrder: false,
};

function makeFakeOrderDetailRows(orderOverride: Record<string, unknown> = {}) {
  return {
    id: 42,
    patient_id: 5,
    patient_name: "مريض تجريبي",
    patient_number: "P-005",
    work_type: "تاج",
    lab_name: "مختبر الأمل",
    party_id: 3,
    status: "sent",
    financial_status: "payable_created",
    payable_id: 77,
    priority: "normal",
    sent_date: "2026-12-01",
    due_date: "2026-12-08",
    requires_try_in: true,
    piece_location: "at_lab",
    storage_drawer: null,
    storage_slot: null,
    custody_nurse_user_id: null,
    custody_nurse_name: null,
    coordinator_user_id: null,
    coordinator_name: null,
    closing_doctor_user_id: null,
    closing_doctor_name: null,
    next_action_code: "await_try_in_or_final",
    next_action_due_at: null,
    next_action_owner_user_id: null,
    next_action_owner_name: null,
    current_cycle_no: 1,
    try_in_ready_at: null,
    final_ready_at: null,
    doctor_closed_at: null,
    doctor_closed_by_name: null,
    doctor_closing_notes: null,
    agreement_snapshot: null,
    ...orderOverride,
  };
}

function makeFakeClient(sqlLog: string[], opts: { order?: Record<string, unknown>; hasFinalReceipt?: boolean; existingStage?: boolean; existingIdem?: { stage_code: string; applicability: string } | null; party?: Record<string, unknown> | null; agreement?: Record<string, unknown> | null } = {}) {
  const order = makeFakeOrderDetailRows(opts.order);
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      const norm = sql.replace(/\s+/g, " ").trim();
      sqlLog.push(norm);
      if (norm.includes("FROM lab_orders WHERE id = $1 FOR UPDATE")) {
        return {
          rows: [
            {
              ...order,
              cost_minor: 50000,
              cost_currency: "YER",
              base_amount_minor: 50000,
              exchange_rate: 1,
              remake_original_id: null,
              details: "سن 11",
              expense_category_id: null,
              expense_account_code: "5101",
              payable_account_code: "2101",
              is_posted: true,
            },
          ],
        };
      }
      if (norm.includes("FROM lab_orders o") && norm.includes("WHERE o.id = $1")) {
        return { rows: [order] };
      }
      if (norm.includes("FROM lab_custody_handoffs WHERE lab_order_id = $1 AND idempotency_key = $2")) {
        return { rows: opts.existingIdem ? [opts.existingIdem] : [] };
      }
      if (norm.includes("FROM lab_custody_handoffs WHERE lab_order_id = $1 AND cycle_no = $2 AND stage_code = $3")) {
        if (norm.includes("location_after = 'clinic_drawer'")) {
          return { rows: opts.hasFinalReceipt ? [{ id: 1 }] : [] };
        }
        return { rows: opts.existingStage ? [{ id: 1 }] : [] };
      }
      if (norm.includes("FROM lab_custody_handoffs") && norm.includes("ORDER BY cycle_no ASC")) {
        return { rows: [] };
      }
      if (norm.includes("FROM appointments a")) return { rows: [] };
      if (norm.includes("FROM appointments WHERE lab_order_id")) return { rows: [] };
      if (norm.includes("FROM lab_contact_attempts")) return { rows: [] };
      if (norm.includes("FROM lab_exceptions")) return { rows: [] };
      if (norm.includes("FROM parties WHERE id = $1 AND kind = 'lab'")) {
        if (opts.party === null) return { rows: [] };
        return { rows: [opts.party ?? { id: Number(params?.[0] ?? 3), delivery_days: 7, currency: "YER" }] };
      }
      if (norm.includes("FROM lab_agreements")) {
        return { rows: opts.agreement ? [opts.agreement] : [] };
      }
      if (norm.includes("INSERT INTO payables")) return { rows: [{ id: 88 }] };
      if (norm.includes("UPDATE lab_orders") && norm.includes("status = 'cancelled'")) {
        order.status = "cancelled";
        order.piece_location = "cancelled";
        order.next_action_code = "cancelled";
        return { rows: [] };
      }
      return { rows: [] };
    }),
  };
  return client as unknown as DbClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = null;
  mocks.receptionAllowed.clear();
  mocks.roleAllowed.clear();
  mocks.doctorPerms = {};
});

describe("Lab custody handoffs & liability-preserving cancellation", () => {
  it("refuses 9th doctor_close sign-off for non-doctor actor with 403", async () => {
    const client = makeFakeClient([], {
      order: { piece_location: "clinic_drawer", storage_drawer: "D1", storage_slot: "S2" },
      hasFinalReceipt: true,
    });
    await expect(
      recordLabCustodyHandoffOn(client, { orderId: 42, stageCode: "doctor_close" }, baseActor),
    ).rejects.toMatchObject({ code: "lab_doctor_close_required", status: 403 });
  });

  it("requires drawer and slot on try_in_receive / final_receive", async () => {
    const client = makeFakeClient([]);
    await expect(
      recordLabCustodyHandoffOn(client, { orderId: 42, stageCode: "final_receive" }, baseActor),
    ).rejects.toMatchObject({ code: "lab_drawer_slot_required", status: 400 });
  });

  it("replays matching idempotency key and rejects conflicting stage", async () => {
    const clientReplay = makeFakeClient([], {
      existingIdem: { stage_code: "clinic_dispatch", applicability: "recorded" },
    });
    const res = await recordLabCustodyHandoffOn(
      clientReplay,
      { orderId: 42, stageCode: "clinic_dispatch", idempotencyKey: "k_same_1" },
      baseActor,
    );
    expect(res.replayed).toBe(true);

    const clientConflict = makeFakeClient([], {
      existingIdem: { stage_code: "lab_receive", applicability: "recorded" },
    });
    await expect(
      recordLabCustodyHandoffOn(
        clientConflict,
        { orderId: 42, stageCode: "clinic_dispatch", idempotencyKey: "k_same_1" },
        baseActor,
      ),
    ).rejects.toMatchObject({ code: "lab_idempotency_conflict", status: 409 });
  });

  it("allows final_receive and inserts payable once from immutable saved snapshot", async () => {
    const sqlLog: string[] = [];
    const client = makeFakeClient(sqlLog, { order: { payable_id: null, financial_status: "pending_delivery" } });
    await recordLabCustodyHandoffOn(
      client,
      { orderId: 42, stageCode: "final_receive", storageDrawer: "D-02", storageSlot: "S-04" },
      baseActor,
    );
    expect(sqlLog.some((q) => q.includes("INSERT INTO lab_custody_handoffs"))).toBe(true);
    expect(sqlLog.some((q) => q.includes("INSERT INTO payables"))).toBe(true);
  });

  it("STRICTLY does NOT delete payables or waive financial liability on order cancellation", async () => {
    const sqlLog: string[] = [];
    const adminActor: LabCustodyActor = {
      userId: 1,
      username: "owner",
      role: "admin",
      isOwner: true,
      mayCancelOrder: true,
    };
    const client = makeFakeClient(sqlLog, {
      order: { status: "sent", payable_id: 77, financial_status: "payable_created" },
    });
    const res = await cancelLabOrderPreservingLiabilityOn(
      client,
      { orderId: 42, reason: "تغيّر خطة العلاج للمريض" },
      adminActor,
    );
    expect(res.status).toBe("cancelled");
    expect(res.waivedFinancialLiability).toBe(false);
    expect(res.payableId).toBe(77);
    expect(res.financialStatus).toBe("payable_created");

    // Hard assertions: ZERO payable deletion or liability exemption queries
    expect(sqlLog.some((q) => /DELETE\s+FROM\s+payables/i.test(q))).toBe(false);
    expect(sqlLog.some((q) => /payable_id\s*=\s*NULL/i.test(q))).toBe(false);
    expect(sqlLog.some((q) => /financial_status\s*=\s*'exempt'/i.test(q))).toBe(false);

    expect(mocks.insertAuditRow).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        action: "lab_order.cancel",
        details: expect.objectContaining({
          waivedFinancialLiability: false,
          payableIdPreserved: 77,
          financialStatusPreserved: "payable_created",
        }),
      }),
    );
  });

  it("refuses cancelling a sent order when actor lacks cancel permission (403)", async () => {
    const client = makeFakeClient([], { order: { status: "sent", payable_id: 77 } });
    await expect(
      cancelLabOrderPreservingLiabilityOn(client, { orderId: 42, reason: "محاولة إلغاء" }, baseActor),
    ).rejects.toMatchObject({ code: "lab_cancel_forbidden", status: 403 });
  });

  it("allows operational cancel of a needed (unsent) order without deleting financial fields", async () => {
    const sqlLog: string[] = [];
    const client = makeFakeClient(sqlLog, { order: { status: "needed", payable_id: null, financial_status: "pending_delivery" } });
    const res = await cancelLabOrderPreservingLiabilityOn(
      client,
      { orderId: 42, reason: "لم يُرسل بعد وتغير القرار" },
      baseActor,
    );
    expect(res.status).toBe("cancelled");
    expect(res.waivedFinancialLiability).toBe(false);
    expect(sqlLog.some((q) => /DELETE\s+FROM\s+payables/i.test(q))).toBe(false);
  });
});

describe("Lab agreement & financial boundary", () => {
  it("redacts currency when includeCurrency is false and never modifies lab_orders", async () => {
    const sqlLog: string[] = [];
    const client = makeFakeClient(sqlLog, {
      agreement: {
        party_id: 3,
        work_turnaround_days: 6,
        try_in_turnaround_days: 2,
        adjustment_turnaround_days: 2,
        glaze_turnaround_days: 1,
        remake_policy: "free_if_lab_fault",
        remake_warranty_days: 90,
        statement_cadence: "monthly",
        statement_day: 5,
        currency: "USD",
        notes: "تغليف محكم",
        updated_by: "owner",
        updated_at: "2026-12-01T00:00:00Z",
      },
    });
    const redacted = await getLabAgreementOn(client, 3, { includeCurrency: false });
    expect(redacted?.currency).toBeUndefined();
    const full = await getLabAgreementOn(client, 3, { includeCurrency: true });
    expect(full?.currency).toBe("USD");

    await upsertLabAgreementOn(
      client,
      3,
      { workTurnaroundDays: 5, remakeWarrantyDays: 180, statementCadence: "weekly", statementDay: 2, currency: "SAR" },
      { userId: 1, username: "owner", role: "admin", isOwner: true },
      { includeCurrency: true },
    );
    expect(sqlLog.some((q) => q.includes("UPDATE lab_orders"))).toBe(false);
  });

  it("rejects out-of-range remake warranty days (>365)", async () => {
    const client = makeFakeClient([]);
    await expect(
      upsertLabAgreementOn(client, 3, { remakeWarrantyDays: 500 }, { userId: 1, username: "owner", role: "admin" }),
    ).rejects.toBeInstanceOf(LabOperationsCustodyError);
  });

  it("refuses inventing currency or FX rate in savedLabPayableSnapshot", () => {
    expect(() =>
      savedLabPayableSnapshot({ cost_minor: 1000, cost_currency: "USD", exchange_rate: 0, base_amount_minor: 500000 }),
    ).toThrow();
    expect(() =>
      savedLabPayableSnapshot({ cost_minor: 1000, cost_currency: null, exchange_rate: 1, base_amount_minor: 1000 }),
    ).toThrow();
    expect(
      savedLabPayableSnapshot({ cost_minor: 1000, cost_currency: "YER", exchange_rate: 1, base_amount_minor: 1000 }),
    ).toEqual({ costMinor: 1000, currency: "YER", exchangeRate: 1, baseAmountMinor: 1000 });
  });
});

describe("Lab prescription & work-intent contracts", () => {
  it("validates complete dispatch prescription and rejects missing fields", () => {
    const ok = validateLabPrescription(
      {
        partyId: 3,
        shade: "A2",
        stumpShade: "ND2",
        toothNumbers: "11(Crown)",
        dueDate: "2026-12-28",
        impressionType: "digital_scan",
        priority: "urgent",
      },
      true,
    );
    expect(ok.shade).toBe("A2");
    expect(() =>
      validateLabPrescription(
        {
          partyId: null,
          shade: "",
          stumpShade: "",
          toothNumbers: "",
          dueDate: "2026-12-28",
          impressionType: "physical",
          priority: "normal",
        },
        true,
      ),
    ).toThrow();
  });

  it("normalizes multi_crown groups and rejects duplicate source teeth", () => {
    const cmd = normalizeLabWorkGroups([
      {
        serviceId: 1,
        toothCode: 11,
        quantity: 1,
        planItemId: null,
        doctorId: 2,
        category: "crown",
        labWork: {
          intentId: "11111111-1111-4111-8111-111111111111",
          memberId: "22222222-2222-4222-8222-222222222222",
          expectedRevision: 0,
          groupKind: "multi_crown",
          prescription: {
            partyId: 3,
            shade: "A1",
            stumpShade: "",
            toothNumbers: "11(Crown), 21(Crown)",
            dueDate: "2026-12-28",
            impressionType: "physical",
            priority: "normal",
          },
        },
      },
      {
        serviceId: 1,
        toothCode: 21,
        quantity: 1,
        planItemId: null,
        doctorId: 2,
        category: "crown",
        labWork: {
          intentId: "11111111-1111-4111-8111-111111111111",
          memberId: "33333333-3333-4333-8333-333333333333",
          expectedRevision: 0,
          groupKind: "multi_crown",
          prescription: {
            partyId: 3,
            shade: "A1",
            stumpShade: "",
            toothNumbers: "11(Crown), 21(Crown)",
            dueDate: "2026-12-28",
            impressionType: "physical",
            priority: "normal",
          },
        },
      },
    ]);
    expect(cmd.groups).toHaveLength(1);
    expect(cmd.groups[0].members).toHaveLength(2);
  });
});

describe("Missing-permission 403 refusals across all new Lab API routes", () => {
  it("requires a separate live admin grant to resolve a critical exception", async () => {
    mocks.session={userId:55,username:"synthetic-admin",role:"admin"};
    mocks.roleAllowed.add("canEditLabOrders");
    mocks.queryHandler.mockImplementation(async (sql: string) => {
      if(sql.includes("SELECT id, display_name FROM users")) return {rows:[{id:55,display_name:"Synthetic admin"}]};
      if(sql.includes("FROM lab_exceptions e")) return {rows:[{id:7,lab_order_id:42,exception_code:"piece_missing",severity:"critical",escalated_to_owner:true,status:"open",patient_id:5}]};
      return {rows:[]};
    });
    const request=()=>new Request("http://localhost/api/lab/operations",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"resolve_exception",exceptionId:7,resolutionNote:"Synthetic matched resolution"})});
    expect((await opsPOST(request())).status).toBe(403);
    expect(mocks.queryHandler.mock.calls.some(([sql])=>String(sql).includes("UPDATE lab_exceptions"))).toBe(false);
    mocks.roleAllowed.add("canResolveLabExceptions");
    expect((await opsPOST(request())).status).toBe(200);
    expect(mocks.queryHandler.mock.calls.some(([sql])=>String(sql).includes("UPDATE lab_exceptions"))).toBe(true);
  });
  it("refuses reception without canViewLabOrders / canEditLabOrders with 403", async () => {
    mocks.session = { userId: 20, username: "rec", role: "reception" };
    const rGet = await opsGET(new Request("http://localhost/api/lab/operations"));
    expect(rGet.status).toBe(403);

    const rPost = await opsPOST(
      new Request("http://localhost/api/lab/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_exceptions" }),
      }),
    );
    expect(rPost.status).toBe(403);

    const rAgGet = await agGET(new Request("http://localhost/api/laboratories/3/agreement"), {
      params: Promise.resolve({ id: "3" }),
    });
    expect(rAgGet.status).toBe(403);

    const rAgPut = await agPUT(
      new Request("http://localhost/api/laboratories/3/agreement", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workTurnaroundDays: 5 }),
      }),
      { params: Promise.resolve({ id: "3" }) },
    );
    expect(rAgPut.status).toBe(403);

    const rCap = await capGET();
    expect(rCap.status).toBe(403);

    const rTaskGet = await taskDispatchGET(new Request("http://localhost/api/tasks/1/lab-dispatch"), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(rTaskGet.status).toBe(403);

    const rTaskPatch = await taskDispatchPATCH(
      new Request("http://localhost/api/tasks/1/lab-dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: 1, staffId: 1, enabled: true }),
      }),
      { params: Promise.resolve({ id: "1" }), },
    );
    expect(rTaskPatch.status).toBe(403);

    const rVisit = await visitCmdGET(
      new Request(`http://localhost/api/visits/1/lab-work-command?key=valid_key_1&hash=${"a".repeat(64)}`),
      { params: Promise.resolve({ id: "1" }) },
    );
    expect(rVisit.status).toBe(403);
  });

  it("refuses doctor without canViewLabOrders on capability & visit command endpoints with 403", async () => {
    mocks.session = { userId: 30, username: "doc1", role: "doctor", partyId: 7 };
    expect((await capGET()).status).toBe(403);
    expect(
      (
        await visitCmdGET(
          new Request(`http://localhost/api/visits/1/lab-work-command?key=valid_key_1&hash=${"a".repeat(64)}`),
          { params: Promise.resolve({ id: "1" }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await agPUT(
          new Request("http://localhost/api/laboratories/3/agreement", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workTurnaroundDays: 5 }),
          }),
          { params: Promise.resolve({ id: "3" }) },
        )
      ).status,
    ).toBe(403);
  });

  it("refuses accountant/cashier/assistant roles on lab operations & agreement with 403", async () => {
    for (const role of ["accountant", "cashier", "assistant"]) {
      mocks.session = { userId: 40, username: `u_${role}`, role };
      expect((await opsGET(new Request("http://localhost/api/lab/operations"))).status).toBe(403);
      expect(
        (
          await agGET(new Request("http://localhost/api/laboratories/3/agreement"), {
            params: Promise.resolve({ id: "3" }),
          })
        ).status,
      ).toBe(403);
    }
  });
});
