import { CLINIC_TIME_ZONE, type DbClient } from "./db";

/** Called after the invoice lock. Approval and direct doctor settlement both
 * lock the earning party before validating its commission. Take that same
 * lock, then read the immutable payroll and voucher evidence in a new statement.
 * Payroll records identify their earning period. Direct claims have no invoice
 * allocation. Their transaction-start timestamps can overlap issue, so exclusion
 * requires an earlier append-only creation event and the original invoice's
 * atomic issuance event. Invoice items supply the report's doctor attribution. */
export async function cancellationTouchesApprovedPay(client: DbClient, invoiceId: number): Promise<boolean> {
  const { rows: doctors } = await client.query<{ id: number }>(
    `SELECT p.id FROM parties p WHERE EXISTS (
       SELECT 1 FROM invoice_items line JOIN invoices i ON i.id=line.invoice_id
       WHERE i.id=$1 AND i.total_minor>i.discount_minor AND line.total_minor>0 AND line.doctor_id=p.id
     ) ORDER BY p.id FOR UPDATE OF p`, [invoiceId]);
  if (!doctors.length) return false;
  const ids = doctors.map(doctor => doctor.id);
  const { rows: [result] } = await client.query<{ blocked: boolean }>(
    `WITH frozen AS NOT MATERIALIZED (
       SELECT item.id, item.staff_id, item.currency, item.commissions_minor, item.pay_terms_snapshot,
              period.start_date, period.end_date, claim.party_id, claim.id AS claim_id
         FROM hr_payroll_items item
         JOIN hr_payroll_runs run ON run.id=item.run_id
         JOIN hr_payroll_periods period ON period.id=run.period_id
         LEFT JOIN payables claim ON claim.id=item.commission_payable_id
         WHERE run.status IN ('approved','closed') AND item.commissions_minor>0
     ), issue AS (
       SELECT i.id, i.base_currency, i.created_at, (
         SELECT MIN(a.id) FROM audit_log a WHERE a.action='invoice.create' AND a.entity='invoice'
           AND a.entity_id=i.id::text AND a.xmin=i.xmin
       ) AS issue_event FROM invoices i WHERE i.id=$1
     )
     SELECT EXISTS (
       SELECT 1 FROM (
         SELECT 'payable' AS entity, p.id, p.created_at FROM payables p
           WHERE p.category='commission' AND p.amount_minor>0 AND p.party_id=ANY($2::int[])
             AND p.currency=i.base_currency
             AND NOT EXISTS (SELECT 1 FROM frozen f WHERE f.claim_id=p.id AND f.currency=p.currency AND f.commissions_minor=p.amount_minor)
         UNION ALL
         SELECT 'expense', e.id, e.created_at FROM expenses e
           WHERE e.category='commission' AND e.amount_minor>0 AND e.party_id=ANY($2::int[])
             AND (e.currency=i.base_currency OR e.payable_currency=i.base_currency)
             AND NOT EXISTS (
               SELECT 1 FROM hr_payroll_disbursement_parts part
               JOIN hr_payroll_disbursements d ON d.id=part.disbursement_id
               JOIN frozen f ON f.id=d.item_id AND f.party_id=e.party_id AND f.currency=e.currency
               WHERE part.component='commission' AND part.expense_id=e.id AND part.payable_id=f.claim_id
                 AND e.payable_id=f.claim_id AND part.amount_minor=e.amount_minor AND d.currency=f.currency AND d.staff_id=f.staff_id
             )
       ) direct
       WHERE direct.created_at>=i.created_at OR NOT EXISTS (
         SELECT 1 FROM audit_log prior WHERE prior.entity=direct.entity AND prior.entity_id=direct.id::text
           AND prior.action=direct.entity||'.create' AND prior.id<i.issue_event
       )
     ) OR EXISTS (
       SELECT 1 FROM frozen f
       WHERE f.currency=i.base_currency AND (i.created_at AT TIME ZONE $3)::date BETWEEN f.start_date AND f.end_date
         AND (f.party_id=ANY($2::int[]) OR f.pay_terms_snapshot->>'doctorPartyId'=ANY($4::text[])
           OR (f.claim_id IS NULL AND (COALESCE(f.pay_terms_snapshot->>'source','') NOT IN ('contract','staff_profile')
             OR COALESCE(f.pay_terms_snapshot->>'doctorPartyId','') !~ '^[1-9][0-9]*$')))
     ) AS blocked FROM issue i`,
    [invoiceId, ids, CLINIC_TIME_ZONE, ids.map(String)]);
  // Once the caller proved a real invoice, an inconsistent reread is held for review.
  return result?.blocked !== false;
}
