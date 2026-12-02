import type { DbClient } from "../db";
import type { Currency } from "../money";
import { proposeSettlement, summarizeAppliedDeductions } from "./custody";
import { readSettlementLotCost } from "./patient-consumption-cost";
import type { InventoryPrincipal } from "./principal";
import { invariant, quantityAtoms } from "./quantities";
import {
  type TreatmentIssue,
  summarizeTreatmentCost,
  proportionalCostMinor,
} from "./treatment-cost";

export interface SettlementPeriod {
  doctorId: number;
  year: number;
  currency: Currency;
}
export interface SettlementAgreement {
  id: string;
  starts: string;
  ends: string;
  locationIds: string[];
  itemIds: number[];
  shareBp: number;
  basis: "collections" | "commission" | "agreed_other";
  rateBp: number;
  coveredWaste: boolean;
  counterAccount: string;
  documentRef: string;
  fx?:
    | { basis: "posted_invoice" }
    | {
        basis: "signed_rate";
        from: Currency;
        numerator: number;
        denominator: number;
        quoteRef: string;
        quotedAt: string;
      };
}
export interface AppliedJournal {
  id: string;
  journalId: number;
  originalId?: string;
  documentRef: string;
  basisMinor: number;
  availableCommissionMinor: number;
  serviceDate: string;
}
export const annualBounds = (year: number) =>
  [`${year}-01-01`, `${year + 1}-01-01`] as const;
export function assertPeriod(period: SettlementPeriod) {
  invariant(
    Number.isSafeInteger(period.doctorId) &&
      period.doctorId > 0 &&
      Number.isInteger(period.year) &&
      period.year >= 2020 &&
      period.year <= 2100 &&
      ["YER", "SAR", "USD"].includes(period.currency),
    "invalid_document",
    "Select a doctor, calendar year and currency",
  );
}

/** Location balances at an exclusive cutoff. Custody transfers and unused stock
 * returns relocate a balance. Only physical outbound movements consume stock. */
const flow = `WITH flow(lot_id,location_id,qty,at,movement_id) AS (
 SELECT a.lot_id,a.location_id,CASE WHEN m.kind='out' OR (m.kind='adjust' AND m.qty<0) THEN -a.qty ELSE a.qty END,m.created_at,m.id
 FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id
 UNION ALL SELECT l.lot_id,t.from_location_id,-l.qty,t.created_at,NULL FROM inventory_transfer_lines l JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT l.lot_id,t.transit_location_id,l.qty,t.created_at,NULL FROM inventory_transfer_lines l JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT l.lot_id,t.to_location_id,a.accepted_qty,k.created_at,NULL FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id JOIN inventory_transfers t ON t.id=l.transfer_id JOIN inventory_transfer_acknowledgements k ON k.id=a.acknowledgement_id
 UNION ALL SELECT l.lot_id,t.from_location_id,a.returned_qty,k.created_at,NULL FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id JOIN inventory_transfers t ON t.id=l.transfer_id JOIN inventory_transfer_acknowledgements k ON k.id=a.acknowledgement_id
 UNION ALL SELECT l.lot_id,t.transit_location_id,-(a.accepted_qty+a.returned_qty),k.created_at,NULL FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id JOIN inventory_transfers t ON t.id=l.transfer_id JOIN inventory_transfer_acknowledgements k ON k.id=a.acknowledgement_id
 UNION ALL SELECT lot_id,location_id,-qty,created_at,NULL FROM custody_usage_events WHERE kind='returned_to_store'
 UNION ALL SELECT lot_id,store_location_id,qty,created_at,NULL FROM custody_usage_events WHERE kind='returned_to_store'
)`;
interface Count {
  lotId: string;
  locationId: string;
  qty: string;
  stocktakeId: string | null;
  verified: boolean;
}
export async function closingCounts(
  c: DbClient,
  period: SettlementPeriod,
  locations: string[],
) {
  const [start, end] = annualBounds(period.year);
  return (
    await c.query<Count>(
      `${flow}, balances AS(
 SELECT f.lot_id,f.location_id,sum(qty) qty,max(at) last_at FROM flow f
 WHERE f.location_id=ANY($1::text[]) AND f.at<($3::date::timestamp AT TIME ZONE 'UTC') GROUP BY f.lot_id,f.location_id)
 SELECT b.lot_id::text AS "lotId",b.location_id AS "locationId",b.qty::text AS qty,s.id::text AS "stocktakeId",
 COALESCE(s.created_at>=b.last_at AND s.expected_qty=b.qty AND s.counted_qty=b.qty AND NOT s.review_required,false) AS verified
 FROM balances b LEFT JOIN LATERAL(SELECT * FROM custody_stocktakes s WHERE s.location_id=b.location_id AND s.lot_id=b.lot_id
 AND s.created_at>=($2::date::timestamp AT TIME ZONE 'UTC') AND s.created_at<($3::date::timestamp AT TIME ZONE 'UTC')
 ORDER BY s.created_at DESC,s.id DESC LIMIT 1)s ON true ORDER BY b.location_id,b.lot_id`,
      [locations, start, end],
    )
  ).rows;
}

export async function settlementSources(
  c: DbClient,
  principal: InventoryPrincipal,
  period: SettlementPeriod,
) {
  const [start, end] = annualBounds(period.year);
  const scope = {
    doctorId: String(period.doctorId),
    periodId: `${period.year}-annual`,
  };
  const agreements = (
    await c.query<{ document: SettlementAgreement }>(
      `SELECT document FROM custody_finance_agreements
    WHERE realm=$1 AND doctor_id=$2 AND currency=$3 AND starts<$5 AND ends>$4 ORDER BY starts,id`,
      [principal.realmId, period.doctorId, period.currency, start, end],
    )
  ).rows.map((x) => x.document);
  const pending: string[] = [];
  if (!agreements.length) pending.push("agreement_missing");
  if (
    !(
      await c.query<{ ended: boolean }>(
        "SELECT now()>=($1::date::timestamp AT TIME ZONE 'UTC') AS ended",
        [end],
      )
    ).rows[0].ended
  )
    pending.push("period_open");
  const agreementLocations = [
    ...new Set(agreements.flatMap((a) => a.locationIds)),
  ].sort();
  const heldLocations = (
    await c.query<{ id: string; doctor_party_id: number | null }>(
      "SELECT id,doctor_party_id FROM inventory_locations WHERE id=ANY($1::text[]) ORDER BY id",
      [agreementLocations],
    )
  ).rows;
  if (
    heldLocations.length !== agreementLocations.length ||
    heldLocations.some((row) => row.doctor_party_id !== period.doctorId)
  )
    pending.push("custody_ownership_requires_original_evidence");
  // Do not expose a successor doctor's live counts, sources or costs through an old location ID.
  const locations = heldLocations
    .filter((l) => l.doctor_party_id === period.doctorId)
    .map((l) => l.id);
  const entries = (
    await c.query<{
      id: string;
      agreement_id: string;
      original_id: string | null;
      document: AppliedJournal & {
        appliedMinor: number;
        theoreticalMinor: number;
        entryDate: string;
      };
    }>(
      `
   SELECT d.id,d.agreement_id,d.original_id,d.document FROM custody_finance_deductions d
   JOIN custody_finance_agreements a ON a.id=d.agreement_id JOIN journal_manual j ON j.id=d.entry_id
   WHERE a.realm=$1 AND a.doctor_id=$2 AND a.currency=$3 AND (CASE WHEN d.original_id IS NULL THEN j.entry_date ELSE
    (SELECT j2.entry_date FROM custody_finance_deductions o JOIN journal_manual j2 ON j2.id=o.entry_id WHERE o.id=d.original_id) END)>= $4::date
    AND (CASE WHEN d.original_id IS NULL THEN j.entry_date ELSE
    (SELECT j2.entry_date FROM custody_finance_deductions o JOIN journal_manual j2 ON j2.id=o.entry_id WHERE o.id=d.original_id) END)< $5::date ORDER BY j.entry_date,d.id`,
      [principal.realmId, period.doctorId, period.currency, start, end],
    )
  ).rows;
  const zeroRegister =
    (
      await c.query<{ id: string; reference: string }>(
        "SELECT id,reference FROM custody_finance_zero_registers WHERE realm=$1 AND doctor_id=$2 AND year=$3 AND currency=$4",
        [principal.realmId, period.doctorId, period.year, period.currency],
      )
    ).rows[0] ?? null;
  if (!entries.length && !zeroRegister)
    pending.push("deduction_register_missing");
  // A missing link to an already posted deduction or refund must never certify zero.
  const unlinked = await c.query<{ id: number }>(
    `SELECT j.id FROM journal_manual j
    JOIN custody_finance_agreements a ON starts_with(j.description,'Custody material / doctor '||a.doctor_id||' / agreement '||a.id||' / ')
    WHERE a.realm=$1 AND a.doctor_id=$2 AND a.currency=$3 AND a.starts<$5 AND a.ends>$4
    AND NOT EXISTS(SELECT 1 FROM custody_finance_deductions d WHERE d.entry_id=j.id)
    ORDER BY j.id LIMIT 1001`,
    [principal.realmId, period.doctorId, period.currency, start, end],
  );
  for (const row of unlinked.rows)
    pending.push(`unlinked_deduction_journal:${row.id}`);
  const deductions = summarizeAppliedDeductions({
    scope,
    currency: period.currency,
    deductions: entries
      .filter((x) => !x.original_id)
      .map((x) => ({
        ...scope,
        id: x.id,
        agreementVersionId: x.agreement_id,
        currency: period.currency,
        theoreticalMinor: x.document.theoreticalMinor,
        appliedMinor: x.document.appliedMinor,
      })),
    reversals: entries
      .filter((x) => x.original_id)
      .map((x) => ({
        id: x.id,
        deductionId: x.original_id!,
        amount: {
          currency: period.currency,
          amountMinor: x.document.appliedMinor,
        },
      })),
  });
  const items = [...new Set(agreements.flatMap((a) => a.itemIds))];
  const counts = await closingCounts(c, period, locations);
  for (const row of counts)
    if (!row.verified) pending.push(`count:${row.locationId}:${row.lotId}`);
  const unmatched = await c.query<{ id: number }>(
    `SELECT DISTINCT m.id FROM inventory_movements m LEFT JOIN inventory_movement_allocations a ON a.movement_id=m.id
    WHERE m.item_id=ANY($1::int[]) AND m.created_at<($4::date::timestamp AT TIME ZONE 'UTC') AND
     (ABS(m.qty)<>(SELECT COALESCE(sum(qty),0) FROM inventory_movement_allocations b WHERE b.movement_id=m.id)
      OR EXISTS(SELECT 1 FROM inventory_movement_allocations b JOIN stock_lots l ON l.id=b.lot_id WHERE b.movement_id=m.id AND l.item_id<>m.item_id)
      OR (a.location_id=ANY($2::text[]) AND m.created_at>=($3::date::timestamp AT TIME ZONE 'UTC') AND
       (m.kind='adjust' OR (m.kind='out' AND NOT EXISTS(SELECT 1 FROM custody_usage_events u WHERE u.movement_id=m.id)))))
    ORDER BY m.id LIMIT 1001`,
    [items, locations, start, end],
  );
  for (const row of unmatched.rows)
    pending.push(`unclassified_movement:${row.id}`);
  const usages = (
    await c.query<{
      id: string;
      lot_id: string;
      location_id: string;
      item_id: number;
      kind: string;
      usage_day: string;
      qty: string;
      returned: string;
      quantity_state: string;
      verified: boolean;
      waste_ok: boolean;
    }>(
      `
   SELECT u.id,u.lot_id,u.location_id,l.item_id,u.kind,to_char(u.created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS usage_day,u.qty::text,u.quantity_state,
    (SELECT COALESCE(sum(rm.qty),0)::text FROM inventory_treatment_returns tr JOIN inventory_movements rm ON rm.id=tr.movement_id WHERE tr.usage_id=u.id) returned,
    COALESCE(m.kind='out' AND NOT m.is_return AND m.item_id=l.item_id AND m.qty=u.qty
    AND u.document->>'lotId'=l.id::text AND u.document->>'locationId'=u.location_id AND u.document->>'id'=u.id::text
    AND COALESCE(u.document->>'clinicalAttributionStatus','')<>'unmatched_pending_review'
    AND (SELECT count(*)=1 FROM inventory_movement_allocations a WHERE a.movement_id=m.id)
    AND EXISTS(SELECT 1 FROM inventory_movement_allocations a WHERE a.movement_id=m.id AND a.lot_id=l.id AND a.location_id=u.location_id AND a.qty=u.qty)
    AND (SELECT count(*)=1 FROM custody_usage_events d WHERE d.movement_id=m.id),false) verified,
    EXISTS(SELECT 1 FROM custody_waste_approvals w WHERE w.id::text=u.waste_approval_id AND w.location_id=u.location_id AND w.lot_id=u.lot_id AND w.doctor_party_id=$4 AND w.approved_by<>u.created_by AND w.max_qty>=(SELECT SUM(x.qty) FROM custody_usage_events x WHERE x.waste_approval_id=w.id::text)) waste_ok
   FROM custody_usage_events u JOIN stock_lots l ON l.id=u.lot_id LEFT JOIN inventory_movements m ON m.id=u.movement_id
   WHERE u.location_id=ANY($1::text[]) AND u.kind<>'returned_to_store' AND u.created_at>=($2::date::timestamp AT TIME ZONE 'UTC')
    AND u.created_at<($3::date::timestamp AT TIME ZONE 'UTC') ORDER BY u.created_at,u.id LIMIT 1001`,
      [locations, start, end, period.doctorId],
    )
  ).rows;
  invariant(
    usages.length <= 1000 && counts.length <= 1000 && entries.length <= 10000,
    "report_too_large",
    "Split the review by agreement or reconcile source volume",
  );
  const costRows: {
    id: string;
    agreementId: string;
    lotId: string;
    sourceIds: string[];
    usageDate: string;
    kind: string;
    nativeCurrency: Currency;
    originalLotMinor: number;
    frozenBaseLotMinor: number | null;
    fx: SettlementAgreement["fx"] | null;
    fxDifferenceBaseMinor: number | null;
    shareBp: number;
    basisMinor: number;
    pricedAtoms: number;
    atoms: number;
    at: string;
  }[] = [];
  const excluded: string[] = [];
  const lotCosts = new Map<
    string,
    Awaited<ReturnType<typeof readSettlementLotCost>>
  >();
  for (const u of usages) {
    const agreement = agreements.find(
      (a) =>
        a.starts <= u.usage_day &&
        a.ends > u.usage_day &&
        a.itemIds.includes(u.item_id) &&
        a.locationIds.includes(u.location_id),
    );
    if (
      !agreement ||
      agreement.shareBp === 0 ||
      (u.kind === "approved_waste" && !agreement.coveredWaste)
    ) {
      excluded.push(u.id);
      continue;
    }
    if (
      !u.verified ||
      u.quantity_state !== "confirmed" ||
      (u.kind === "approved_waste" && !u.waste_ok)
    ) {
      pending.push(`usage:${u.id}`);
      continue;
    }
    let value = lotCosts.get(u.lot_id);
    if (!value) {
      value = await readSettlementLotCost(c, u.lot_id, principal, end);
      lotCosts.set(u.lot_id, value);
    }
    const original = value.native;
    if (!original || original.state !== "known") {
      pending.push(`valuation:${u.id}`);
      continue;
    }
    let amount = original.amountMinor;
    let denominator = original.pricedQuantityAtoms;
    let difference: number | null = null;
    if (original.currency !== period.currency) {
      if (
        agreement.fx?.basis === "posted_invoice" &&
        period.currency === "YER" &&
        value.base.state === "known"
      ) {
        amount = value.base.amountMinor;
        denominator = value.base.pricedQuantityAtoms;
      } else if (
        agreement.fx?.basis === "signed_rate" &&
        agreement.fx.from === original.currency &&
        agreement.fx.quotedAt <= u.usage_day
      ) {
        // Keep the rational quote intact until all quantities and shares are summed.
        amount = safe(BigInt(amount) * BigInt(agreement.fx.numerator));
        denominator = safe(
          BigInt(denominator) * BigInt(agreement.fx.denominator),
        );
        if (period.currency === "YER" && value.base.state === "known")
          difference =
            proportionalCostMinor(
              amount,
              original.pricedQuantityAtoms,
              denominator,
            ) - value.base.amountMinor;
      } else {
        pending.push(`fx_snapshot:${u.id}`);
        continue;
      }
    }
    costRows.push({
      id: u.id,
      agreementId: agreement.id,
      lotId: u.lot_id,
      sourceIds: value.invoiceIds,
      shareBp: agreement.shareBp,
      basisMinor: amount,
      pricedAtoms: denominator,
      usageDate: u.usage_day,
      kind: u.kind,
      nativeCurrency: original.currency,
      originalLotMinor: original.amountMinor,
      frozenBaseLotMinor:
        value.base.state === "known" ? value.base.amountMinor : null,
      fx: original.currency === period.currency ? null : (agreement.fx ?? null),
      fxDifferenceBaseMinor: difference,
      atoms: safe(quantityAtoms(u.qty) - quantityAtoms(u.returned, 3, true)),
      at: original.recordedAt,
    });
  }
  // Keep fractions through aggregation, including the percentage, and round once per currency.
  const issues: TreatmentIssue[] = costRows
    .filter((r) => r.atoms > 0)
    .map((r) => ({
      movementId: r.id,
      usageKey: r.id,
      itemId: r.lotId,
      baseUnit: "atom",
      atomsPerUnit: 1,
      quantityAtoms: r.atoms,
      quantityState: "confirmed",
      cost: {
        state: "known",
        sourceId: r.lotId,
        recordedAt: r.at,
        currency: period.currency,
        amountMinor: safe(BigInt(r.basisMinor) * BigInt(r.shareBp)),
        pricedQuantityAtoms: safe(BigInt(r.pricedAtoms) * 10000n),
      },
      allocations: [
        {
          id: r.id,
          patientId: "period",
          visitId: null,
          caseId: null,
          procedureId: null,
          quantityAtoms: r.atoms,
        },
      ],
    }));
  const attributable = summarizeTreatmentCost({
    currency: period.currency,
    scope: { kind: "patient", patientId: "period" },
    returns: [],
    issues,
    registrationComplete: true,
  });
  const prior = (
    await c.query<{
      id: string;
      signed_minor: string;
      entry_id: number | null;
    }>(
      `SELECT p.id,p.signed_minor::text,p.entry_id FROM custody_finance_postings p JOIN custody_finance_reviews r ON r.id=p.review_id
    WHERE r.realm=$1 AND r.doctor_id=$2 AND r.year=$3 AND r.currency=$4 ORDER BY p.id`,
      [principal.realmId, period.doctorId, period.year, period.currency],
    )
  ).rows;
  const result = proposeSettlement({
    scope,
    deductions: {
      currency: period.currency,
      amountMinor: deductions.netAppliedMinor,
    },
    attributable: pending.length
      ? null
      : { currency: period.currency, amountMinor: attributable.knownMinor },
    prerequisitesComplete: !pending.length,
    sourceBacked: true,
    priorAdjustments: prior
      .filter((p) => p.entry_id !== null)
      .map((p) => ({
        ...scope,
        id: p.id,
        currency: period.currency,
        signedMinor: Number(p.signed_minor),
        postedEntryId: String(p.entry_id),
        postingState: "posted",
      })),
  });
  return {
    period,
    agreementIds: agreements.map((a) => a.id),
    counterAccounts: [...new Set(agreements.map((a) => a.counterAccount))],
    deductions,
    zeroRegister,
    deductionSources: entries.map((e) => ({
      agreementId: e.agreement_id,
      ...e.document,
    })),
    counts,
    costRows,
    excluded,
    pending,
    knownAttributableMinor: attributable.knownMinor,
    priorPostingIds: prior.map((p) => p.id),
    result,
  };
}
function safe(n: bigint) {
  const v = Number(n);
  invariant(
    Number.isSafeInteger(v),
    "amount_overflow",
    "Amount exceeds safe integer bounds",
  );
  return v;
}
