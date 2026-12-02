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

it("permits a delegated employee to print a saved prescription, withdraws an open print tab, and separates issuance and imaging", async () => {
  const employee = await fixture.addStaff("cashier", "rx-print", "موظف طباعة الوصفات");
  const doctor = await fixture.addStaff("doctor", "rx-doctor", "طبيب خارج نطاق المريض");
  const subject = await fixture.signIn(browser, employee.username);
  const clinician = await fixture.signIn(browser, doctor.username);
  const { rows: [patient] } = await fixture.db.query(
    "INSERT INTO patients(patient_number,full_name,medical_alert) VALUES ('SYN-RX-SAVED','Synthetic print patient','SYN-VITALS-OUTSIDE-PRINT') RETURNING id",
  );
  const { rows: [rx] } = await fixture.db.query(`INSERT INTO prescriptions(patient_id,diagnosis,instructions_lang,items,created_by)
    VALUES ($1,'Synthetic diagnosis','both',$2::jsonb,'SYN-PRESCRIBER') RETURNING id`,
    [patient.id, JSON.stringify([{name:"SyntheticDrug",dose:"Synthetic dose",form:"",frequency:"",duration:"",instructions:"",instructionsEn:""}])]);
  const direct = `/print/prescription/${patient.id}?rx=${rx.id}`;
  const views = `/api/patients/${patient.id}/prescriptions`;
  const printKey = "clinical.prescriptions.print", viewKey = "clinical.prescriptions.view";
  const grant = async (grants: Record<string, boolean>) => {
    const path = `/api/staff-access/${employee.id}`;
    const target = await owner.request.get(path);
    const { revision } = await target.json();
    const saved = await owner.request.patch(path, { headers: { Origin: fixture.origin },
      data: { expectedRevision: revision, grants, reason: "مراجعة طباعة وصفة محفوظة" } });
    expect(saved.status(), await saved.text()).toBe(200);
  };
  const log = (who: BrowserContext) => who.request.post("/api/print-log", { headers: { Origin: fixture.origin },
    data: { docType: "prescription", docId: rx.id } });
  await grant({ [viewKey]: true });
  expect((await subject.request.get(views)).status()).toBe(200);
  expect((await subject.request.get(direct, {maxRedirects:0})).status()).not.toBe(200);
  expect((await log(subject)).status()).toBe(403);
  expect((await clinician.request.get(direct)).status()).toBe(404);
  expect((await log(clinician)).status()).toBe(404);
  await grant({ [printKey]: true });
  const page = await subject.newPage();
  await page.goto("/staff-clinic");
  await page.getByRole("combobox", {name:"العملية"}).selectOption("prescriptions");
  await page.getByLabel("رقم ملف المريض").fill("SYN-RX-SAVED");
  await page.getByRole("button", {name:"عرض", exact:true}).click();
  const link = page.getByRole("link", {name:"طباعة الوصفة المحفوظة",exact:true});
  await link.waitFor();
  expect(await link.getAttribute("href")).toBe(direct);
  const [print] = await Promise.all([page.waitForEvent("popup"),link.click()]);
  await print.getByText(/1\. SyntheticDrug/).waitFor();
  expect(await print.getByText("SYN-VITALS-OUTSIDE-PRINT",{exact:true}).count()).toBe(0);
  expect(await print.getByText("اسم الطبيب غير موثق في الوصفة المحفوظة",{exact:true}).count()).toBe(1);
  expect(await print.getByText(employee.username,{exact:true}).count()).toBe(0);
  expect((await subject.request.post("/api/prescriptions", {headers:{Origin:fixture.origin},data:{patientId:patient.id}})).status()).toBe(403);
  expect((await subject.request.get(`/api/patients/${patient.id}/documents`)).status()).toBe(403);
  expect((await subject.request.get("/api/export?table=prescriptions")).status()).toBe(403);
  await print.evaluate(() => { document.body.dataset.testPrints="0"; window.print=()=>{document.body.dataset.testPrints=String(Number(document.body.dataset.testPrints)+1);}; });
  const press = async () => {
    const [reply] = await Promise.all([print.waitForResponse(r=>new URL(r.url()).pathname==="/api/print-log"),print.getByRole("button",{name:"اطبع",exact:true}).click()]);
    return reply;
  };
  expect(await (await press()).json()).toMatchObject({reprint:false,previous:0});
  await expect.poll(()=>print.locator("body").getAttribute("data-test-prints")).toBe("1");
  const replies = await Promise.all([log(subject),log(subject)]);
  expect((await Promise.all(replies.map(reply=>reply.json()))).map(body=>body.previous).sort()).toEqual([1,2]);
  // A request waiting to allocate a copy must observe an already committed withdrawal.
  await fixture.db.query("BEGIN");
  let waiting: ReturnType<typeof log> | undefined;
  try {
    await fixture.db.query("SELECT pg_advisory_xact_lock(hashtextextended('aqlan:prescription-print:' || $1::text, 0))", [rx.id]);
    waiting = log(subject);
    await expect.poll(async () => (await fixture.db.query(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked"
    )).rows[0].blocked).toBe(true);
    await grant({ [printKey]: false });
  } finally {
    await fixture.db.query("ROLLBACK");
  }
  expect((await waiting!).status()).toBe(403);
  expect((await press()).status()).toBe(403);
  await print.locator(".print-actions").getByRole("alert").waitFor();
  expect(await print.locator("body").getAttribute("data-test-prints")).toBe("1");
  expect((await subject.request.get(views)).status()).toBe(200);
  expect((await subject.request.get(direct, {maxRedirects:0})).status()).not.toBe(200);
  expect((await fixture.db.query("SELECT COUNT(*)::int AS n FROM document_prints WHERE doc_type='prescription' AND doc_id=$1",[String(rx.id)])).rows).toEqual([{n:3}]);
  expect((await fixture.db.query("SELECT COUNT(*)::int AS n FROM audit_log WHERE action='document.reprint' AND entity='prescription' AND entity_id=$1",[String(rx.id)])).rows).toEqual([{n:2}]);
});
