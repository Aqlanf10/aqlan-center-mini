import type { AuditAction } from "../audit";
import { validateAndRecomputeCephAnalysis } from "../orthocore/orthoMath";
import type { OrthoPermissionKey } from "../orthocore/orthoPermissions";
import type { MeasurementAnalysis, PatientCase } from "../orthocore/types";
import {
  parseOptionalInt,
  stableJson,
  type ExistingWorkspaceRow,
  type ExtendedWorkspaceWriteCommand,
  type WorkspaceSaveValidationError,
} from "./helpers";

export interface VerifiedAnalysesResult {
  ok: true;
  verifiedAnalyses: MeasurementAnalysis[];
  latestCeph: MeasurementAnalysis | undefined;
  landmarkCount: number;
  isCalibrated: boolean;
  firstApproverUid: number | null;
  secondApproverUid: number | null;
  isCephReviewed: boolean;
  auditEvents: AuditAction[];
}

export function verifyAndApproveWorkspaceAnalyses(params: {
  incoming: PatientCase;
  prevWorkspace: PatientCase;
  existingRow: ExistingWorkspaceRow | null;
  command?: ExtendedWorkspaceWriteCommand;
  actor: string;
  actorUserId: number;
  nowIso: string;
  hasPerm: (key: OrthoPermissionKey) => boolean;
  canReopenApproved: boolean;
}): VerifiedAnalysesResult | WorkspaceSaveValidationError {
  const { incoming, prevWorkspace, existingRow, command, actor, actorUserId, nowIso, hasPerm, canReopenApproved } =
    params;
  const auditEvents: AuditAction[] = [];

  // 5. Cephalometrics & Cast Analyses: Server-side recomputation + >= 24 landmarks + Dual Independent Clinician Approval
  const prevAnalysesById = new Map((prevWorkspace.analyses ?? []).map((a) => [a.id, a]));
  const mediaById = new Map((incoming.media ?? prevWorkspace.media ?? []).map((m) => [m.id, m]));
  const verifiedAnalyses: MeasurementAnalysis[] = [];

  const incomingAnalyses = incoming.analyses ?? prevWorkspace.analyses ?? [];
  const analysesChanged =
    command === "approve_ceph" || stableJson(incomingAnalyses) !== stableJson(prevWorkspace.analyses);

  const nonWebCephIndices = incomingAnalyses
    .map((a, idx) => (a.analysisType === "cephalometric" && !a.id.startsWith("webceph-") ? idx : -1))
    .filter((i) => i >= 0);
  const latestIncomingCephIdx =
    nonWebCephIndices.length > 0 ? nonWebCephIndices[nonWebCephIndices.length - 1] : -1;

  if (command === "approve_ceph" && latestIncomingCephIdx < 0) {
    return {
      ok: false,
      status: 400,
      code: "missing_ceph_analysis",
      message: "لا يوجد تحليل سيفالومتري للاعتماد.",
    };
  }

  if (analysesChanged) {
    const canWriteMeasurement = hasPerm("ortho.measurement.perform") || hasPerm("ortho.measurement.edit");
    for (let idx = 0; idx < incomingAnalyses.length; idx++) {
      const a = incomingAnalyses[idx];
      if (a.id.startsWith("webceph-")) {
        verifiedAnalyses.push(a);
        continue;
      }
      const prevA = prevAnalysesById.get(a.id);
      const prevFullyApproved = Boolean(prevA?.approvedBy);

      const stripApprovalFields = (item: MeasurementAnalysis | undefined) =>
        item
          ? {
              ...item,
              metrics: undefined,
              landmarkCount: undefined,
              approvalStatus: undefined,
              approvedBy: undefined,
              approvedVersion: undefined,
              approvedByUserId: undefined,
              approvedAt: undefined,
              secondaryApprovedBy: undefined,
              secondaryApprovedByUserId: undefined,
              secondaryApprovedAt: undefined,
            }
          : null;

      const contentEdited = !prevA || stableJson(stripApprovalFields(a)) !== stableJson(stripApprovalFields(prevA));
      const approvalRemoved =
        Boolean(prevA?.approvedBy && !a.approvedBy) ||
        Boolean(prevA?.secondaryApprovedBy && !a.secondaryApprovedBy);

      if (prevFullyApproved && (contentEdited || approvalRemoved) && !canReopenApproved) {
        return {
          ok: false,
          status: 409,
          code: "locked_ceph_analysis",
          message: "التحليل السيفالومتري معتمد نهائيًا؛ لا يمكن تعديله إلا بعد إعادة فتحه بصلاحية رسمية.",
        };
      }

      if (contentEdited && !canWriteMeasurement) {
        return {
          ok: false,
          status: 403,
          code: "forbidden_domain_ceph",
          message: "لا تملك صلاحية إنشاء أو تعديل القياسات والتحليلات السيفالومترية.",
        };
      }

      if (a.analysisType === "cephalometric") {
        const linkedMedia = a.linkedMediaId ? mediaById.get(a.linkedMediaId) : undefined;
        const effectivePxPerMm = a.pixelsPerMm ?? linkedMedia?.calibration?.pixelsPerMm ?? null;
        const recomputed = validateAndRecomputeCephAnalysis({
          landmarks: a.landmarks ?? {},
          calibrationValid: Boolean(a.calibrationValid || (effectivePxPerMm && effectivePxPerMm > 0)),
          pixelsPerMm: effectivePxPerMm,
          analysisSystem: a.analysisSystem ?? a.title ?? "all",
        });

        let approvedBy = prevA?.approvedBy;
        let approvedByUserId = prevA?.approvedByUserId;
        let approvedAt = prevA?.approvedAt;
        let secondaryApprovedBy = prevA?.secondaryApprovedBy;
        let secondaryApprovedByUserId = prevA?.secondaryApprovedByUserId;
        let secondaryApprovedAt = prevA?.secondaryApprovedAt;

        if (prevA?.approvedBy && (approvalRemoved || contentEdited) && canReopenApproved) {
          approvedBy = undefined;
          approvedByUserId = undefined;
          approvedAt = undefined;
          secondaryApprovedBy = undefined;
          secondaryApprovedByUserId = undefined;
          secondaryApprovedAt = undefined;
        }

        const isCommandTarget = command === "approve_ceph" && idx === latestIncomingCephIdx;
        const clientRequestsFirstApproval =
          (!prevA?.approvedBy && Boolean(a.approvedBy)) || (isCommandTarget && !prevA?.approvedBy);
        const clientRequestsSecondApproval =
          (Boolean(prevA?.approvedBy) && !prevA?.secondaryApprovedBy && Boolean(a.secondaryApprovedBy)) ||
          (isCommandTarget && Boolean(prevA?.approvedBy) && !prevA?.secondaryApprovedBy);

        if (clientRequestsFirstApproval || clientRequestsSecondApproval) {
          if (!hasPerm("ortho.measurement.approve")) {
            return {
              ok: false,
              status: 403,
              code: "forbidden_approve_ceph",
              message: "اعتماد التحليل السيفالومتري يتطلب صلاحية اعتماد القياسات (ortho.measurement.approve).",
            };
          }
          if (
            !recomputed.validForApproval ||
            a.isManualEntry ||
            a.isExamplePreview ||
            a.analysisSystem === "manual" ||
            (prevA?.approvedBy && (contentEdited || approvalRemoved))
          ) {
            return {
              ok: false,
              status: 400,
              code: "invalid_ceph_for_approval",
              message:
                recomputed.reasonAr ||
                "لا يمكن اعتماد التحليل السيفالومتري قبل استيفاء المعايرة و24 نقطة تشريحية صحيحة.",
            };
          }

          if (clientRequestsFirstApproval) {
            approvedBy = actor;
            approvedByUserId = String(actorUserId);
            approvedAt = nowIso;
            secondaryApprovedBy = undefined;
            secondaryApprovedByUserId = undefined;
            secondaryApprovedAt = undefined;
            auditEvents.push("ortho.ceph.approve");
          } else if (clientRequestsSecondApproval && approvedBy) {
            const firstUid = parseOptionalInt(approvedByUserId) ?? existingRow?.ceph_approved_by_user_id ?? null;
            if (
              approvedBy.trim().toLowerCase() === actor.trim().toLowerCase() ||
              (firstUid !== null && firstUid === actorUserId)
            ) {
              return {
                ok: false,
                status: 400,
                code: "dual_approval_same_clinician",
                message:
                  "المراجعة الثانية اختيارية ويجب أن يسجلها طبيب مستقل مختلف عن الطبيب الأول.",
              };
            }
            secondaryApprovedBy = actor;
            secondaryApprovedByUserId = String(actorUserId);
            secondaryApprovedAt = nowIso;
            auditEvents.push("ortho.ceph.approve");
          }
        }

        const approvalStatus =
          approvedBy && (secondaryApprovedBy || clientRequestsFirstApproval || prevA?.approvalStatus === "approved")
            ? ("approved" as const)
            : approvedBy
              ? ("pending_second_approval" as const)
              : ("draft" as const);

        verifiedAnalyses.push({
          ...a,
          landmarkCount: recomputed.validLandmarkCount,
          metrics: recomputed.recomputedMetrics.length > 0 ? recomputed.recomputedMetrics : a.metrics,
          approvalStatus,
          approvedVersion: approvedBy
            ? clientRequestsFirstApproval || clientRequestsSecondApproval
              ? a.version
              : prevA?.approvedVersion
            : undefined,
          approvedBy,
          approvedByUserId,
          approvedAt,
          secondaryApprovedBy,
          secondaryApprovedByUserId,
          secondaryApprovedAt,
        });
      } else {
        let approvedBy = prevA?.approvedBy;
        let approvedAt = prevA?.approvedAt;
        if (!prevA?.approvedBy && a.approvedBy) {
          if (!hasPerm("ortho.measurement.approve")) {
            return {
              ok: false,
              status: 403,
              code: "forbidden_approve_analysis",
              message: "لا تملك صلاحية اعتماد القياسات السريرية.",
            };
          }
          approvedBy = actor;
          approvedAt = nowIso;
        }
        verifiedAnalyses.push({
          ...a,
          approvedBy,
          approvedAt,
        });
      }
    }
  } else {
    verifiedAnalyses.push(...(prevWorkspace.analyses ?? []));
  }

  const orthoCephAnalyses = verifiedAnalyses.filter(
    (a) => a.analysisType === "cephalometric" && !a.id.startsWith("webceph-"),
  );
  const latestCeph = orthoCephAnalyses[orthoCephAnalyses.length - 1];
  const landmarkCount = latestCeph ? (latestCeph.landmarkCount ?? Object.keys(latestCeph.landmarks ?? {}).length) : 0;
  const isCalibrated = Boolean(latestCeph?.calibrationValid);
  const firstApproverUid =
    parseOptionalInt(latestCeph?.approvedByUserId) ??
    (latestCeph?.approvedBy ? (existingRow?.ceph_approved_by_user_id ?? null) : null);
  const secondApproverUid =
    parseOptionalInt(latestCeph?.secondaryApprovedByUserId) ??
    (latestCeph?.secondaryApprovedBy ? (existingRow?.ceph_second_approved_by_user_id ?? null) : null);

  const isCephReviewed = Boolean(
    isCalibrated &&
      landmarkCount >= 24 &&
      latestCeph?.approvedBy &&
      (latestCeph.approvalStatus === "approved" || latestCeph.secondaryApprovedBy) &&
      (!latestCeph.secondaryApprovedBy ||
        (latestCeph.approvedBy.trim().toLowerCase() !== latestCeph.secondaryApprovedBy.trim().toLowerCase() &&
          (firstApproverUid === null || secondApproverUid === null || firstApproverUid !== secondApproverUid))),
  );

  return {
    ok: true,
    verifiedAnalyses,
    latestCeph,
    landmarkCount,
    isCalibrated,
    firstApproverUid,
    secondApproverUid,
    isCephReviewed,
    auditEvents,
  };
}
