import { beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(()=>({ session:vi.fn(), planned:vi.fn(), access:vi.fn(), visits:vi.fn(), lab:vi.fn() }));
vi.mock("../lib/session",()=>({requireSession:app.session}));
vi.mock("../lib/db",()=>({CLINIC_TIME_ZONE:"Asia/Aden",getSettings:async()=>({"clinic.name":"Synthetic","clinic.day_start":"08:00","clinic.day_end":"16:00"}),
  listAppointmentsByDate:async()=>[],listVisitsByDate:app.visits,labCounts:app.lab,todayPlannedVisits:app.planned}));
vi.mock("../lib/patient-access",()=>({canAccessPatient:app.access}));
import { GET } from "../app/api/report/route";

const get = (operation:string)=>GET(new Request("http://local.test/api/report?date=2034-03-01&output="+operation));
beforeEach(()=>{
  vi.resetAllMocks();
  app.visits.mockResolvedValue([]);app.lab.mockResolvedValue({outstanding:2,late:1});
  app.planned.mockResolvedValue([{patientId:11,patientName:"Synthetic A"},{patientId:12,patientName:"Synthetic B"}]);
  app.access.mockImplementation((_session,id)=>id===11);
});
it("releases aggregate only to a newly granted account and preserves the treating doctor's patient scope",async()=>{
  app.session.mockResolvedValue({userId:2,role:"cashier",staffAccessOverrides:{"reports.day.view":true}});
  const aggregate = await get("view");
  expect(aggregate.status).toBe(200);
  expect((await aggregate.json()).plannedToday).toEqual([]);
  expect(app.planned).not.toHaveBeenCalled();
  expect((await get("share")).status).toBe(403);
  app.session.mockResolvedValue({userId:3,role:"doctor",partyId:7});
  expect((await (await get("print")).json()).plannedToday).toEqual([{patientId:11,patientName:"Synthetic A"}]);
  expect(app.planned).toHaveBeenCalledWith("2034-03-01",7);
});
it("builds the real aggregate-only share redirect locally and withholds a revoked output",async()=>{
  const granted = {userId:2,role:"cashier",staffAccessOverrides:{"reports.day.view":true,"reports.day.share":true}};
  app.session.mockResolvedValue(granted);
  const share = await get("share");
  expect(share.status).toBe(302);
  const target = new URL(share.headers.get("location")!);
  expect(target.origin).toBe("https://wa.me");
  expect(target.searchParams.get("text")).toContain("تراكيب متأخرة: 1");
  expect(target.searchParams.get("text")).not.toContain("Synthetic A");
  expect(app.planned).not.toHaveBeenCalled();
  app.session.mockResolvedValueOnce(granted).mockResolvedValueOnce({...granted,staffAccessOverrides:{"reports.day.view":true}});
  expect((await get("share")).status).toBe(403);
});
