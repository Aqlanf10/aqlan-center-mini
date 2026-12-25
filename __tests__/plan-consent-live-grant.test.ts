import { beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ session: vi.fn(), grant: vi.fn(), consent: vi.fn(), schedule: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: h.session }));
vi.mock("@/lib/staff-role-permissions-server", () => ({ hasLiveStaffRolePermission:h.grant, staffRolePermissionDenied:() => new Response(null,{status:403}) }));
vi.mock("@/lib/db", () => ({ CLINIC_TIME_ZONE:"Asia/Aden", recordPlanConsent:h.consent, schedulePlanInstallments:h.schedule }));
import { POST } from "../app/api/plans/[id]/consent/route";
const post = () => POST(new Request("https://synthetic.test/api/plans/21/consent",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note:"Synthetic agreement",count:3})}),{params:Promise.resolve({id:"21"})});
beforeEach(() => {
  vi.resetAllMocks();
  h.grant.mockResolvedValue(true);
  h.consent.mockResolvedValue({ok:true,totalMinor:3000});
  h.schedule.mockResolvedValue({ok:true,count:3});
});
it.each(["admin","reception"])("allows current financial consent rights for %s; revocation prevents both mutations", async (role) => {
  h.session.mockResolvedValue({userId:1,role,username:"synthetic"});
  expect((await post()).status).toBe(201);
  expect(h.consent).toHaveBeenCalledTimes(1);
  expect(h.schedule).toHaveBeenCalledTimes(1);
  for (const denied of ["canViewPlans","canViewPatientPayments","canRecordPlanConsent"]) {
    h.grant.mockImplementation(async (_session,key) => key!==denied);
    expect((await post()).status).toBe(403);
    expect(h.consent).toHaveBeenCalledTimes(1);
    expect(h.schedule).toHaveBeenCalledTimes(1);
  }
});
it.each(["doctor","assistant","cashier","accountant"])("retains front-desk-only consent scope for %s",async role => {
  h.session.mockResolvedValue({userId:1,role,username:"synthetic"});
  expect((await post()).status).toBe(403);
  expect(h.grant).not.toHaveBeenCalled();
  expect(h.consent).not.toHaveBeenCalled();
  expect(h.schedule).not.toHaveBeenCalled();
});
