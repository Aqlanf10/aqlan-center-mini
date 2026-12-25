import { beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  session:vi.fn(), grant:vi.fn(), access:vi.fn(), find:vi.fn(), create:vi.fn(), record:vi.fn(),
  stage:vi.fn(), link:vi.fn(), coverageRead:vi.fn(), coverageAppend:vi.fn(), audit:vi.fn(),
}));
vi.mock("@/lib/session", () => ({requireSession:h.session,revalidateSessionInTransaction:h.session}));
vi.mock("@/lib/staff-role-permissions-server", () => ({hasLiveStaffRolePermission:h.grant,staffRolePermissionDenied:()=>new Response(null,{status:403})}));
vi.mock("@/lib/patient-access", () => ({canAccessPatient:h.access}));
vi.mock("@/lib/db", () => ({CLINIC_TIME_ZONE:"Asia/Aden",getOrthoCase:h.find,createOrthoCase:h.create,recordAdjustment:h.record,setOrthoPhase:h.stage,linkOrthoCasePlan:h.link,recordAudit:h.audit}));
vi.mock("@/lib/ortho-followup-coverage-db", () => ({ readFollowupCoverage:h.coverageRead, appendFollowupCoverage:h.coverageAppend, FollowupCoverageError:class extends Error{} }));
vi.mock("@/lib/ortho-privacy-server", () => ({NO_STORE_HEADERS:{"Cache-Control":"private,no-store"}}));
import { POST as create } from "../app/api/ortho/route";
import { POST as record,PATCH as patch } from "../app/api/ortho/[id]/route";
import { POST as coverage,GET as coverageRead } from "../app/api/ortho/[id]/followup-coverage/route";
const ctx = {params:Promise.resolve({id:"41"})};
const request = (method:string,body:object={},path="/api/ortho/41") => new Request("https://synthetic.test"+path,{method,headers:{"Content-Type":"application/json"},...(method==="GET"?{}:{body:JSON.stringify(body)})});
beforeEach(()=>{
  vi.resetAllMocks();h.session.mockResolvedValue({userId:1,role:"admin",username:"synthetic",expiresAt:Date.now()+60_000});
  h.grant.mockResolvedValue(true);h.access.mockResolvedValue(true);h.find.mockResolvedValue({id:41,patientId:21,status:"active"});
  h.create.mockResolvedValue({ok:true,id:41});h.record.mockResolvedValue({ok:true,id:4,created:true});h.stage.mockResolvedValue(true);
  h.link.mockResolvedValue({ok:true,changed:true,funded:true});
  h.coverageRead.mockResolvedValue({canEdit:true});h.coverageAppend.mockResolvedValue({replayed:false});
});
it("revokes create and phase commands independently of adjustment creation",async()=>{
  expect((await create(request("POST",{patientId:21}))).status).toBe(201);
  expect((await patch(request("PATCH",{phase:"aligning"}),ctx)).status).toBe(200);
  h.grant.mockImplementation(async (_session,key)=>key!=="canManageOrthoCases");
  expect((await create(request("POST",{patientId:21}))).status).toBe(403);
  expect((await patch(request("PATCH",{phase:"aligning"}),ctx)).status).toBe(403);
  expect(h.create).toHaveBeenCalledTimes(1);expect(h.stage).toHaveBeenCalledTimes(1);
  expect((await record(request("POST",{nextWeeks:4}),ctx)).status).toBe(201);
  h.grant.mockImplementation(async (_session,key)=>key!=="canRecordOrthoAdjustment");
  expect((await record(request("POST",{nextWeeks:4}),ctx)).status).toBe(403);
  expect(h.record).toHaveBeenCalledTimes(1);
});
it("denies responsible doctor assignment before the transactional writer when its independent right is withdrawn",async()=>{
  h.grant.mockImplementation(async (_session,key)=>key!=="canAssignOrthoDoctor");
  expect((await patch(request("PATCH",{responsibleDoctorId:8,expectedResponsibleDoctorId:null}),ctx)).status).toBe(403);
  expect(h.stage).not.toHaveBeenCalled();expect(h.link).not.toHaveBeenCalled();
});
it("separates coverage read from write and requires plan and payment rights",async()=>{
  const path="/api/ortho/41/followup-coverage?patientId=21";
  expect((await coverage(request("POST",{},path),ctx)).status).toBe(201);
  h.grant.mockImplementation(async (_session,key)=>key!=="canManageOrthoCoverage");
  expect((await coverageRead(request("GET",{},path),ctx)).status).toBe(200);
  expect((await coverage(request("POST",{},path),ctx)).status).toBe(403);
  h.grant.mockImplementation(async (_session,key)=>key!=="canViewPatientPayments");
  expect((await coverageRead(request("GET",{},path),ctx)).status).toBe(403);
  expect(h.coverageAppend).toHaveBeenCalledTimes(1);expect(h.coverageRead).toHaveBeenCalledTimes(1);
});
it("preserves the reception agreement-only carveout and denies withdrawal without writing",async()=>{
  h.session.mockResolvedValue({userId:1,role:"reception",username:"synthetic",expiresAt:Date.now()+60_000});
  expect((await patch(request("PATCH",{planId:51}),ctx)).status).toBe(200);
  expect(h.link).toHaveBeenCalledWith({caseId:41,planId:51,actor:"synthetic",actorRole:"reception"});
  for(const denied of ["canViewPlans","canViewPatientPayments","canLinkOrthoAgreement"]) {
    h.grant.mockImplementation(async (_session,key)=>key!==denied);
    expect((await patch(request("PATCH",{planId:51}),ctx)).status).toBe(403);
  }
  h.grant.mockResolvedValue(true);
  expect((await patch(request("PATCH",{planId:51,phase:"aligning"}),ctx)).status).toBe(403);
  h.access.mockResolvedValue(false);
  expect((await patch(request("PATCH",{planId:51}),ctx)).status).toBe(403);
  expect(h.link).toHaveBeenCalledTimes(1);expect(h.stage).not.toHaveBeenCalled();
});
