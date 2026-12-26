import { commissionTimeKey, commissionTimestampIso } from "../commission-time";
import { withTransaction } from "../transactions";
import { type DoctorCommissionConfig, parseDoctorCommissionConfig } from "../doctor-permissions";
import type { Currency } from "../money";
import type { PartyKind } from "../expenses";
import { type DbClient, getPool, recordAudit, type DbPool, ensureSchema, type Party, type PartyRow, PARTY_COLUMNS, toParty } from "../db";

// ─── (P0-1) سجل سياسة عمولة الطبيب الزمني ─────────────────────────────────────
//
// مصدرا الإعداد الحيّان يبقيان كما هما (الشاشات تقرؤهما): نسبة الجهة
// `parties.commission_percent` وإعداد المستخدم المتقدّم `users.commission_config`.
// لكن **التقرير لا يقرؤهما**: يقرأ `doctor_commission_history` — لقطةً كاملة لكل
// تغيير بسريانٍ من لحظته. وكل كتابةٍ على أيٍّ من المصدرين تمرّ من هنا، في معاملةٍ
// واحدة مع سطر التاريخ، ثم يُدوَّن التغيير في التدقيق بقيمته قبل وبعد.

/** من غيّر ولماذا — يُحمل إلى السجل والتدقيق. */
export interface CommissionChangeContext {
  actor: string;
  actorRole?: string | null;
  reason?: string | null;
}

export const SYSTEM_COMMISSION_CONTEXT: CommissionChangeContext = { actor: "system" };
/** سريان «الشروط الأولى»: تغطّي كل ما قبل أول تغييرٍ مسجَّل. */
const COMMISSION_BASELINE_FROM = "1970-01-01T00:00:00.000Z";

export interface CommissionSnapshotValue {
  percent: number;
  config: DoctorCommissionConfig | null;
}

export interface CommissionChange {
  partyId: number;
  partyName: string;
  historyId: number;
  source: "party" | "advanced";
  before: CommissionSnapshotValue | null;
  after: CommissionSnapshotValue;
  effectiveFrom: string;
}

function clampCommissionPercent(value: number): number {
  return Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value)) * 100) / 100 : 0;
}

/** JSON بمفاتيح مرتّبة — لمقارنة لقطتين بلا تأثّرٍ بترتيب مفاتيح JSONB. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function normalizeStoredConfig(raw: unknown): DoctorCommissionConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && ["", "null"].includes(raw.trim())) return null;
  return parseDoctorCommissionConfig(raw);
}

function sameSnapshot(a: CommissionSnapshotValue, b: CommissionSnapshotValue): boolean {
  return clampCommissionPercent(a.percent) === clampCommissionPercent(b.percent)
    && canonicalJson(a.config) === canonicalJson(b.config);
}

/** الحالة الحيّة: نسبة الجهة + إعداد أحدث مستخدمٍ مرتبطٍ بها يحمل إعدادًا (أكبر id). */
async function liveCommissionState(
  client: DbClient, partyId: number,
): Promise<{ kind: string; name: string; value: CommissionSnapshotValue } | null> {
  const { rows } = await client.query<{
    kind: string; name: string; commission_percent: string; config: string | null;
  }>(
    `SELECT p.kind, p.name, p.commission_percent,
            (SELECT u.commission_config FROM users u
              WHERE u.party_id = p.id AND u.commission_config IS NOT NULL
                AND btrim(u.commission_config) NOT IN ('', 'null')
              ORDER BY u.id DESC LIMIT 1) AS config
       FROM parties p WHERE p.id = $1`,
    [partyId],
  );
  if (!rows[0]) return null;
  return {
    kind: rows[0].kind,
    name: rows[0].name,
    value: {
      percent: clampCommissionPercent(Number(rows[0].commission_percent)),
      config: normalizeStoredConfig(rows[0].config),
    },
  };
}

/**
 * يلتقط «ما قبل» لطبيبٍ لا سجل له بعد (أُنشئ قبل السجل أو خارج التطبيق): صفّ
 * baseline بسريانٍ من 1970 بقيمته الحيّة **قبل** التغيير — فكل ما مضى يبقى بما
 * كانت التقارير تعرضه، والتغيير القادم مستقبليٌّ وحده.
 */
async function ensureCommissionBaseline(
  client: DbClient, partyId: number, ctx: CommissionChangeContext,
): Promise<void> {
  const { rows } = await client.query(
    `SELECT 1 FROM doctor_commission_history WHERE party_id = $1 LIMIT 1`, [partyId],
  );
  if (rows[0]) return;
  const live = await liveCommissionState(client, partyId);
  if (!live || live.kind !== "doctor") return;
  await client.query(
    `INSERT INTO doctor_commission_history (party_id, percent, config, effective_from, source, reason, recorded_by)
     VALUES ($1, $2, $3::jsonb, $4::timestamptz, 'baseline', $5, $6)`,
    [
      partyId, live.value.percent,
      live.value.config ? JSON.stringify(live.value.config) : null,
      COMMISSION_BASELINE_FROM,
      "القيمة المسجّلة قبل أول تغييرٍ مؤرَّخ — تسري على كل ما قبله",
      ctx.actor,
    ],
  );
}

/** يسجّل لقطةً جديدة بسريانٍ من الآن إن اختلفت الحالة الحيّة عن آخر لقطة. */
async function recordCommissionChange(
  client: DbClient, partyId: number, source: "party" | "advanced", ctx: CommissionChangeContext,
): Promise<CommissionChange | null> {
  const live = await liveCommissionState(client, partyId);
  if (!live || live.kind !== "doctor") return null;
  const { rows: latestRows } = await client.query<{ percent: string; config: unknown }>(
    `SELECT percent, config FROM doctor_commission_history
      WHERE party_id = $1 ORDER BY effective_from DESC, id DESC LIMIT 1`,
    [partyId],
  );
  const before = latestRows[0]
    ? { percent: Number(latestRows[0].percent), config: normalizeStoredConfig(latestRows[0].config) }
    : null;
  if (before && sameSnapshot(before, live.value)) return null;
  const { rows } = await client.query<{ id: number; effective_from: Date }>(
    `INSERT INTO doctor_commission_history (party_id, percent, config, effective_from, source, reason, recorded_by)
     VALUES ($1, $2, $3::jsonb, NOW(), $4, $5, $6)
     RETURNING id, effective_from`,
    [
      partyId, live.value.percent,
      live.value.config ? JSON.stringify(live.value.config) : null,
      source, ctx.reason ?? null, ctx.actor,
    ],
  );
  return {
    partyId,
    partyName: live.name,
    historyId: rows[0].id,
    source,
    before,
    after: live.value,
    effectiveFrom: new Date(rows[0].effective_from).toISOString(),
  };
}

/**
 * معاملة تغيير عمولة: تقفل الجهات، تلتقط خط الأساس قبل الكتابة، تنفّذ الكتابة
 * الحيّة، ثم تسجّل اللقطة الجديدة — كلها أو لا شيء. والتدقيق بعد الالتزام.
 */
export async function withDoctorCommissionChange<T>(
  ctx: CommissionChangeContext,
  source: "party" | "advanced",
  partiesOf: (client: DbClient) => Promise<Array<number | null | undefined>>,
  mutate: (client: DbClient) => Promise<T>,
  partiesAfter?: (client: DbClient, result: T) => Promise<Array<number | null | undefined>>,
): Promise<{ result: T; changes: CommissionChange[] }> {
  const outcome = await withTransaction(getPool(), async (client) => {
    const initial = [...new Set((await partiesOf(client)).filter((id): id is number => typeof id === "number" && id > 0))]
      .sort((a, b) => a - b);
    for (const partyId of initial) {
      await client.query(`SELECT id FROM parties WHERE id = $1 FOR UPDATE`, [partyId]);
      await ensureCommissionBaseline(client, partyId, ctx);
    }
    const result = await mutate(client);
    const extra = partiesAfter ? await partiesAfter(client, result) : [];
    const all = [...new Set([...initial, ...extra.filter((id): id is number => typeof id === "number" && id > 0)])]
      .sort((a, b) => a - b);
    const changes: CommissionChange[] = [];
    for (const partyId of all) {
      if (!initial.includes(partyId)) {
        /* جهةٌ دخلت بعد الكتابة (طبيبٌ أُنشئ للتوّ): شروطه الأولى هي حالته الحيّة. */
        await ensureCommissionBaseline(client, partyId, ctx);
        continue;
      }
      const change = await recordCommissionChange(client, partyId, source, ctx);
      if (change) changes.push(change);
    }
    return { result, changes };
  });
  for (const change of outcome.changes) {
    await recordAudit({
      action: "doctor.commission.update",
      entity: "party",
      entityId: change.partyId,
      entityLabel: change.partyName,
      details: {
        الطبيب: change.partyName,
        المصدر: change.source === "party" ? "نسبة الجهة" : "الإعداد المتقدّم",
        قبل: describeCommissionSnapshot(change.before),
        بعد: describeCommissionSnapshot(change.after),
        قبل_القيمة: change.before,
        بعد_القيمة: change.after,
        نافذ_من: change.effectiveFrom,
        السبب: ctx.reason ?? null,
        سجل_العمولة: change.historyId,
      },
      actor: ctx.actor,
      actorRole: ctx.actorRole ?? null,
    });
  }
  return outcome;
}

function describeCommissionSnapshot(value: CommissionSnapshotValue | null): string {
  if (!value) return "—";
  if (!value.config) return `نسبة عادية ${value.percent}%`;
  const mode = value.config.calculationMode === "by_category" ? "حسب التخصص" : "نسبة عامة";
  const lab = value.config.deductLabCost ? "يُخصم المختبر" : "لا يُخصم المختبر";
  const basis = value.config.basis === "invoiced" ? "على الفوترة" : "على التحصيل";
  return `إعداد متقدّم: ${mode} ${value.config.defaultPercent}% · ${lab} · ${basis}`;
}

/** سجل سياسات الأطباء لتقرير العمولة — خطٌّ زمني لكل طبيب + الحالة الحيّة احتياطًا. */
export async function loadCommissionPolicyTimelines(queryRunner?: DbClient | DbPool): Promise<{
  timelines: Map<number, Array<{ at: bigint; percent: number; config: DoctorCommissionConfig | null }>>;
  live: Map<number, CommissionSnapshotValue>;
  names: Map<number, string>;
}> {
  await ensureSchema();
  const pool = queryRunner ?? getPool();
  const [{ rows: historyRows }, { rows: liveRows }] = await Promise.all([
    pool.query<{ party_id: number; percent: string; config: unknown; effective_from: Date; effective_from_us: string }>(
      `SELECT party_id, percent, config, effective_from, to_char(effective_from, 'US') AS effective_from_us
         FROM doctor_commission_history
        ORDER BY party_id, effective_from, id`,
    ),
    pool.query<{ id: number; name: string; commission_percent: string; config: string | null }>(
      `SELECT p.id, p.name, p.commission_percent,
              (SELECT u.commission_config FROM users u
                WHERE u.party_id = p.id AND u.commission_config IS NOT NULL
                  AND btrim(u.commission_config) NOT IN ('', 'null')
                ORDER BY u.id DESC LIMIT 1) AS config
         FROM parties p WHERE p.kind = 'doctor'`,
    ),
  ]);
  const timelines = new Map<number, Array<{ at: bigint; percent: number; config: DoctorCommissionConfig | null }>>();
  for (const row of historyRows) {
    const list = timelines.get(row.party_id) ?? [];
    list.push({
      at: commissionTimeKey(commissionTimestampIso(row.effective_from, row.effective_from_us)),
      percent: Number(row.percent),
      config: normalizeStoredConfig(row.config),
    });
    timelines.set(row.party_id, list);
  }
  const live = new Map<number, CommissionSnapshotValue>();
  const names = new Map<number, string>();
  for (const row of liveRows) {
    names.set(row.id, row.name);
    live.set(row.id, {
      percent: clampCommissionPercent(Number(row.commission_percent)),
      config: normalizeStoredConfig(row.config),
    });
  }
  return { timelines, live, names };
}

/**
 * السياسة السارية لطبيبٍ عند لحظة: أحدث لقطة سريانها ≤ اللحظة؛ وقبل أول لقطة
 * «شروطه الأولى» (أقدم لقطة)؛ وطبيبٌ لا سجل له إطلاقًا (أُدرج خارج التطبيق) يُقرأ
 * بحالته الحيّة — وهي بالضبط ما كانت التقارير تستعمله.
 */
export function commissionPolicyResolver(policies: {
  timelines: Map<number, Array<{ at: bigint; percent: number; config: DoctorCommissionConfig | null }>>;
  live: Map<number, CommissionSnapshotValue>;
}): (doctorId: number, atIso: string) => CommissionSnapshotValue | undefined {
  return (doctorId, atIso) => {
    const list = policies.timelines.get(doctorId);
    if (list && list.length > 0) {
      const at = commissionTimeKey(atIso);
      let chosen = list[0];
      for (const entry of list) {
        if (entry.at <= at) chosen = entry;
        else break;
      }
      return { percent: chosen.percent, config: chosen.config };
    }
    return policies.live.get(doctorId);
  };
}

/** السياسة الحالية (للعرض): أحدث لقطة أو الحالة الحيّة. */
export function currentCommissionPercent(policies: {
  timelines: Map<number, Array<{ at: bigint; percent: number; config: DoctorCommissionConfig | null }>>;
  live: Map<number, CommissionSnapshotValue>;
}, doctorId: number): number {
  const list = policies.timelines.get(doctorId);
  const value = list && list.length > 0 ? list[list.length - 1] : policies.live.get(doctorId);
  if (!value) return 0;
  return value.config ? value.config.defaultPercent : value.percent;
}

export async function listParties(kind?: PartyKind): Promise<Party[]> {
  await ensureSchema();
  const { rows } = await getPool().query<PartyRow>(
    `SELECT ${PARTY_COLUMNS} FROM parties
      WHERE ($1::text IS NULL OR kind = $1::text)
      ORDER BY is_active DESC, name`,
    [kind ?? null],
  );
  return rows.map(toParty);
}

/** (P1-4) جهةٌ واحدة — لقطة «قبل» في تدقيق التعديل. */
export async function getParty(id: number): Promise<Party | null> {
  await ensureSchema();
  const { rows } = await getPool().query<PartyRow>(`SELECT ${PARTY_COLUMNS} FROM parties WHERE id = $1`, [id]);
  return rows[0] ? toParty(rows[0]) : null;
}

export async function createParty(input: {
  name: string; kind: PartyKind; phone: string | null;
  whatsapp?: string | null; address?: string | null; contactPerson?: string | null;
  currency?: Currency; deliveryDays?: number;
  commissionPercent: number; note: string | null;
}, ctx: CommissionChangeContext = SYSTEM_COMMISSION_CONTEXT): Promise<Party> {
  await ensureSchema();
  /* (P0-1) الطبيب يولد بسجلٍّ زمني: شروطه الأولى لقطةُ «baseline» في المعاملة
     نفسها — فأول تغييرٍ لنسبته لاحقًا مستقبليٌّ من لحظته. */
  const { result } = await withDoctorCommissionChange(
    ctx, "party",
    async () => [],
    async (client) => (await client.query<PartyRow>(
    `INSERT INTO parties (name, kind, phone, whatsapp, address, contact_person, currency, delivery_days, commission_percent, note)
     VALUES ($1, $2, $3::text, $4::text, $5::text, $6::text, $7::text, $8, $9, $10::text)
     RETURNING ${PARTY_COLUMNS}`,
    [
      input.name, input.kind, input.phone,
      input.whatsapp ?? null, input.address ?? null, input.contactPerson ?? null,
      input.currency ?? "YER", input.deliveryDays ?? 7,
      input.commissionPercent, input.note,
    ],
    )).rows[0],
    async (_client, row) => (row.kind === "doctor" ? [row.id] : []),
  );
  if (result.kind === "doctor") {
    await recordAudit({
      action: "doctor.commission.update",
      entity: "party",
      entityId: result.id,
      entityLabel: result.name,
      details: {
        الطبيب: result.name,
        المصدر: "نسبة الجهة",
        قبل: "—",
        بعد: `نسبة عادية ${Number(result.commission_percent)}%`,
        نافذ_من: "الشروط الأولى للطبيب",
        السبب: ctx.reason ?? "إنشاء جهة طبيب",
      },
      actor: ctx.actor,
      actorRole: ctx.actorRole ?? null,
    });
  }
  return toParty(result);
}

export async function updateParty(id: number, input: {
  name?: string; phone?: string | null;
  whatsapp?: string | null; address?: string | null; contactPerson?: string | null;
  currency?: Currency; deliveryDays?: number;
  commissionPercent?: number;
  note?: string | null; isActive?: boolean;
}, ctx: CommissionChangeContext = SYSTEM_COMMISSION_CONTEXT): Promise<Party | null> {
  await ensureSchema();
  /* (P0-1) تغيير النسبة **مستقبلي**: يُلتقط خط الأساس قبل الكتابة، وتُسجَّل
     اللقطة الجديدة بسريانٍ من الآن في المعاملة نفسها، ويُدوَّن التغيير قبل/بعد. */
  const { result: rows } = await withDoctorCommissionChange(
    ctx, "party",
    async () => (input.commissionPercent !== undefined ? [id] : []),
    async (client) => (await client.query<PartyRow>(
    `UPDATE parties SET
       name               = COALESCE($2::text, name),
       phone              = CASE WHEN $3::boolean THEN $4::text ELSE phone END,
       whatsapp           = CASE WHEN $5::boolean THEN $6::text ELSE whatsapp END,
       address            = CASE WHEN $7::boolean THEN $8::text ELSE address END,
       contact_person     = CASE WHEN $9::boolean THEN $10::text ELSE contact_person END,
       currency           = COALESCE($11::text, currency),
       delivery_days      = COALESCE($12::int, delivery_days),
       commission_percent = COALESCE($13::numeric, commission_percent),
       note               = CASE WHEN $14::boolean THEN $15::text ELSE note END,
       is_active          = COALESCE($16::boolean, is_active)
     WHERE id = $1
     RETURNING ${PARTY_COLUMNS}`,
    [
      id, input.name ?? null,
      input.phone !== undefined, input.phone ?? null,
      input.whatsapp !== undefined, input.whatsapp ?? null,
      input.address !== undefined, input.address ?? null,
      input.contactPerson !== undefined, input.contactPerson ?? null,
      input.currency ?? null,
      input.deliveryDays ?? null,
      input.commissionPercent ?? null,
      input.note !== undefined, input.note ?? null,
      input.isActive ?? null,
    ],
    )).rows,
  );
  return rows[0] ? toParty(rows[0]) : null;
}

