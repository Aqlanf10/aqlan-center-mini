import { CLINIC_BASE_CURRENCY, requireCurrency, type Currency } from "../../money";
import {
  convertQuantity,
  invariant,
  positiveId,
  quantityAtoms,
  quantityText,
  type UnitConversionSnapshot,
} from "../quantities";
import {
  freeze,
  identifier,
  minorAmount,
  payloadIdentity,
  reason,
  unique,
  validateValuation,
  type MoneyAmount,
  type ValuationSnapshot,
} from "./shared";

export interface RequestLine {
  readonly id: string; readonly itemId: number; readonly quantity: string;
  readonly conversion: UnitConversionSnapshot;
}
export interface RequestRevision {
  readonly id: string; readonly version: number; readonly branchId: string; readonly requestedBy: number;
  readonly reason: string; readonly proposedSupplierPartyId: number | null;
  readonly value: MoneyAmount | null; readonly lines: readonly RequestLine[];
}
export interface RequestApproval {
  readonly requestId: string; readonly requestVersion: number; readonly requestIdentity: string;
  readonly branchId: string; readonly actorId: number; readonly policyVersion: number;
  readonly selfApprovalReason: string | null; readonly status: "approved" | "partially_approved" | "rejected";
  readonly valueCeiling: ValuationSnapshot | null;
  readonly lines: ReadonlyArray<{ readonly lineId: string; readonly itemId: number; readonly baseQuantity: string; readonly reason: string }>;
}

export function validateRequest(request: RequestRevision): void {
  identifier(request.id, "request id"); identifier(request.branchId, "branch id");
  positiveId(request.version, "request version"); positiveId(request.requestedBy, "requester");
  reason(request.reason);
  if (request.proposedSupplierPartyId !== null) positiveId(request.proposedSupplierPartyId, "supplier");
  if (request.value) { requireCurrency(request.value.currency, "request value", request.id); minorAmount(request.value.amountMinor); }
  invariant(request.lines.length > 0, "empty_request", "A request must have lines");
  unique(request.lines, (line) => line.id, "request line");
  for (const line of request.lines) {
    positiveId(line.itemId, "request item");
    invariant(line.conversion.itemId === line.itemId, "item_mismatch", "Conversion belongs to a different item");
    convertQuantity(line.quantity, line.conversion);
  }
}

export function approveRequest(input: {
  readonly request: RequestRevision; readonly state: "submitted" | "in_review";
  readonly actorId: number; readonly canApprove: boolean; readonly allowedBranchIds: readonly string[];
  readonly policy: { readonly version: number; readonly currency: Currency; readonly limitMinor: number; readonly allowSelfApproval: boolean };
  readonly selfApprovalReason: string | null; readonly valuation: ValuationSnapshot | null;
  readonly decisions: readonly { readonly lineId: string; readonly quantity: string; readonly reason: string }[];
}): RequestApproval {
  const { request } = input;
  validateRequest(request);
  invariant(input.state === "submitted" || input.state === "in_review", "invalid_transition", "Only a submitted request can be approved");
  positiveId(input.actorId, "approval actor"); positiveId(input.policy.version, "approval policy version");
  invariant(input.canApprove === true && input.allowedBranchIds.includes(request.branchId), "approval_forbidden", "Approval authority does not cover this branch");
  if (input.actorId === request.requestedBy) {
    invariant(input.policy.allowSelfApproval === true, "self_approval_forbidden", "Policy does not authorize self approval");
    reason(input.selfApprovalReason);
  }
  minorAmount(input.policy.limitMinor);
  invariant(input.policy.currency === CLINIC_BASE_CURRENCY, "unsupported_policy_currency", "This policy uses explicit YER approval limits");
  if (request.value) {
    invariant(input.valuation !== null, "missing_valuation", "A monetary request needs a fixed approval valuation");
    validateValuation(input.valuation);
    invariant(input.valuation.purpose === "approval_estimate" && input.valuation.currency === request.value.currency
      && input.valuation.amountMinor === request.value.amountMinor, "valuation_mismatch", "Approval must value this request's exact original amount");
    invariant(input.valuation.baseAmountMinor <= input.policy.limitMinor, "approval_limit", "Request exceeds the authorized currency-valued approval limit");
  } else invariant(input.valuation === null, "valuation_mismatch", "An unknown request value cannot be silently replaced by a valuation");
  const decisions = unique(input.decisions, (line) => line.lineId, "approval decision");
  invariant(decisions.size === request.lines.length, "incomplete_decision", "Every requested line needs an explicit decision");
  let all = true; let any = false;
  const lines = request.lines.map((line) => {
    const decision = decisions.get(line.id);
    invariant(decision, "incomplete_decision", "Approval decision is missing");
    const original = quantityAtoms(convertQuantity(line.quantity, line.conversion).baseQuantity);
    const approved = quantityAtoms(convertQuantity(decision.quantity, line.conversion, true).baseQuantity, 3, true);
    invariant(approved <= original, "approval_quantity", "Approved quantity exceeds the requested quantity");
    if (approved !== original) { all = false; reason(decision.reason); }
    if (approved > 0n) any = true;
    return { lineId: line.id, itemId: line.itemId, baseQuantity: quantityText(approved), reason: decision.reason };
  });
  return freeze({ requestId: request.id, requestVersion: request.version, requestIdentity: payloadIdentity(request),
    branchId: request.branchId, actorId: input.actorId, policyVersion: input.policy.version,
    selfApprovalReason: input.selfApprovalReason, status: all ? "approved" : any ? "partially_approved" : "rejected",
    valueCeiling: input.valuation ? { ...input.valuation } : null, lines });
}

export function requireCurrentApproval(request: RequestRevision, approval: RequestApproval): void {
  validateRequest(request);
  invariant(approval.requestId === request.id && approval.requestVersion === request.version
    && approval.requestIdentity === payloadIdentity(request) && approval.branchId === request.branchId,
    "stale_approval", "Approval does not authorize this exact request revision/content");
  invariant(approval.status === "approved" || approval.status === "partially_approved", "request_not_approved", "The request is not approved");
  positiveId(approval.actorId, "approval actor"); positiveId(approval.policyVersion, "approval policy version");
  const lines = unique(approval.lines, (line) => line.lineId, "approved line");
  invariant(lines.size === request.lines.length, "incomplete_decision", "Approval does not cover the exact request lines");
  for (const requested of request.lines) {
    const approved = lines.get(requested.id);
    invariant(approved && approved.itemId === requested.itemId, "item_mismatch", "Approval line belongs to a different item");
    invariant(quantityAtoms(approved.baseQuantity, requested.conversion.basePrecision, true)
      <= quantityAtoms(convertQuantity(requested.quantity, requested.conversion).baseQuantity),
    "approval_quantity", "Stored approval exceeds requested quantity");
  }
  if (approval.valueCeiling !== null) {
    validateValuation(approval.valueCeiling);
    invariant(request.value && approval.valueCeiling.purpose === "approval_estimate"
      && approval.valueCeiling.currency === request.value.currency && approval.valueCeiling.amountMinor === request.value.amountMinor,
    "valuation_mismatch", "Stored value approval differs from the approved request");
  }
}
