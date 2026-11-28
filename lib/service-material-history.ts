import type { DoctorShareItem } from "./commission";
import type { DbClient } from "./db";
import { commissionTimeKey, commissionTimestampIso } from "./commission-time";
import { type ServiceMaterialRateEvent } from "./service-material-rates";

type Reader = Pick<DbClient, "query">;
type TimestampRow = { ts: Date; us: string };

async function hasMaterialSchema(runner: Reader): Promise<boolean> {
  const { rows: [state] } = await runner.query<{ services: boolean; switches: boolean }>(
    `SELECT to_regclass('public.service_material_rate_history') IS NOT NULL AS services,
            to_regclass('public.commission_material_switch_history') IS NOT NULL AS switches`,
  );
  if (state.services !== state.switches) throw new Error("Incomplete service material rate history");
  return state.services;
}

export async function serviceMaterialRateStorageAvailable(runner: Reader): Promise<boolean> {
  if (!await hasMaterialSchema(runner)) return false;
  const { rows: [state] } = await runner.query<{ active: boolean }>(
    "SELECT EXISTS(SELECT FROM public.commission_material_switch_history) AS active",
  );
  return state.active;
}

export async function readServiceMaterialHistory(runner: Reader) {
  if (!await hasMaterialSchema(runner)) return null;
  const { rows: switches } = await runner.query<TimestampRow & { applied: boolean }>(
    `SELECT applied, effective_from AS ts, to_char(effective_from,'US') AS us
       FROM public.commission_material_switch_history ORDER BY effective_from, id`);
  if (!switches.length) return null;
  const key = (r: TimestampRow) => commissionTimeKey(commissionTimestampIso(r.ts, r.us));
  const states = switches.map(r => ({ effectiveFrom: key(r), applied: r.applied }));
  const { rows: rates } = await runner.query<TimestampRow & { service_id: number; rate_bp: number | null }>(
    `SELECT service_id, rate_bp, effective_from AS ts, to_char(effective_from,'US') AS us
       FROM public.service_material_rate_history ORDER BY service_id, effective_from, id`);
  const services = new Map<number, ServiceMaterialRateEvent[]>();
  for (const r of rates) {
    const events = services.get(r.service_id) ?? [];
    events.push({ effectiveFrom: key(r), rateBp: r.rate_bp });
    services.set(r.service_id, events);
  }
  const { rows: categoryRows } = await runner.query<TimestampRow & { category: string; rate_bp: number }>(
    `SELECT category, rate_bp, effective_from AS ts, to_char(effective_from,'US') AS us
       FROM public.material_rate_history ORDER BY category, effective_from, id`);
  const categories = new Map<string, ServiceMaterialRateEvent[]>();
  for (const r of categoryRows) {
    const events = categories.get(r.category) ?? [];
    events.push({ effectiveFrom: key(r), rateBp: r.rate_bp });
    categories.set(r.category, events);
  }
  return {
    categoryRateAt(category: string, instant: string) {
      const at = commissionTimeKey(instant);
      const history = categories.get(category) ?? [];
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].effectiveFrom <= at) return history[i].rateBp;
      }
      return null;
    },
    services, previouslyApplied: states[0].applied,
    cutoverIso: commissionTimestampIso(switches[0].ts, switches[0].us),
    appliedAt(instant: string): boolean | undefined {
      const at = commissionTimeKey(instant);
      for (let i = states.length - 1; i >= 0; i--) {
        if (states[i].effectiveFrom <= at) return states[i].applied;
      }
      return undefined;
    },
  };
}

export async function readServiceCategoryHistory(runner: Reader, serviceIds: number[]) {
  const { rows } = await runner.query<TimestampRow & { service_id: number; previous_category: string | null }>(
    `SELECT service_id, previous_category, effective_from AS ts, to_char(effective_from, 'US') AS us
       FROM public.service_category_history WHERE service_id = ANY($1::int[])
       ORDER BY service_id, effective_from, id`, [serviceIds],
  );
  const byService = new Map<number, { effectiveFrom: bigint; previousCategory: string | null }[]>();
  for (const row of rows) {
    const changes = byService.get(row.service_id) ?? [];
    changes.push({
      effectiveFrom: commissionTimeKey(commissionTimestampIso(row.ts, row.us)),
      previousCategory: row.previous_category,
    });
    byService.set(row.service_id, changes);
  }

  return (share: DoctorShareItem, instant: string): DoctorShareItem => {
    const changes = share.serviceId === undefined ? undefined : byService.get(share.serviceId);
    if (!changes) return share;
    const at = commissionTimeKey(instant);
    // The first change strictly after the event carries its original category, including null.
    let low = 0;
    let high = changes.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (changes[mid].effectiveFrom <= at) low = mid + 1;
      else high = mid;
    }
    return low === changes.length ? share : { ...share, category: changes[low].previousCategory ?? undefined };
  };
}
