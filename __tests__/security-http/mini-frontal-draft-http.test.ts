import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium } from "playwright";
import sharp from "sharp";
import { it, expect } from "vitest";
import { authedGet, authedMutation, baseUrl, harness, TEST_USERS } from "./_server";

const syntheticRaster = "iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4CAIAAABD1OhwAAAB0UlEQVR4nO3OAQnAMAADsEqZgXm4f1U3USiMQAQk537wjMwHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEU/ZCN+hQZ12vBAAAAAElFTkSuQmCC";

it("preserves separate frontal drafts per image across general saves and rejects a photo from another case", async () => {
  const h = await harness(), url = new URL(h.seeded.dbUrl);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(url.hostname);
  expect(url.pathname).toBe("/aqlan_sec_http");
  const db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  try {
    const doctor = (await db.query("SELECT party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username])).rows[0].party_id;
    const patient = (await db.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,'Synthetic facial trace',$2) RETURNING id",
      [`QA-FRONTAL-${randomUUID()}`, doctor])).rows[0].id;
    const newCase = async (date: string, status: "active" | "completed") => (await db.query(`INSERT INTO ortho_cases(patient_id,status,start_date,created_by,responsible_doctor_id)
      VALUES($1,$5,$2,$3,$4) RETURNING id`, [patient,date,TEST_USERS.doctorA.username,doctor,status])).rows[0].id;
    const caseId = await newCase("2025-01-01","active"), otherCase = await newCase("2024-01-02","completed");
    const original = Buffer.from(syntheticRaster,"base64");
    const cropped = await sharp(original).extract({left:19, top:11, width:125, height:73}).png().toBuffer();
    const rotated = await sharp(cropped).rotate(90).png().toBuffer();
    const upload = async (target: number, title: string, parent?: number) => {
      const form = new FormData();
      form.set("file", new Blob([Uint8Array.from(parent ? rotated : original)],{type:"image/png"}), `${title}.png`);
      for (const [k,v] of Object.entries({kind:"photo",title,orthoCaseId:String(target),photoStage:"initial",photoView:"extraoral_frontal"})) form.set(k,v);
      if (parent) form.set("parentDocumentId", String(parent));
      const response = await fetch(`${baseUrl}/api/patients/${patient}/documents`,{
        method:"POST", headers:{Origin:baseUrl,Cookie:h.sessions.doctorA.cookie},body:form,
      });
      expect(response.status,await response.clone().text()).toBe(201);
      return (await response.json()).id;
    };
    const first = await upload(caseId,"synthetic-frontal-one");
    const second = await upload(caseId,"synthetic-frontal-two");
    const elsewhere = await upload(otherCase,"synthetic-frontal-other");
    const altered = await upload(caseId,"synthetic-frontal-edited",first);
    const path = `/api/ortho/workspace/${patient}?orthoCaseId=${caseId}`;
    const calibration = {first:{x:.1,y:.8},second:{x:.3,y:.8},measuredMm:24,reference:"Synthetic ruler"};
    const call = (doc: number, expectedRevision: number, glabellaY=.3, actor=h.sessions.doctorA) =>
      authedMutation(path,actor,"POST",JSON.stringify({operation:"append-frontal-draft",expectedRevision,frontal:{
        documentId:doc,stage:"T0",view:"extraoral_frontal",
        landmarks:{Tr:{x:.5,y:.1},G:{x:.5,y:glabellaY},Sn:{x:.5,y:.5},MeS:{x:.5,y:.7},
          PuR:{x:.33,y:.35},PuL:{x:.67,y:.35},ChR:{x:.36,y:.61},ChL:{x:.64,y:.65},MidDental:{x:.55,y:.64}},
        calibration:doc===first ? calibration : null,
      }}));
    expect((await call(elsewhere,0)).status).toBe(404);
    expect((await call(altered,0)).status).toBe(404);
    expect((await call(first,0,.3,h.sessions.reception)).status).toBe(403);
    const r1=await call(first,0), r2=await call(second,1,.2);
    expect(r1.status,await r1.clone().text()).toBe(201);
    expect(r2.status,await r2.clone().text()).toBe(201);
    expect((await call(first,1)).status).toBe(409);
    expect((await authedGet(path,h.sessions.reception)).status).toBe(403);
    const record=(await (await authedGet(path,h.sessions.doctorA)).json()).workspace;
    const drafts=record.orthoCoreCase.miniFrontalDrafts;
    expect(drafts).toHaveLength(2);
    expect(drafts.map((entry:{documentId:number})=>entry.documentId)).toEqual([second,first]);
    expect(drafts[1].metrics[0]).toMatchObject({value:33.3});
    expect(drafts[0].metrics[0]).toMatchObject({value:16.7});
    expect(drafts[1]).toMatchObject({documentId:first,imageWidth:240,imageHeight:120,calibration});
    expect(drafts[1].metrics).toContainEqual(expect.objectContaining({key:"MIDLINE_SHIFT_PHOTO",value:6}));
    expect(drafts[1].metrics.find((m:{key:string})=>m.key==="COMMISSURE_CANT")?.value).toBeGreaterThan(0);
    expect(drafts[0].metrics).toContainEqual(expect.objectContaining({key:"MIDLINE_SHIFT_PHOTO",value:null,unavailable:"calibration"}));
    expect(drafts[0].calibration).toBeNull();
    const general=await authedMutation(path,h.sessions.doctorA,"PUT",JSON.stringify({expectedRevision:2,
      workspace:{orthoCoreCase:{...record.orthoCoreCase,miniFrontalDrafts:[]}}}));
    expect(general.status,await general.clone().text()).toBe(200);
    const after=(await (await authedGet(path,h.sessions.doctorA)).json()).workspace;
    expect(after.orthoCoreCase.miniFrontalDrafts).toEqual(drafts);
    expect(after.approvedAnalyses).toEqual([]);
    const other=(await (await authedGet(`/api/ortho/workspace/${patient}?orthoCaseId=${otherCase}`,h.sessions.doctorA)).json()).workspace;
    expect(other.orthoCoreCase?.miniFrontalDrafts ?? []).toEqual([]);
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    try {
      const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
      const [name,...value] = h.sessions.doctorA.cookie.split("=");
      await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        return url.origin === baseUrl || url.protocol === "blob:" ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho&orthoTab=analysis`);
      const panel = page.getByRole("region",{name:"تحليل صورة الوجه الأمامية"});
      const select = panel.getByLabel("الصورة الأمامية المسجلة");
      await select.waitFor();
      expect(await select.locator("option").count()).toBe(2);
      await select.selectOption({value:String(first)});
      const photo = panel.getByTestId("mini-frontal-raster");
      await photo.locator("img").evaluate((img: HTMLImageElement) => img.decode());
      const button = panel.getByRole("button",{name:/G .*المقطب/});
      await button.click();
      await photo.focus();
      await photo.press("Shift+ArrowDown");
      const save = panel.getByRole("button",{name:"حفظ مسودة صورة الوجه"});
      await save.click();
      await panel.getByRole("status").filter({hasText:"حُفظت المسودة"}).waitFor();
      await page.reload();
      await select.waitFor();
      await select.selectOption({value:String(first)});
      await panel.getByText("آخر مسودة محفوظة لهذه الصورة").waitFor();
      await select.selectOption({value:String(second)});
      await panel.getByText("آخر مسودة محفوظة لهذه الصورة").waitFor();
      const final = (await (await authedGet(path,h.sessions.doctorA)).json()).workspace.orthoCoreCase.miniFrontalDrafts;
      expect(final.map((entry:{documentId:number})=>entry.documentId)).toEqual([first,second,first]);
      expect(final[0].landmarks.G.y).toBeCloseTo(.3+5/120,5);
      expect(final[1]).toEqual(drafts[0]);
      expect(final[0]).toMatchObject({imageWidth:240,imageHeight:120,calibration});
      expect(final[0].landmarks).toMatchObject({PuR:drafts[1].landmarks.PuR,PuL:drafts[1].landmarks.PuL,MidDental:drafts[1].landmarks.MidDental});
      const bytes = async (id:number) => {
        const response = await authedGet(`/api/documents/${id}`,h.sessions.doctorA);
        expect(response.status).toBe(200);
        return Buffer.from(await response.arrayBuffer());
      };
      expect((await bytes(first)).equals(original)).toBe(true);
      expect((await bytes(altered)).equals(rotated)).toBe(true);
      expect(await sharp(rotated).metadata()).toMatchObject({width:73,height:125});
    } finally { await browser.close(); }
  } finally { await db.end(); }
}, 150_000);
