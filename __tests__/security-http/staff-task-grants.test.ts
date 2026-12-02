import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";

let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
let browser: Browser, owner: BrowserContext;
beforeAll(async () => {
  fixture = await staffAccessFixture();
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  owner = await fixture.signIn(browser, fixture.owner.username);
});
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

async function change(id: number, grants: Record<string, boolean>) {
  const current = await owner.request.get(`/api/staff-access/${id}`);
  expect(current.status()).toBe(200);
  const { revision } = await current.json();
  const result = await owner.request.patch(`/api/staff-access/${id}`, { headers: { Origin: fixture.origin },
    data: { grants, expectedRevision: revision, reason: "مراجعة صلاحية الموظف لتنفيذ مهامه" } });
  expect(result.status(), await result.text()).toBe(200);
}

it("admits a linked worker to their tasks and withdraws an administrator's open task print page", async () => {
  const worker = await fixture.addStaff("assistant", "task-worker", "مساعد المهام التجريبي");
  const reviewer = await fixture.addStaff("admin", "task-reviewer", "مراجع المهام التجريبي");
  const acting = await fixture.signIn(browser, worker.username);
  const reviewing = await fixture.signIn(browser, reviewer.username);
  const staffed = await owner.request.post("/api/hr/staff", { headers: { Origin: fixture.origin },
    data: { fullName: "Synthetic worker", jobTitle: "Assistant", department: "assistants",
      workStatus: "active", contractKind: "commission", hireDate: null, endDate: null, phone: null, note: null } });
  expect(staffed.status(), await staffed.text()).toBe(201);
  const employee = await staffed.json();
  await fixture.db.query("UPDATE hr_staff SET user_id=$1 WHERE id=$2", [worker.id, employee.id]);
  const make = async (title: string, isPrivate: boolean) => {
    const response = await owner.request.post("/api/tasks", { headers: { Origin: fixture.origin }, data: {
      title, isPrivate, priority: "normal", description: "Synthetic task", assigneeStaffId: isPrivate ? null : employee.id,
    } });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).id as number;
  };
  const id = await make("Synthetic assigned task", false);
  const other = await make("Synthetic private task", true);
  await change(worker.id, { "tasks.view": true, "tasks.work": true });
  const page = await acting.newPage();
  await page.goto("/hr/tasks");
  await page.getByText("Synthetic assigned task", { exact: true }).click();
  await page.getByRole("dialog").waitFor();
  expect(await page.getByRole("link", { name: "طباعة كشف المهام" }).count()).toBe(0);
  expect((await acting.request.get(`/api/tasks/${other}`)).status()).toBe(404);
  const detail = await acting.request.get(`/api/tasks/${id}`);
  expect(await detail.json()).toMatchObject({ permissions: { canWork: true, canManage: false, canCancel: false, canLink: false } });
  const comment = () => acting.request.post(`/api/tasks/${id}/comments`, {
    headers: { Origin: fixture.origin }, data: { body: "Synthetic assignee comment" },
  });
  expect((await comment()).status()).toBe(201);
  await change(worker.id, { "tasks.work": false });
  expect((await comment()).status()).toBe(403);
  expect((await acting.request.get(`/api/tasks/${id}`)).status()).toBe(200);
  expect((await acting.request.get("/api/hr/staff")).status()).toBe(403);
  await change(worker.id, { "tasks.view": false });
  expect((await acting.request.get(`/api/tasks/${id}`)).status()).toBe(403);
  const print = await reviewing.newPage();
  await print.goto("/print/hr/tasks?scope=team");
  await print.getByText("Synthetic assigned task", { exact: true }).waitFor();
  expect(await print.getByText("Synthetic private task", { exact: true }).count()).toBe(0);
  await change(reviewer.id, { "tasks.print": false });
  const [refused] = await Promise.all([
    print.waitForResponse(response => response.request().isNavigationRequest() && new URL(response.url()).pathname === "/print/hr/tasks"),
    print.getByRole("button", { name: "اطبع", exact: true }).click(),
  ]);
  expect(refused.status()).toBe(404);
  expect(await refused.text()).not.toContain("Synthetic assigned task");
});
