"use client";

import { useContext, useLayoutEffect, useState } from "react";
import { APPLIANCE_LABEL, ARCHES_LABEL } from "@/lib/ortho";
import { makeAssessmentOwnerV2 } from "@/lib/ortho-assessment-owner-v2";
import { OrthoCaseAssessmentV2, type AssessmentLifetimeV2 } from "../OrthoCaseAssessmentV2";
import { OrthoTreatmentStrategy, type StrategyLifetime } from "../OrthoTreatmentStrategy";
import { useSession } from "../SessionProvider";
import { type OrthoCase } from "./patientOrthoHelpers";
import { OrthoOwnerContext, useOrthoDraft } from "./patientOrthoLifecycle";

/** The new planning UI shares the existing case-owner draft and mutation guard. */
export function OrthoStrategyPanel({ patientId, caseRow }: { patientId: number; caseRow: OrthoCase }) {
  const life = useOrthoDraft(`strategy:${caseRow.id}`, patientId, caseRow.id);
  const [, redrawStrategy] = useState(0);
  useLayoutEffect(() => {
    const notify = () => { if (life.viewActive()) redrawStrategy(value => value + 1); };
    return life.draft.strategyView.subscribe(notify);
  }, [life]);
  const notifyStrategy = (refresh = false) => {
    if (!life.caseGranted() || !life.draft.active) return;
    life.draft.strategyView.notify(refresh);
  };
  const [document, setDocument] = life.field("document", "");
  const [problemLabel, setProblemLabel] = life.field("problemLabel", "");
  const [problemSite, setProblemSite] = life.field("problemSite", "");
  const lifetime: StrategyLifetime = {
    identity: life.draft, active: life.viewActive, editable: life.editable, denied: () => life.owner.deny(),
    busy: life.draft.busy, uncertain: life.draft.uncertain, dirty: life.draft.dirty,
    readVersion: life.draft.strategyView.readVersion, refresh: () => notifyStrategy(true),
    values: { document, problemLabel, problemSite },
    change: (field, value) => ({ document: setDocument, problemLabel: setProblemLabel, problemSite: setProblemSite })[field](value),
    settle: (field, value) => { life.settle(field, value); notifyStrategy(); },
    begin: () => {
      const operation = life.begin(life.session?.role === "doctor" || life.session?.role === "admin");
      if (!operation) return null;
      return { current: () => life.current(operation), checkHeaders: response => life.checkHeaders(response, operation),
        markUncertain: () => { life.uncertain(); notifyStrategy(); },
        finish: () => { life.finish(operation); notifyStrategy(); } };
    },
    beginRetry: () => {
      const operation = life.beginRetry(life.session?.role === "doctor" || life.session?.role === "admin");
      if (!operation) return null;
      return { current: () => life.current(operation), checkHeaders: response => life.checkHeaders(response, operation),
        markUncertain: () => { life.uncertain(); notifyStrategy(); },
        finish: () => { life.finish(operation); notifyStrategy(); } };
    },
  };
  return <OrthoTreatmentStrategy patientId={patientId} orthoCaseId={caseRow.id}
    caseTitle={`تقويم ${(caseRow.appliance === null ? "الجهاز غير مسجل" : APPLIANCE_LABEL[caseRow.appliance])} · ${(caseRow.arches === null ? "نطاق العلاج غير مسجل" : ARCHES_LABEL[caseRow.arches])}`} lifetime={lifetime} />;
}

/** Dedicated assessment lifetime survives parent reads and pillar remounts.
 * It never uses the strategy document or acknowledges a write from GET. */
export function OrthoAssessmentPanelV2({ patientId, caseRow, sectionView }: { patientId: number; caseRow: OrthoCase; sectionView?: "interview" | "extraoral" | "intraoral" | "measurements" }) {
  const parent = useContext(OrthoOwnerContext)!;
  const session = useSession();
  const canWrite = (session?.role === "admin" || session?.role === "doctor") &&
    (session?.effectivePermissions?.canDocumentClinicalVisit ?? session?.permissions?.canDocumentClinicalVisit) !== false;
  const [opened, setOpened] = useState(() => parent.assessments.has(caseRow.id));
  if (!opened) return <button type="button" className="mb-4 min-h-11 rounded-lg border px-3 py-2 text-sm"
    onClick={() => { if (parent.active && !parent.denied && parent.clinical) setOpened(true); }}>فتح التقييم السريري والقياسات</button>;
  if (!canWrite) return <OrthoCaseAssessmentV2 patientId={patientId} orthoCaseId={caseRow.id} sectionView={sectionView} />;
  return <OwnedAssessmentV2 patientId={patientId} caseRow={caseRow} sectionView={sectionView} />;
}

function OwnedAssessmentV2({ patientId, caseRow, sectionView }: { patientId: number; caseRow: OrthoCase; sectionView?: "interview" | "extraoral" | "intraoral" | "measurements" }) {
  const parent = useContext(OrthoOwnerContext)!;
  const [owner] = useState(() => parent.assessments.get(caseRow.id) ?? makeAssessmentOwnerV2({
    patientId, orthoCaseId: caseRow.id,
    authorized: () => parent.active && !parent.denied && parent.clinical && parent.cases.some(row => row.id === caseRow.id),
    deny: () => parent.deny(),
  }));
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    parent.assessments.set(caseRow.id, owner); owner.activate();
    const unsubscribe = owner.subscribe(() => redraw(value => value + 1));
    return unsubscribe; // Parent retirement owns disposal, not a temporary view.
  }, [owner, parent, caseRow.id]);
  const lifetime: AssessmentLifetimeV2 = {
    identity: owner, active: owner.active, editable: owner.editable, denied: owner.denied,
    busy: owner.busy, uncertain: owner.uncertain, dirty: owner.dirty, readVersion: owner.readVersion,
    values: { document: owner.document }, change: (_field, value) => owner.change(value),
    settle: (_field, value) => owner.settle(value), refresh: owner.refresh,
    begin: owner.begin, beginRetry: owner.beginRetry,
  };
  return <OrthoCaseAssessmentV2 patientId={patientId} orthoCaseId={caseRow.id} lifetime={lifetime} sectionView={sectionView} />;
}
