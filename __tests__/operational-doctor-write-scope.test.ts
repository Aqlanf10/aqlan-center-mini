import { beforeEach, describe, expect, it, vi } from "vitest";
const h=vi.hoisted(()=>({
  requireSession:vi.fn(),findUserByUsername:vi.fn(),doctorOwnsPatient:vi.fn(),
  getAppointment:vi.fn(),getVisitOwner:vi.fn(),arriveAppointment:vi.fn(),
  recordAudit:vi.fn(),startVisitFromPlannedVisit:vi.fn(),addVisit:vi.fn(),bookAppointment:vi.fn(),
}));
vi.mock("@/lib/session",()=>({requireSession:h.requireSession}));
vi.mock("@/lib/db",()=>({...h,CLINIC_TIME_ZONE:"Asia/Aden",ActiveVisitExists:class extends Error{}}));
vi.mock("@/lib/book-appointment",()=>({bookAppointment:h.bookAppointment}));
vi.mock("@/lib/reception-handoff-db",()=>({listReceptionHandoffs:vi.fn()}));
import { PATCH as patchAppointment } from "@/app/api/appointments/[id]/route";
import { POST as createAppointment } from "@/app/api/appointments/route";
import { POST as createVisit } from "@/app/api/visits/route";
import { authorizeAppointment, authorizeVisit, authorizeVisitLink } from "@/lib/operational-access";
import type { SessionPayload } from "@/lib/auth";
const session={role:"doctor",username:"synthetic-doctor",userId:2,partyId:8,expiresAt:Date.now()+60000} as SessionPayload;
const user={role:"doctor",username:session.username,id:session.userId,partyId:8,isActive:true,
 permissions:{canViewAllPatients:true,canViewAllAppointments:true,canViewPatients:true,canCreateAppointments:true,canEditAppointments:true,canCreateVisits:true,canEditVisits:true}};
const request=(method:string,path:string,body:Record<string,unknown>)=>new Request("http://test.invalid/api/"+path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const context={params:Promise.resolve({id:"1"})};
beforeEach(()=>{
 vi.resetAllMocks();h.requireSession.mockResolvedValue(session);h.findUserByUsername.mockResolvedValue(user);
 user.permissions.canCreateVisits=true;h.doctorOwnsPatient.mockImplementation(async (_doctor,patientId)=>patientId===101);
 h.getAppointment.mockResolvedValue({patientId:102});h.getVisitOwner.mockResolvedValue({found:true,patientId:102});
 h.arriveAppointment.mockResolvedValue(true);
 h.startVisitFromPlannedVisit.mockImplementation(async input=>{
   const allowed=await input.authorizePatient(102,{});
   return allowed?{id:777,patientName:"synthetic"}:null;
 });
});
describe("doctor read-all does not imply operational write-all",()=>{
 it("keeps read-all but denies direct appointment arrival and visit relink",async()=>{
   expect((await authorizeAppointment(session,1)).ok).toBe(true);
   expect((await authorizeVisit(session,1)).ok).toBe(true);
   expect((await authorizeVisitLink(session,1,101)).ok).toBe(false);
   expect((await patchAppointment(request("PATCH","appointments/1",{action:"arrive"}),context)).status).toBe(404);
   expect(h.arriveAppointment).not.toHaveBeenCalled();
   h.getAppointment.mockResolvedValue({patientId:101});
   expect((await patchAppointment(request("PATCH","appointments/1",{action:"arrive"}),context)).status).toBe(200);
   expect(h.arriveAppointment).toHaveBeenCalledOnce();
 });
 it("denies direct booking and visit creation for another doctor's patient",async()=>{
   expect((await createAppointment(request("POST","appointments",{patientId:102,date:"2026-12-25",time:"10:00"}))).status).toBe(404);
   expect(h.bookAppointment).not.toHaveBeenCalled();
   expect((await createVisit(request("POST","visits",{patientId:102,patientName:"synthetic"}))).status).toBe(404);
   expect(h.addVisit).not.toHaveBeenCalled();
 });
 it("rechecks the planned patient's owner and live grant under the writer callback",async()=>{
   expect((await createVisit(request("POST","visits",{plannedVisitId:1}))).status).toBe(404);
   expect(h.recordAudit).not.toHaveBeenCalled();
   h.startVisitFromPlannedVisit.mockImplementation(async input=>await input.authorizePatient(101,{})?{id:778,patientName:"synthetic"}:null);
   expect((await createVisit(request("POST","visits",{plannedVisitId:1}))).status).toBe(201);
   h.startVisitFromPlannedVisit.mockImplementation(async input=>{
      user.permissions.canCreateVisits=false;
      return await input.authorizePatient(101,{})?{id:779,patientName:"synthetic"}:null;
   });
   expect((await createVisit(request("POST","visits",{plannedVisitId:1}))).status).toBe(404);
   expect(h.recordAudit).toHaveBeenCalledOnce();
 });
});
