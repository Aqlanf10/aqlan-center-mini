import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { bindTestStaffOwner } from "./_staff-owner-proof";
import { createSessionToken, SESSION_COOKIE, sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import * as db from "../../lib/db";
import { requireSession } from "../../lib/session";
import { GET } from "../../app/api/reports/route";
import PrintReport from "../../app/print/report/page";
import { readExpensePayees } from "../../lib/staff-expense-report-access";

vi.mock("server-only", () => ({}));
const jar = vi.hoisted(() => ({ token:"" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({get:(key: string) => key === SESSION_COOKIE && jar.token ? {value:jar.token} : undefined}),
  headers: async () => new Headers(),
}));
let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let assistant: SessionPayload;
let admin: SessionPayload;
const keys = { view:"finance.expense-payees.view", print:"finance.expense-payees.print", export:"finance.expense-payees.export" };
const range = new URLSearchParams({report:"expense-payees", preset:"custom", from:"2027-01-01", to:"2028-12-31", currency:"SAR"});
const api = (params: URLSearchParams) => GET(new Request("http://127.0.0.1/api/reports?" + params));
const file = (format:string, extra: Record<string,string> = {}) => api(new URLSearchParams({...Object.fromEntries(range),format,...extra}));
const print = () => PrintReport({searchParams:Promise.resolve(Object.fromEntries(range))});
const login = (who: SessionPayload) => { jar.token = createSessionToken(who); };
async function grants(who: SessionPayload, overrides: Record<string,boolean>) {
  await fixture.source.query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1",[who.userId,JSON.stringify({revision:1,overrides,delegable:[]})]);
}

beforeAll(async () => {
  fixture = await openBackupTimestampFixture(process.env);
  vi.stubEnv("DATABASE_URL",fixture.source.options.connectionString!);
  vi.stubEnv("SKIP_SEED","true");
  vi.stubEnv("SESSION_SECRET","synthetic-expense-report-authority-verification");
  await db.ensureSchema();
  async function create(role:string, username:string): Promise<SessionPayload> {
    const {rows:[user]} = await fixture.source.query("INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$1,'synthetic-disabled',$2) RETURNING id",[username,role]);
    return {username,role,userId:user.id,credentialVersion:sessionCredentialVersion("synthetic-disabled"),expiresAt:Date.now()+3600_000};
  }
  admin = await create("admin","SYN-expenses-admin");
  assistant = await create("assistant","SYN-expenses-assistant");
  const owner = await create("admin","SYN-expenses-owner");
  bindTestStaffOwner(owner.userId, owner.credentialVersion!);
  const {rows:[shift]} = await fixture.source.query("INSERT INTO cashier_shifts(opened_by) VALUES('synthetic') RETURNING id");
  for (const [reference,currency,at] of [["SYN-IN-SAR","SAR","2027-08-08"],["SYN-OTHER-CURRENCY","YER","2027-08-08"],["SYN-OUTSIDE","SAR","2029-01-02"]]) {
    await fixture.source.query(`INSERT INTO expenses(voucher_number,shift_id,category,payee_text,currency,amount_minor,exchange_rate,base_amount_minor,base_currency,created_at,note)
      VALUES($1,$2,'rent','Synthetic payee',$3,100,1,100,$3,$4,'Synthetic private memo')`,[reference,shift.id,currency,at+"T12:00:00Z"]);
  }
});
afterAll(async () => {
  try { await db.resetPoolForTesting(); } finally { vi.unstubAllEnvs(); await fixture?.close(); }
});

it("preserves the legacy administrator's limited report, print and both files, with exact dates, rows and columns", async () => {
  login(admin);
  const result = await api(range);
  expect(result.status).toBe(200);
  const data = (await result.json()).result;
  expect(data.rows.map((row:{reference:string}) => row.reference)).toEqual(["SYN-IN-SAR"]);
  expect(data.expenseFilterOptions.payees).toHaveLength(2);
  expect(await print()).toBeTruthy();
  for (const format of ["csv","xls"]) {
    const response = await file(format,{columns:"reference,currency",expenseRecipient:data.expenseFilterOptions.payees[0].value});
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(`attachment; filename="expense-payees.${format}"`);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const content = await response.text();
    expect(content).toContain("SYN-IN-SAR");
    for (const hidden of ["SYN-OTHER-CURRENCY","SYN-OUTSIDE","Synthetic private memo","Synthetic payee"]) expect(content).not.toContain(hidden);
  }
  expect((await file("csv",{to:"2029-01-01"})).status).toBe(400);
  expect((await file("html")).status).toBe(400);
  const duplicate = new URLSearchParams(range); duplicate.append("format","csv"); duplicate.append("format","xls");
  expect((await api(duplicate)).status).toBe(400);
});

it("reads fresh named grants on every report, attachment and print request without unlocking any neighboring report", async () => {
  login(assistant);
  expect((await api(range)).status).toBe(403);
  await grants(assistant,{[keys.view]:true});
  expect((await api(range)).status).toBe(200);
  for (const format of ["csv","xls"]) expect((await file(format)).status).toBe(403);
  await expect(print()).rejects.toThrow();
  for (const report of ["options","daily-outflow","monthly","daily"]) expect((await api(new URLSearchParams({report}))).status).toBe(403);
  await grants(assistant,{[keys.view]:true,[keys.export]:true});
  expect((await file("csv")).status).toBe(200);
  await expect(print()).rejects.toThrow();
  const earlier = (await requireSession())!;
  await grants(assistant,{[keys.view]:true,[keys.print]:true});
  expect(await print()).toBeTruthy();
  expect((await file("xls")).status).toBe(403);
  await expect(readExpensePayees(earlier,range,"export")).rejects.toMatchObject({status:403});
  await grants(assistant,{[keys.print]:true,[keys.export]:true});
  expect((await api(range)).status).toBe(403);
  expect((await file("csv")).status).toBe(403);
  await expect(print()).rejects.toThrow();
  login(admin);
  await grants(admin,{[keys.view]:true,[keys.print]:false,[keys.export]:false});
  expect((await api(range)).status).toBe(200);
  expect((await file("csv")).status).toBe(403);
  await expect(print()).rejects.toThrow();
});
