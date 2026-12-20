import { beforeEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  requireSession: vi.fn(), hasLiveStaffRolePermission: vi.fn(), deleteLabOrder: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: boundary.requireSession }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: boundary.hasLiveStaffRolePermission,
  staffRolePermissionDenied: () => new Response(null, {status:403}),
}));
vi.mock("@/lib/db", () => ({ deleteLabOrder: boundary.deleteLabOrder }));
import { DELETE } from "../app/api/lab/[id]/route";

const remove = (reason = "Synthetic erroneous draft") => DELETE(new Request("http://synthetic.invalid/api/lab/1", {
  method:"DELETE", headers:{"Content-Type":"application/json"}, body:JSON.stringify({reason}),
}), {params:Promise.resolve({id:"1"})});

beforeEach(() => {
  vi.resetAllMocks();
  boundary.requireSession.mockResolvedValue({username:"synthetic-admin",role:"admin"});
  boundary.hasLiveStaffRolePermission.mockResolvedValue(true);
});

it("preserves the settled response and uses conflict for protected history", async () => {
  for (const reason of ["protected_history","settled"]) {
    boundary.deleteLabOrder.mockResolvedValueOnce({ok:false,reason});
    const result = await remove();
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({message:expect.any(String)});
  }
});

it("requires the existing admin entitlement and reason before calling the writer", async () => {
  boundary.requireSession.mockResolvedValueOnce({username:"synthetic-doctor",role:"doctor"});
  expect((await remove()).status).toBe(403);
  boundary.hasLiveStaffRolePermission.mockResolvedValueOnce(false);
  expect((await remove()).status).toBe(403);
  expect((await remove("")).status).toBe(400);
  expect(boundary.deleteLabOrder).not.toHaveBeenCalled();
  expect(boundary.hasLiveStaffRolePermission).toHaveBeenCalledWith(expect.anything(),"canCancelLabOrders");
});

it("preserves successful erroneous-draft cleanup with the same audited actor and reason", async () => {
  boundary.deleteLabOrder.mockResolvedValueOnce({ok:true});
  expect((await remove()).status).toBe(200);
  expect(boundary.deleteLabOrder).toHaveBeenCalledWith(1, {
    actor:"synthetic-admin",actorRole:"admin",reason:"Synthetic erroneous draft",
  });
});

