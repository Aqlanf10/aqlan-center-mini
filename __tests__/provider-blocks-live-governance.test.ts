import { beforeEach, describe, expect, it, vi } from "vitest";
const h=vi.hoisted(()=>({session:vi.fn(),user:vi.fn(),list:vi.fn(),parties:vi.fn(),create:vi.fn(),cancel:vi.fn()}));
vi.mock("@/lib/session",()=>({requireSession:h.session}));
vi.mock("@/lib/db",()=>({findUserByUsername:h.user,listProviderBlocks:h.list,listParties:h.parties,createProviderBlock:h.create,cancelProviderBlock:h.cancel}));
vi.mock("@/lib/owner-proof-runtime",()=>({evaluateOwnerAuthorityForSession:async()=>({isVerifiedOwner:false})}));
import {GET,POST} from "@/app/api/provider-blocks/route";
import {DELETE} from "@/app/api/provider-blocks/[id]/route";
const request=(method="GET",path="",body?:unknown)=>new Request("http://test.invalid/api/provider-blocks"+path,{method,...(body?{headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{})});
const date="?date=2026-12-25";
const context={params:Promise.resolve({id:"1"})};
const fixture=(role:"admin"|"doctor"|"reception",permissions:Record<string,boolean>)=>{
 const user={id:1,username:"synthetic",isActive:true,role,partyId:10,permissions};
 h.session.mockResolvedValue({userId:user.id,username:user.username,role,partyId:user.partyId});h.user.mockResolvedValue(user);return user;
};
beforeEach(()=>{vi.resetAllMocks();h.list.mockImplementation(async providerId=>[{id:"1",providerId,reason:"synthetic"}]);
 h.parties.mockResolvedValue([{id:10,name:"doctorA",isActive:true,commission:999},{id:11,name:"doctorB",isActive:true,commission:999}]);h.create.mockResolvedValue({ok:true,id:"1"});h.cancel.mockResolvedValue({ok:true});});
describe("provider block authority and date-only panel",()=>{
 it("projects own clinician identity; rejects cross-clinician scope and revoked read",async()=>{
   const u=fixture("doctor",{canViewAppointments:true,canViewAllAppointments:false});
   const response=await GET(request("GET",date));expect(response.status).toBe(200);
   expect(await response.json()).toEqual({doctors:[{id:10,name:"doctorA"}],blocks:[{id:"1",providerId:10,reason:"synthetic"}],canManage:false});
   expect((await GET(request("GET",date+"&providerId=11"))).status).toBe(403);
   u.permissions.canViewAppointments=false;
   expect((await GET(request("GET",date))).status).toBe(403);
 });
 it("uses a distinct admin management grant and preserves read-only panel data",async()=>{
   const u=fixture("admin",{canViewAppointments:true,canEditOperationalSettings:true,canEditAppointments:true,canManageProviderBlocks:false});
   const create=()=>POST(request("POST","",{providerId:10,startsAt:"2026-12-25T10:00:00Z",endsAt:"2026-12-25T11:00:00Z",reason:"synthetic"}));
   expect((await create()).status).toBe(403);expect((await DELETE(request("DELETE","/1"),context)).status).toBe(403);
   const readonly=await (await GET(request("GET",date))).json();expect(readonly.canManage).toBe(false);
   expect(h.create).not.toHaveBeenCalled();expect(h.cancel).not.toHaveBeenCalled();
   u.permissions.canManageProviderBlocks=true;
   expect((await create()).status).toBe(201);expect((await DELETE(request("DELETE","/1"),context)).status).toBe(200);
   fixture("reception",{canManageProviderBlocks:true});expect((await create()).status).toBe(403);
 });
});
