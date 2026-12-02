import "server-only";
import { createHash } from "node:crypto";
import { ACCOUNT_BY_CODE } from "../accounting";
import { createNonCashManualEntryInTransaction, type DbClient } from "../db";
import type { ReferenceAuthority } from "../inventory-reference-protocol";
import { calculateDeduction } from "./custody";
import { payloadIdentity } from "./procurement";
import {
  inventoryAllowed,
  requireInventoryActor,
  requireInventoryAction,
  writeInventoryAudit,
  type InventoryActor,
} from "./procurement-store";
import { invariant } from "./quantities";
import { requireInventoryIntegration } from "./rollout";
import {
  assertPeriod,
  settlementSources,
  type AppliedJournal,
  type SettlementAgreement,
  type SettlementPeriod,
} from "./settlement-period";

type Review = {
  id: string;
  doctor_id: number;
  year: number;
  currency: SettlementPeriod["currency"];
  original_post: string | null;
  digest: string;
  document: {
    snapshot: Snapshot;
    signedMinor: number | null;
    counterAccount: string;
    reason: string;
  };
  subject: string;
  actor_id: number;
};
type Snapshot = Awaited<ReturnType<typeof settlementSources>>;
type Action =
  | { kind: "agreement"; agreement: SettlementAgreement }
  | { kind: "register"; reference: string }
  | { kind: "deduction"; agreementId: string; source: AppliedJournal }
  | { kind: "propose"; counterAccount: string; reversePost?: string }
  | {
      kind: "approve";
      reviewId: string;
      reconciledRegisterRef: string;
      expectedDigest: string;
    }
  | { kind: "post" | "appeal"; reviewId: string }
  | { kind: "resolve"; reviewId: string; appealId: string };
export type SettlementCommand = SettlementPeriod & {
  nonce: string;
  authority: ReferenceAuthority;
  reason: string;
} & Action;
const keys = {
  agreement: "configure",
  register: "configure",
  deduction: "configure",
  propose: "propose",
  approve: "approve",
  post: "post",
  appeal: "object",
  resolve: "approve",
} as const;
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(
    v,
  );
const validRef = (v: unknown): v is string =>
  typeof v === "string" && v.trim() === v && v.length >= 3 && v.length <= 240;
const digest = (v: unknown) =>
  createHash("sha256").update(payloadIdentity(v)).digest("hex");
const validDate = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
export const deductionJournalPrefix = (doctorId: number, agreementId: string) =>
  `Custody material / doctor ${doctorId} / agreement ${agreementId} / `;
/** The original noncash journal identifies the actual beneficiary and signed source.
 * Matching this description alone is insufficient: verify both balanced native lines. */
export function deductionJournalDescription(
  doctorId: number,
  agreementId: string,
  source: Omit<AppliedJournal, "journalId">,
) {
  return (
    deductionJournalPrefix(doctorId, agreementId) +
    payloadIdentity({
      id: source.id,
      originalId: source.originalId ?? null,
      documentRef: source.documentRef,
      basisMinor: source.basisMinor,
      availableCommissionMinor: source.availableCommissionMinor,
      serviceDate: source.serviceDate,
    })
  );
}
function requireIndependent(
  subject: string,
  other: string,
  actorId: number,
  otherActor: number,
) {
  invariant(
    subject !== other && actorId !== otherActor,
    "independent_review_required",
    "A separate authorized person must act",
  );
}
async function scopeAccess(
  c: DbClient,
  a: InventoryActor,
  p: SettlementPeriod,
  action: string,
  own: boolean,
) {
  const row = await requireInventoryActor(c, a);
  const hasOwn = row.party_id === p.doctorId;
  invariant(
    a.role !== "doctor" || hasOwn,
    "operation_forbidden",
    "Doctors can only access their own financial custody",
  );
  await requireInventoryAction(
    c,
    a,
    "inventory.costs.view",
    a.role === "admin" || (hasOwn && a.role === "doctor"),
  );
  if (own && !hasOwn) {
    let oversight = false;
    for (const key of ["propose", "configure", "approve", "post"]) {
      if (
        await inventoryAllowed(
          c,
          a,
          `inventory.custody.settlement.${key}`,
          key === "propose" && a.role === "admin",
        )
      ) {
        oversight = true;
        break;
      }
    }
    invariant(
      oversight,
      "operation_forbidden",
      "Doctor-specific financial oversight required",
    );
  }
  if (action !== "view") {
    await requireInventoryAction(
      c,
      a,
      `inventory.custody.settlement.${action}`,
      action === "propose"
        ? a.role === "admin"
        : action === "object" && (hasOwn || a.role === "admin"),
    );
    if (action !== "object")
      invariant(
        !hasOwn,
        "independent_review_required",
        "The beneficiary cannot certify or post their own settlement",
      );
  }
}
async function lockPeriod(c: DbClient, realm: string, doctorId: number) {
  // Agreement versions, source links, reviews and supplements all serialize on the doctor.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    payloadIdentity(["custody.finance", realm, doctorId]),
  ]);
}
async function saveAgreement(
  c: DbClient,
  a: InventoryActor,
  realm: string,
  p: SettlementPeriod,
  g: SettlementAgreement,
) {
  if (g?.fx !== undefined)
    invariant(
      (g.fx?.basis === "posted_invoice" && p.currency === "YER") ||
        (g.fx?.basis === "signed_rate" &&
          ["YER", "SAR", "USD"].includes(g.fx.from) &&
          g.fx.from !== p.currency &&
          Number.isSafeInteger(g.fx.numerator) &&
          g.fx.numerator > 0 &&
          Number.isSafeInteger(g.fx.denominator) &&
          g.fx.denominator > 0 &&
          validRef(g.fx.quoteRef) &&
          validDate(g.fx.quotedAt) &&
          g.fx.quotedAt <= g.starts),
      "invalid_fx_policy",
      "A dated invoice policy or a signed minor-unit quote is required",
    );
  invariant(
    g &&
      uuid(g.id) &&
      validDate(g.starts) &&
      validDate(g.ends) &&
      g.ends > g.starts &&
      g.starts.slice(0, 4) === String(p.year) &&
      validRef(g.documentRef) &&
      Number.isInteger(g.shareBp) &&
      g.shareBp >= 0 &&
      g.shareBp <= 10000 &&
      Number.isInteger(g.rateBp) &&
      g.rateBp >= 0 &&
      g.rateBp <= 10000 &&
      typeof g.coveredWaste === "boolean" &&
      ["collections", "commission", "agreed_other"].includes(g.basis) &&
      /^52\d\d$/.test(g.counterAccount) &&
      ACCOUNT_BY_CODE.has(g.counterAccount),
    "invalid_agreement",
    "An effective signed agreement and its material account are required",
  );
  invariant(
    Array.isArray(g.itemIds) &&
      g.itemIds.length > 0 &&
      g.itemIds.length <= 100 &&
      new Set(g.itemIds).size === g.itemIds.length &&
      g.itemIds.every((id) => Number.isSafeInteger(id) && id > 0) &&
      Array.isArray(g.locationIds) &&
      g.locationIds.length > 0 &&
      g.locationIds.length <= 100 &&
      new Set(g.locationIds).size === g.locationIds.length &&
      g.locationIds.every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 240,
      ),
    "invalid_agreement",
    "Select exact covered items and custody locations",
  );
  const { rows: locations } = await c.query(
    "SELECT id FROM inventory_locations WHERE id=ANY($1::text[]) AND branch_key='clinic' AND kind='custody' AND doctor_party_id=$2 FOR SHARE",
    [g.locationIds, p.doctorId],
  );
  const { rows: items } = await c.query(
    "SELECT id FROM inventory_items WHERE id=ANY($1::int[]) FOR SHARE",
    [g.itemIds],
  );
  invariant(
    items.length === g.itemIds.length &&
      locations.length === g.locationIds.length,
    "agreement_scope_mismatch",
    "Agreement references the wrong custody",
  );
  const overlaps = (
    await c.query<{ currency: string; document: SettlementAgreement }>(
      `SELECT currency,document FROM custody_finance_agreements
    WHERE realm=$1 AND doctor_id=$2 AND starts<$4 AND ends>$3`,
      [realm, p.doctorId, g.starts, g.ends],
    )
  ).rows;
  invariant(
    !overlaps.some(
      (other) =>
        other.currency === p.currency ||
        (other.document.locationIds.some((id) => g.locationIds.includes(id)) &&
          other.document.itemIds.some((id) => g.itemIds.includes(id))),
    ),
    "agreement_overlap",
    "An existing agreement already covers these effective dates and sources",
  );
  const closed = await c.query(
    `SELECT 1 FROM custody_finance_postings f JOIN custody_finance_reviews r ON r.id=f.review_id
    WHERE r.realm=$1 AND r.doctor_id=$2 AND r.currency=$3 AND make_date(r.year,1,1)<$5 AND make_date(r.year+1,1,1)>$4 LIMIT 1`,
    [realm, p.doctorId, p.currency, g.starts, g.ends],
  );
  invariant(
    !closed.rows.length,
    "settled_agreement_immutable",
    "A posted period preserves its original agreement",
  );
  await c.query(
    "INSERT INTO custody_finance_agreements(id,realm,doctor_id,currency,starts,ends,document,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [g.id, realm, p.doctorId, p.currency, g.starts, g.ends, g, a.userId],
  );
  return { id: g.id };
}
async function linkJournal(
  c: DbClient,
  a: InventoryActor,
  realm: string,
  p: SettlementPeriod,
  agreementId: string,
  s: AppliedJournal,
) {
  invariant(
    uuid(agreementId) &&
      s &&
      uuid(s.id) &&
      (!s.originalId || uuid(s.originalId)) &&
      Number.isSafeInteger(s.journalId) &&
      s.journalId > 0 &&
      validRef(s.documentRef) &&
      validDate(s.serviceDate) &&
      Number.isSafeInteger(s.basisMinor) &&
      s.basisMinor >= 0 &&
      Number.isSafeInteger(s.availableCommissionMinor) &&
      s.availableCommissionMinor >= 0,
    "invalid_journal",
    "A signed original source and a native journal are required",
  );
  const g = (
    await c.query<{ document: SettlementAgreement }>(
      "SELECT document FROM custody_finance_agreements WHERE id=$1 AND realm=$2 AND doctor_id=$3 AND currency=$4",
      [agreementId, realm, p.doctorId, p.currency],
    )
  ).rows[0]?.document;
  invariant(g, "agreement_missing", "Signed agreement not found");
  const j = (
    await c.query<{ date: string; description: string; created_by: string }>(
      "SELECT entry_date::text date,description,created_by FROM journal_manual WHERE id=$1",
      [s.journalId],
    )
  ).rows[0];
  invariant(
    j &&
      j.description === deductionJournalDescription(p.doctorId, g.id, s) &&
      j.created_by !== a.username,
    "journal_source_mismatch",
    "An independent, identified doctor-specific native journal is required",
  );
  const lines = (
    await c.query<{
      account_code: string;
      side: string;
      currency: string;
      amount_minor: string;
    }>(
      "SELECT account_code,side,currency,amount_minor::text FROM journal_manual_lines WHERE entry_id=$1 ORDER BY id",
      [s.journalId],
    )
  ).rows;
  const doctor = lines.find((l) => l.account_code === "2106");
  const opposite = lines.find((l) => l.account_code === g.counterAccount);
  invariant(
    lines.length === 2 &&
      doctor &&
      opposite &&
      doctor.currency === p.currency &&
      opposite.currency === p.currency &&
      doctor.side === (s.originalId ? "credit" : "debit") &&
      opposite.side !== doctor.side &&
      doctor.amount_minor === opposite.amount_minor,
    "journal_source_mismatch",
    "The original noncash journal must balance in the agreement currency",
  );
  const appliedMinor = Number(doctor.amount_minor);
  invariant(
    Number.isSafeInteger(appliedMinor) && appliedMinor > 0,
    "amount_overflow",
    "Invalid source amount",
  );
  const calculated = calculateDeduction({
    basis: g.basis,
    basisAmount: { currency: p.currency, amountMinor: s.basisMinor },
    rateBp: g.rateBp,
    availableCommissionMinor: s.availableCommissionMinor,
  });
  let periodDate = j.date;
  if (s.originalId) {
    const original = (
      await c.query<{
        document: AppliedJournal & { entryDate: string; appliedMinor: number };
      }>(
        "SELECT document FROM custody_finance_deductions WHERE id=$1 AND agreement_id=$2 AND original_id IS NULL",
        [s.originalId, g.id],
      )
    ).rows[0]?.document;
    invariant(
      original &&
        original.entryDate <= j.date &&
        original.serviceDate === s.serviceDate,
      "unlinked_deduction_reversal",
      "Reversal requires the exact original deduction",
    );
    const reversed = (
      await c.query<{ n: string }>(
        "SELECT COALESCE(sum((document->>'appliedMinor')::bigint),0)::text n FROM custody_finance_deductions WHERE original_id=$1",
        [s.originalId],
      )
    ).rows[0].n;
    invariant(
      BigInt(reversed) + BigInt(appliedMinor) <= BigInt(original.appliedMinor),
      "reversal_exceeds_applied",
      "Reversals exceed the original applied amount",
    );
    periodDate = original.entryDate;
  } else {
    invariant(
      g.starts <= j.date &&
        j.date < g.ends &&
        appliedMinor <= calculated.applicableMinor,
      "deduction_exceeds_source",
      "Original applied amount exceeds the effective agreement or available entitlement",
    );
  }
  invariant(
    periodDate.slice(0, 4) === String(p.year),
    "period_mismatch",
    "Open the original deduction year",
  );
  await c.query(
    "INSERT INTO custody_finance_deductions(id,agreement_id,entry_id,original_id,document,actor_id) VALUES($1,$2,$3,$4,$5,$6)",
    [
      s.id,
      g.id,
      s.journalId,
      s.originalId ?? null,
      {
        ...s,
        entryDate: j.date,
        appliedMinor,
        theoreticalMinor: calculated.theoreticalMinor,
      },
      a.userId,
    ],
  );
  return { id: s.id, appliedMinor };
}

export type SettlementBinding = (
  client: DbClient,
  actor: InventoryActor,
) => Promise<ReferenceAuthority | null>;
export function createAnnualSettlementService(binding: SettlementBinding) {
  async function authority(
    c: DbClient,
    a: InventoryActor,
    p: SettlementPeriod,
  ) {
    requireInventoryIntegration();
    assertPeriod(p);
    const auth = await binding(c, a);
    invariant(
      auth &&
        validRef(auth.realmId) &&
        validRef(auth.subjectId) &&
        validRef(auth.generation),
      "settlement_target_unavailable",
      "Verified execution target required",
    );
    const table = (
      await c.query<{ ready: boolean }>(
        "SELECT to_regclass('public.custody_finance_commands') IS NOT NULL AS ready",
      )
    ).rows[0];
    invariant(
      table.ready,
      "schema_not_ready",
      "Annual settlement schema awaits installation",
    );
    const doctor = (
      await c.query(
        "SELECT id FROM parties WHERE id=$1 AND kind='doctor' FOR SHARE",
        [p.doctorId],
      )
    ).rows[0];
    invariant(doctor, "doctor_unavailable", "Doctor party not found");
    return auth;
  }
  const principal = (auth: ReferenceAuthority, a: InventoryActor) => ({
    ...auth,
    actorUserId: a.userId,
    username: a.username,
  });
  async function read(c: DbClient, a: InventoryActor, p: SettlementPeriod) {
    const auth = await authority(c, a, p);
    await scopeAccess(c, a, p, "view", true);
    const snapshot = await settlementSources(c, principal(auth, a), p);
    const reviews = (
      await c.query(
        `SELECT r.id,r.digest,r.document,r.original_post,
      (SELECT jsonb_agg(jsonb_build_object('id',d.id,'decision',d.decision,'reason',d.reason,'appealId',d.appeal_id) ORDER BY d.created_at,d.id)
       FROM custody_finance_decisions d WHERE d.review_id=r.id) decisions,
      (SELECT jsonb_build_object('id',f.id,'signedMinor',f.signed_minor,'entryId',f.entry_id) FROM custody_finance_postings f WHERE f.review_id=r.id) posting
      FROM custody_finance_reviews r WHERE r.realm=$1 AND r.doctor_id=$2 AND r.year=$3 AND r.currency=$4 ORDER BY r.created_at DESC,r.id LIMIT 50`,
        [auth.realmId, p.doctorId, p.year, p.currency],
      )
    ).rows;
    const opening = (
      await c.query(
        "SELECT location_id,lot_id,stocktake_id,qty::text FROM custody_finance_rollovers WHERE realm=$1 AND doctor_id=$2 AND year=$3 ORDER BY location_id,lot_id",
        [auth.realmId, p.doctorId, p.year],
      )
    ).rows;
    const permissions: string[] = [];
    for (const [kind, key] of Object.entries(keys)) {
      const who = await requireInventoryActor(c, a);
      if (key !== "object" && who.party_id === p.doctorId) continue;
      if (
        await inventoryAllowed(
          c,
          a,
          `inventory.custody.settlement.${key}`,
          key === "propose"
            ? a.role === "admin"
            : key === "object" &&
                (a.role === "admin" || who.party_id === p.doctorId),
        )
      )
        permissions.push(kind);
    }
    return { authority: auth, snapshot, reviews, opening, permissions };
  }

  async function command(
    c: DbClient,
    a: InventoryActor,
    raw: SettlementCommand,
  ) {
    requireInventoryIntegration();
    payloadIdentity(raw);
    const x = structuredClone(raw);
    invariant(
      x && Object.hasOwn(keys, x.kind) && uuid(x.nonce) && validRef(x.reason),
      "invalid_document",
      "An exact command, reference and reason are required",
    );
    const p = { doctorId: x.doctorId, year: x.year, currency: x.currency };
    // These writes and the native journal always share the caller's transaction.
    await c.query("SAVEPOINT annual_settlement_transaction");
    await c.query("RELEASE SAVEPOINT annual_settlement_transaction");
    const auth = await authority(c, a, p);
    invariant(
      x.authority?.realmId === auth.realmId &&
        x.authority.subjectId === auth.subjectId &&
        x.authority.generation === auth.generation,
      "settlement_target_mismatch",
      "Restore or account change requires reconciliation before a new command",
    );
    await scopeAccess(c, a, p, keys[x.kind], x.kind === "appeal");
    await lockPeriod(c, auth.realmId, p.doctorId);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      payloadIdentity([
        "custody.finance.nonce",
        auth.realmId,
        auth.subjectId,
        x.nonce,
      ]),
    ]);
    const previous = (
      await c.query<{
        request_digest: string;
        result: Record<string, unknown>;
      }>(
        "SELECT request_digest,result FROM custody_finance_commands WHERE realm=$1 AND subject=$2 AND nonce=$3",
        [auth.realmId, auth.subjectId, x.nonce],
      )
    ).rows[0];
    const requestDigest = digest(x);
    if (previous) {
      invariant(
        previous.request_digest === requestDigest,
        "idempotency_conflict",
        "A saved command changed",
      );
      return { ...previous.result, replayed: true };
    }
    let result: Record<string, unknown>;
    if (x.kind === "agreement")
      result = await saveAgreement(c, a, auth.realmId, p, x.agreement);
    else if (x.kind === "deduction")
      result = await linkJournal(
        c,
        a,
        auth.realmId,
        p,
        x.agreementId,
        x.source,
      );
    else if (x.kind === "register") {
      const snapshot = await settlementSources(c, principal(auth, a), p);
      invariant(
        validRef(x.reference) &&
          snapshot.agreementIds.length > 0 &&
          snapshot.deductionSources.length === 0 &&
          !snapshot.pending.some(
            (id) => id.startsWith("unlinked_deduction") || id === "period_open",
          ),
        "register_reconciliation_required",
        "A signed zero register for the closed year is required",
      );
      await c.query(
        "INSERT INTO custody_finance_zero_registers(realm,doctor_id,year,currency,id,reference,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          auth.realmId,
          p.doctorId,
          p.year,
          p.currency,
          x.nonce,
          x.reference,
          a.userId,
        ],
      );
      result = { id: x.nonce, registeredZero: true };
    } else if (x.kind === "propose") {
      const snapshot = await settlementSources(c, principal(auth, a), p);
      invariant(
        snapshot.counterAccounts.includes(x.counterAccount),
        "counteraccount_mismatch",
        "Use the account authorized by the signed agreement",
      );
      let signedMinor = snapshot.result.supplementalMinor;
      if (x.reversePost) {
        invariant(
          uuid(x.reversePost),
          "invalid_document",
          "Original posting ID required",
        );
        const original = (
          await c.query<{ signed_minor: string; document: Review["document"] }>(
            `SELECT f.signed_minor,r.document FROM custody_finance_postings f JOIN custody_finance_reviews r ON r.id=f.review_id
          WHERE f.id=$1 AND r.realm=$2 AND r.doctor_id=$3 AND r.year=$4 AND r.currency=$5 AND f.original_post IS NULL AND f.entry_id IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM custody_finance_postings opposite WHERE opposite.original_post=f.id)`,
            [x.reversePost, auth.realmId, p.doctorId, p.year, p.currency],
          )
        ).rows[0];
        invariant(
          original && original.document.counterAccount === x.counterAccount,
          "reversal_unavailable",
          "Original unreversed posted entry required",
        );
        signedMinor = -Number(original.signed_minor);
      }
      const fingerprint = digest(snapshot);
      await c.query(
        "INSERT INTO custody_finance_reviews(id,realm,doctor_id,year,currency,original_post,digest,document,actor_id,subject) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          x.nonce,
          auth.realmId,
          p.doctorId,
          p.year,
          p.currency,
          x.reversePost ?? null,
          fingerprint,
          {
            snapshot,
            signedMinor,
            counterAccount: x.counterAccount,
            reason: x.reason,
          },
          a.userId,
          auth.subjectId,
        ],
      );
      result = { id: x.nonce, signedMinor, status: snapshot.result.status };
    } else {
      invariant(uuid(x.reviewId), "invalid_document", "Review ID required");
      const r = (
        await c.query<Review>(
          "SELECT * FROM custody_finance_reviews WHERE id=$1 AND realm=$2 AND doctor_id=$3 AND year=$4 AND currency=$5 FOR UPDATE",
          [x.reviewId, auth.realmId, p.doctorId, p.year, p.currency],
        )
      ).rows[0];
      invariant(r, "review_not_found", "Review does not exist in this scope");
      const unresolved = (
        await c.query<{ id: string; subject: string; actor_id: number }>(
          `SELECT d.id,d.subject,d.actor_id FROM custody_finance_decisions d WHERE d.review_id=$1 AND d.decision='appeal'
        AND NOT EXISTS(SELECT 1 FROM custody_finance_decisions t WHERE t.appeal_id=d.id) ORDER BY d.id`,
          [r.id],
        )
      ).rows;
      if (x.kind === "appeal" || x.kind === "resolve") {
        if (x.kind === "resolve") {
          const appeal = unresolved.find((v) => v.id === x.appealId);
          invariant(appeal, "appeal_not_found", "Unresolved appeal required");
          requireIndependent(
            auth.subjectId,
            appeal.subject,
            a.userId,
            appeal.actor_id,
          );
        }
        await c.query(
          "INSERT INTO custody_finance_decisions(id,review_id,decision,reason,appeal_id,actor_id,subject) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [
            x.nonce,
            r.id,
            x.kind,
            x.reason,
            x.kind === "resolve" ? x.appealId : null,
            a.userId,
            auth.subjectId,
          ],
        );
        result = { id: x.nonce, reviewId: r.id, decision: x.kind };
      } else {
        const posted = (
          await c.query(
            "SELECT id FROM custody_finance_postings WHERE review_id=$1",
            [r.id],
          )
        ).rows[0];
        invariant(
          !posted && !unresolved.length,
          "review_on_hold",
          "An unposted review with all appeals resolved is required",
        );
        requireIndependent(auth.subjectId, r.subject, a.userId, r.actor_id);
        const snapshot = await settlementSources(c, principal(auth, a), p);
        invariant(
          digest(snapshot) === r.digest,
          "stale_review",
          "Evidence or prior postings changed since this proposal",
        );
        const signed = r.document.signedMinor;
        invariant(
          (r.original_post ||
            snapshot.result.status === "ready_for_authorized_review") &&
            signed !== null,
          "provisional_review",
          "Complete source evidence required",
        );
        if (x.kind === "approve") {
          invariant(
            validRef(x.reconciledRegisterRef) && x.expectedDigest === r.digest,
            "register_reconciliation_required",
            "Certify the full signed deduction register and closing counts against this exact review",
          );
          await c.query(
            "INSERT INTO custody_finance_decisions(id,review_id,decision,reason,actor_id,subject,register_ref) VALUES($1,$2,'approve',$3,$4,$5,$6)",
            [
              x.nonce,
              r.id,
              x.reason,
              a.userId,
              auth.subjectId,
              x.reconciledRegisterRef,
            ],
          );
          result = { id: x.nonce, reviewId: r.id, decision: "approve" };
        } else {
          const approval = (
            await c.query<{ actor_id: number; subject: string }>(
              "SELECT actor_id,subject FROM custody_finance_decisions WHERE review_id=$1 AND decision='approve'",
              [r.id],
            )
          ).rows[0];
          invariant(
            approval,
            "approval_required",
            "Independent management approval required",
          );
          requireIndependent(
            auth.subjectId,
            approval.subject,
            a.userId,
            approval.actor_id,
          );
          if (signed === 0)
            invariant(
              !snapshot.priorPostingIds.length,
              "already_balanced",
              "A prior posting already settled this period",
            );
          const date = (
            await c.query<{ today: string }>(
              "SELECT (now() AT TIME ZONE 'Asia/Aden')::date::text today",
            )
          ).rows[0].today;
          const entryId =
            signed === 0
              ? null
              : await createNonCashManualEntryInTransaction(c, {
                  date,
                  createdBy: a.username,
                  description: `Custody settlement / doctor ${p.doctorId} / ${p.year} / ${r.id} / ${x.reason}`,
                  lines: [
                    {
                      accountCode: "2106",
                      currency: p.currency,
                      amountMinor: Math.abs(signed),
                      side: signed > 0 ? "credit" : "debit",
                    },
                    {
                      accountCode: r.document.counterAccount,
                      currency: p.currency,
                      amountMinor: Math.abs(signed),
                      side: signed > 0 ? "debit" : "credit",
                    },
                  ],
                });
          await c.query(
            "INSERT INTO custody_finance_postings(id,review_id,original_post,entry_id,signed_minor,actor_id,subject,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            [
              x.nonce,
              r.id,
              r.original_post,
              entryId,
              signed,
              a.userId,
              auth.subjectId,
              x.reason,
            ],
          );
          if (!r.original_post)
            for (const count of snapshot.counts) {
              const saved = await c.query(
                `INSERT INTO custody_finance_rollovers(realm,doctor_id,year,location_id,lot_id,stocktake_id,qty,created_by)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING lot_id`,
                [
                  auth.realmId,
                  p.doctorId,
                  p.year + 1,
                  count.locationId,
                  count.lotId,
                  count.stocktakeId,
                  count.qty,
                  a.userId,
                ],
              );
              if (!saved.rowCount)
                invariant(
                  (
                    await c.query(
                      `SELECT 1 FROM custody_finance_rollovers WHERE realm=$1 AND doctor_id=$2 AND year=$3 AND location_id=$4 AND lot_id=$5 AND stocktake_id=$6 AND qty=$7`,
                      [
                        auth.realmId,
                        p.doctorId,
                        p.year + 1,
                        count.locationId,
                        count.lotId,
                        count.stocktakeId,
                        count.qty,
                      ],
                    )
                  ).rowCount,
                  "opening_balance_changed",
                  "Previously carried physical balance changed",
                );
            }
          result = {
            id: x.nonce,
            reviewId: r.id,
            signedMinor: signed,
            entryId,
            posted: true,
          };
        }
      }
    }
    await writeInventoryAudit(c, a, "custody_annual_finance", x.nonce, x.kind, {
      doctorPartyId: p.doctorId,
      year: p.year,
      currency: p.currency,
      reason: x.reason,
    });
    await c.query(
      "INSERT INTO custody_finance_commands(realm,subject,generation,nonce,request_digest,result) VALUES($1,$2,$3,$4,$5,$6)",
      [
        auth.realmId,
        auth.subjectId,
        auth.generation,
        x.nonce,
        requestDigest,
        result,
      ],
    );
    return { ...result, replayed: false };
  }
  return { read, command };
}
