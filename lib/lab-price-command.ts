import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, createLabPricingRule, deleteLabPricingRule, findUserByUsername, getLabService, getPool, insertAuditRow, listLabPricingRules, updateLabPricingRule, type DbClient } from "./db";
import type { LabPricingRule } from "./lab";
import { isCurrency, parseAmount, type Currency } from "./money";
import { clinicDateString } from "./schedule";
import { labPriceEditVisible } from "./staff-access-lab";
import { staffActionVisible } from "./staff-access-types";
import type { SessionPayload } from "./auth";
import { revalidateSessionInTransaction } from "./session";
import { withTransaction } from "./transactions";
import { privateLabJson } from "./lab-directory-access";
import { JSON_BODY_LIMIT_BYTES } from "./security-limits";
import { bodyErrorResponse, readJsonBody } from "./http-body";

class LabPricingRefusal extends Error {
  constructor(readonly code: "invalid_lab_pricing" | "lab_pricing_not_found", readonly status: 400 | 404 | 409, message: string, readonly field?: string) {
    super(message);
    this.name = "LabPricingRefusal";
  }
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const invalid = (message: string, field?: string) => new LabPricingRefusal("invalid_lab_pricing", 400, message, field);
const notFound = (message = "قاعدة التسعير غير موجودة.") => new LabPricingRefusal("lab_pricing_not_found", 404, message);

function positiveId(raw: unknown, field: string, message: string): number {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647) throw invalid(message, field);
  return value;
}
function realDate(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !DATE.test(raw.trim())) throw invalid("تاريخ غير صالح (الصيغة: YYYY-MM-DD).", field);
  const value = raw.trim();
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw invalid("تاريخ غير صالح.", field);
  return value;
}
/** Whole minor units: `costMinor` as an integer, or `cost` as text in the rule's currency. */
function amount(body: Record<string, unknown>, currency: Currency): number {
  const raw = body.costMinor;
  const minor = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  const value = raw === undefined ? parseAmount(String(body.cost ?? ""), currency) : minor;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalid("يرجى إدخال مبلغ صالح للخدمة.", "cost");
  return value;
}

export function fullLabPriceRow(rule: LabPricingRule) {
  const { id, partyId, partyName, labServiceId, serviceName, costMinor, costCurrency, effectiveFrom, effectiveTo, note, createdBy, createdAt } = rule;
  return { id, partyId, partyName, labServiceId, serviceName, costMinor, costCurrency, effectiveFrom, effectiveTo, note, createdBy, createdAt };
}

async function projectWrittenRule(rule: LabPricingRule, session: SessionPayload, client: DbClient) {
  const legacy = session.role === "admin" || (session.role === "doctor" && (await findUserByUsername(session.username, client))?.permissions?.canViewCostPrices === true);
  // A compact price-list grant cannot reveal stored notes, who entered the price, or the rest of a rule.
  return legacy && staffActionVisible(session, "finance.lab-price-list.view", true) ? fullLabPriceRow(rule) : { id: rule.id };
}

export async function labPriceCommand(session: SessionPayload | null, request: Request, id?: string) {
  if (!session) return privateLabJson({ message: "انتهت الجلسة." }, 401);
  if (!labPriceEditVisible(session)) return privateLabJson({ message: "غير مصرّح بتعديل قواعد أسعار المختبر." }, 403);
  try {
    const body = request.method === "DELETE" ? {} : await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("طلب غير صالح.");
    const input = body as Record<string, unknown>;
    return await withTransaction(getPool(), async client => {
      const current = await revalidateSessionInTransaction(session, client);
      if (!current || !labPriceEditVisible(current)) return privateLabJson({ message: "غير مصرّح بتعديل قواعد أسعار المختبر." }, 403);
      if (id === undefined) return privateLabJson(await create(client, current, input), 201);
      if (request.method === "DELETE") return privateLabJson(await remove(client, current, id));
      return privateLabJson(await update(client, current, id, input));
    });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof LabPricingRefusal) return privateLabJson({ message: error.message }, error.status);
    if (error instanceof SyntaxError) return privateLabJson({ message: "طلب غير صالح." }, 400);
    return NextResponse.json({ message: "تعذّر حفظ قاعدة التسعير." }, { status: 500 });
  }
}
async function lockPair(client: DbClient, partyId: number, labServiceId: number) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('lab-pricing:' || $1::text || ':' || $2::text))", [partyId, labServiceId]);
}
async function ruleById(client: DbClient, id: number, partyId: number, labServiceId: number): Promise<LabPricingRule | null> {
  return (await listLabPricingRules(partyId, labServiceId, client)).find(rule => rule.id === id) ?? null;
}

async function create(client: DbClient, identity: SessionPayload, body: Record<string, unknown>) {
  const partyId = positiveId(body.partyId, "partyId", "يرجى اختيار المختبر أولًا.");
  const labServiceId = positiveId(body.labServiceId, "labServiceId", "يرجى اختيار خدمة المختبر من الدليل.");
  const effectiveFrom = body.effectiveFrom === undefined ? clinicDateString(new Date(), CLINIC_TIME_ZONE) : realDate(body.effectiveFrom, "effectiveFrom");
  const effectiveTo = body.effectiveTo === undefined || body.effectiveTo === null || body.effectiveTo === "" ? null : realDate(body.effectiveTo, "effectiveTo");
  if (effectiveTo !== null && effectiveTo < effectiveFrom) throw invalid("تاريخ انتهاء السريان يجب ألا يسبق تاريخ التفعيل.", "effectiveTo");
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 300) : null;
  const closePrevious = body.closePreviousRule === true;
  await lockPair(client, partyId, labServiceId);
  const { rows: [lab] } = await client.query<{ name: string; currency: Currency }>("SELECT name, COALESCE(currency, 'YER') AS currency FROM parties WHERE id = $1 AND kind = 'lab' FOR SHARE", [partyId]);
  if (!lab) throw notFound("المختبر المحدد غير موجود.");
  const costCurrency = body.costCurrency ?? lab.currency;
  if (!isCurrency(costCurrency)) throw invalid("العملة غير صالحة.", "costCurrency");
  const costMinor = amount(body, costCurrency);
  const service = await getLabService(labServiceId, client);
  if (!service) throw notFound("خدمة المختبر المحددة غير موجودة في الدليل.");
  // Closing the previous rule and creating the new one commit together.
  const closed = closePrevious ? (await client.query<{ id: number }>(
    `UPDATE lab_pricing_rules SET effective_to = ($3::date - INTERVAL '1 day')
      WHERE party_id = $1 AND lab_service_id = $2 AND effective_from < $3::date
        AND (effective_to IS NULL OR effective_to >= $3::date) RETURNING id`,
    [partyId, labServiceId, effectiveFrom])).rows.map(row => row.id) : [];
  const created = await createLabPricingRule({ partyId, labServiceId, costMinor, costCurrency, effectiveFrom, effectiveTo, note, createdBy: identity.username }, client);
  await insertAuditRow(client, {
    action: "lab_pricing.create", entity: "lab_pricing_rule", entityId: created.id,
    entityLabel: `${lab.name} — ${service.name}`,
    details: { id: created.id, partyId, labName: lab.name, labServiceId, serviceName: service.name, costMinor, costCurrency, effectiveFrom, effectiveTo, note, closedRules: closed },
    actor: identity.username, actorRole: identity.role,
  });
  return { rule: await projectWrittenRule(created, identity, client) };
}

async function update(client: DbClient, identity: SessionPayload, rawId: string, body: Record<string, unknown>) {
  const id = positiveId(rawId, "id", "معرّف قاعدة التسعير غير صالح.");
  if (body.costCurrency !== undefined && body.cost === undefined && body.costMinor === undefined) {
    throw invalid("تغيير العملة يتطلب إعادة كتابة المبلغ بالعملة الجديدة.", "cost");
  }
  const { rows: [row] } = await client.query<{ party_id: number; lab_service_id: number }>(
    "SELECT party_id, lab_service_id FROM lab_pricing_rules WHERE id = $1", [id]);
  if (!row) throw notFound();
  await lockPair(client, row.party_id, row.lab_service_id);
  const before = await ruleById(client, id, row.party_id, row.lab_service_id);
  if (!before) throw notFound();
  await client.query("SELECT id FROM lab_pricing_rules WHERE id = $1 FOR UPDATE", [id]);
  const patch: Parameters<typeof updateLabPricingRule>[1] = {};
  if (body.costCurrency !== undefined) {
    if (!isCurrency(body.costCurrency)) throw invalid("العملة غير صالحة.", "costCurrency");
    patch.costCurrency = body.costCurrency;
  }
  if (body.cost !== undefined || body.costMinor !== undefined) patch.costMinor = amount(body, patch.costCurrency ?? before.costCurrency);
  if (body.effectiveFrom !== undefined) patch.effectiveFrom = realDate(body.effectiveFrom, "effectiveFrom");
  if (body.effectiveTo !== undefined) patch.effectiveTo = body.effectiveTo === null || body.effectiveTo === "" ? null : realDate(body.effectiveTo, "effectiveTo");
  if (body.note !== undefined) patch.note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 300) : null;
  const from = patch.effectiveFrom ?? before.effectiveFrom;
  const to = patch.effectiveTo !== undefined ? patch.effectiveTo : before.effectiveTo;
  if (to !== null && to < from) throw invalid("تاريخ انتهاء السريان يجب ألا يسبق تاريخ التفعيل.", "effectiveTo");
  const updated = await updateLabPricingRule(id, patch, client);
  if (!updated) throw notFound();
  await insertAuditRow(client, {
    action: "lab_pricing.update", entity: "lab_pricing_rule", entityId: id,
    entityLabel: `${updated.partyName ?? ""} — ${updated.serviceName ?? ""}`,
    details: { id, before: { costMinor: before.costMinor, costCurrency: before.costCurrency, effectiveFrom: before.effectiveFrom, effectiveTo: before.effectiveTo, note: before.note }, changes: patch },
    actor: identity.username, actorRole: identity.role,
  });
  return { rule: await projectWrittenRule(updated, identity, client) };
}

async function remove(client: DbClient, identity: SessionPayload, rawId: string) {
  const id = positiveId(rawId, "id", "معرّف قاعدة التسعير غير صالح.");
  const { rows: [row] } = await client.query<{ party_id: number; lab_service_id: number }>("SELECT party_id, lab_service_id FROM lab_pricing_rules WHERE id = $1", [id]);
  if (!row) throw notFound();
  await lockPair(client, row.party_id, row.lab_service_id);
  const before = await ruleById(client, id, row.party_id, row.lab_service_id);
  if (!before || !await deleteLabPricingRule(id, client)) throw notFound();
  await insertAuditRow(client, {
    action: "lab_pricing.delete", entity: "lab_pricing_rule", entityId: id,
    entityLabel: `${before.partyName ?? ""} — ${before.serviceName ?? ""}`,
    details: { id, partyId: before.partyId, labServiceId: before.labServiceId, costMinor: before.costMinor, costCurrency: before.costCurrency, effectiveFrom: before.effectiveFrom, effectiveTo: before.effectiveTo },
    actor: identity.username, actorRole: identity.role,
  });
  return { ok: true as const };
}
