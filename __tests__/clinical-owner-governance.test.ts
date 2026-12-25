import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "@/lib/auth";
const h = vi.hoisted(() => ({ session: vi.fn(), user: vi.fn(), owns: vi.fn(), live: vi.fn(), chart: vi.fn(), diagnoses: vi.fn(), endo: vi.fn(), radiology: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: h.session }));
vi.mock("@/lib/db", () => ({ findUserByUsername: h.user, doctorOwnsPatient: h.owns, patientChart: h.chart, listPatientDiagnoses: h.diagnoses, patientHasVisitToday: vi.fn(), CLINIC_TIME_ZONE: "Asia/Aden" }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: h.live,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/reception-permissions-server", () => ({ hasLiveReceptionPermission: () => Promise.resolve(true) }));
vi.mock("@/lib/endodontics-db", () => ({ listPatientEndo: h.endo }));
vi.mock("@/lib/radiology-requests", () => ({ listRadiologyRequests: h.radiology }));
import { canAccessPatient } from "@/lib/patient-access";
import { GET as chart } from "../app/api/patients/[id]/chart/route";
import { GET as diagnosis } from "../app/api/patients/[id]/diagnoses/route";
import { GET as endo } from "../app/api/patients/[id]/endo/route";
import { GET as radiology } from "../app/api/patients/[id]/radiology/route";
import { clinicalWorkspaceAccess } from "@/lib/ortho-privacy";

const principal = (role: SessionPayload["role"]) => ({ userId: 7, username: "synthetic", role, partyId: 31, expiresAt: Date.now()+60_000 } as SessionPayload);
const params = {params: Promise.resolve({id:"21"})};
const req = new Request("https://synthetic.test/api/patients/21/diagnoses");

beforeEach(() => {
  vi.resetAllMocks();
  h.session.mockResolvedValue(principal("doctor"));
  h.user.mockResolvedValue({ id:7, isActive:true, partyId:31, permissions:{ canViewAllPatients:true, canViewXrays:true, canUploadXrays:true, canEditPatient:true, canEditPlans:true } });
  h.owns.mockResolvedValue(false);
  h.live.mockResolvedValue(true);
  h.chart.mockResolvedValue([]);
  h.diagnoses.mockResolvedValue([]);
  h.endo.mockResolvedValue([]);
  h.radiology.mockResolvedValue([]);
});
describe("current clinical authorization", () => {
  it("enforces isolated admin image grants, without deriving them from patient visibility", async () => {
    const admin = principal("admin");
    h.live.mockImplementation(async (_session, key) => key !== "canViewXrays");
    expect(await canAccessPatient(admin, 21)).toBe(true);
    expect(await canAccessPatient(admin, 21, "canViewXrays")).toBe(false);
    expect(await canAccessPatient(admin, 21, "canUploadXrays")).toBe(true);
    h.live.mockImplementation(async (_session, key) => key !== "canUploadXrays");
    expect(await canAccessPatient(admin, 21, "canUploadXrays")).toBe(false);
    expect(await canAccessPatient(admin, 21, "canViewXrays")).toBe(true);
  });
  it("does not use all-patient read scope to authorize explicit writes", async () => {
    const doctor = principal("doctor");
    expect(await canAccessPatient(doctor, 21, "canViewXrays")).toBe(true);
    expect(await canAccessPatient(doctor, 21, "canUploadXrays")).toBe(false);
    expect(await canAccessPatient(doctor, 21, "canEditPlans")).toBe(false);
    h.owns.mockResolvedValue(true);
    expect(await canAccessPatient(doctor, 21, "canUploadXrays")).toBe(true);
    const current = await h.user();
    Object.defineProperty(current, Symbol.for("aqlan.rawUserPermissions"), { value:{ canViewPatients:false } });
    h.user.mockResolvedValue(current);
    expect(await canAccessPatient(doctor, 21)).toBe(false);
  });
  it.each([[chart,h.chart],[diagnosis,h.diagnoses],[endo,h.endo]] as const)("denies direct reception clinical summary access and retains linked doctor access", async (handler, reader) => {
    h.session.mockResolvedValue(principal("reception"));
    expect((await handler(req, params)).status).toBe(403);
    expect(reader).not.toHaveBeenCalled();
    h.session.mockResolvedValue(principal("doctor"));
    h.owns.mockResolvedValue(true);
    expect((await handler(req, params)).status).toBe(200);
    expect(reader).toHaveBeenCalledTimes(1);
  });
  it("radiology GET issues only when the current grant allows it", async () => {
    h.owns.mockResolvedValue(true);
    h.live.mockResolvedValue(false);
    expect(await (await radiology(req,params)).json()).toMatchObject({canIssue:false,requestScope:null,orders:[]});
    h.live.mockResolvedValue(true);
    expect(await (await radiology(req,params)).json()).toMatchObject({canIssue:true,requestScope:7,orders:[]});
  });
  it("orthodontic projection never upgrades withdrawn media, clinical edit or patient money rights", () => {
    const access = clinicalWorkspaceAccess("admin", {canViewXrays:false,canUploadXrays:true,canViewPlans:true,canEditPlans:true,canEditPatient:true,canDocumentClinicalVisit:false,canViewPatientPayments:false});
    expect(access.permissions["records.read"]).toBe(true);
    expect(access.permissions["records.edit"]).toBe(false);
    expect(access.permissions["photos.view"]).toBe(false);
    expect(access.permissions["photos.upload"]).toBe(false);
    expect(access.permissions["finance.view"]).toBe(false);
    expect(access.fields.financialBalances).toBe(false);
  });
});
