import { beforeEach, expect, it, vi } from "vitest";
const h=vi.hoisted(()=>({guard:vi.fn(),plans:vi.fn(),cases:vi.fn(),problems:vi.fn(),items:vi.fn()}));
vi.mock("@/lib/case-route",()=>({guardPatient:h.guard,canViewPlanItems:h.plans,idOf:Number,json:(message:string,status:number)=>Response.json({message},{status})}));
vi.mock("@/lib/db",()=>({listPatientCases:h.cases,listPatientProblems:h.problems,listCasePlanItems:h.items}));
import {GET as cases} from "../app/api/patients/[id]/cases/route";
import {GET as problems} from "../app/api/patients/[id]/problems/route";
const req=new Request("https://synthetic.test/api/patients/21/cases");
const ctx={params:Promise.resolve({id:"21"})};
beforeEach(()=>{
  vi.resetAllMocks();h.guard.mockResolvedValue({ok:true,session:{role:"reception"}});h.plans.mockResolvedValue(true);
  h.cases.mockResolvedValue([{id:3,kind:"specialty",patientId:21,title:"Synthetic appointment label",responsibleName:"Synthetic doctor",status:"waiting",site:"SECRET-site",problem:"SECRET-problem",outcome:"SECRET-outcome",waitingOn:["SECRET-referral"]}]);
  h.problems.mockResolvedValue([{id:9,label:"SECRET-diagnosis"}]);
  h.items.mockResolvedValue({items:[{id:4,planId:7,caseId:3,serviceName:"SECRET-procedure",toothCode:36,surfaces:"SECRET-surface",caseSite:"SECRET-site",status:"planned"}],dependencies:[{itemId:4,requiresItemId:2,requirement:"clearance",met:false,note:"SECRET-note"}]});
});
it("retains scheduling references and dependency result without clinical data",async()=>{
  const res=await cases(req,ctx);expect(res.status).toBe(200);expect(res.headers.get("Cache-Control")).toContain("no-store");
  const data=await res.json();expect(data.cases).toEqual([expect.objectContaining({id:3,title:"Synthetic appointment label",responsibleName:"Synthetic doctor",status:"waiting"})]);
  expect(data.dependencies).toEqual([expect.objectContaining({itemId:4,met:false})]);
  expect(data.problems).toEqual([]);expect(JSON.stringify(data)).not.toContain("SECRET");expect(JSON.stringify(data)).not.toContain("toothCode");
  expect(h.problems).not.toHaveBeenCalled();
  expect((await problems(req,ctx)).status).toBe(403);
});
it("revoking plan read removes even the operational plan references; doctor retains full clinical record",async()=>{
  h.plans.mockResolvedValue(false);
  const hidden=await(await cases(req,ctx)).json();expect(hidden.planVisible).toBe(false);expect(hidden.items).toEqual([]);expect(hidden.dependencies).toEqual([]);expect(h.items).not.toHaveBeenCalled();
  h.guard.mockResolvedValue({ok:true,session:{role:"doctor"}});h.plans.mockResolvedValue(true);
  const visible=await(await cases(req,ctx)).json();expect(visible.cases[0].problem).toBe("SECRET-problem");expect(visible.problems[0].label).toBe("SECRET-diagnosis");expect(visible.items[0].toothCode).toBe(36);
});
