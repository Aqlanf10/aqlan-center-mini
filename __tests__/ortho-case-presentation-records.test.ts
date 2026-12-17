import { clinicalWorkspaceAccess } from "../lib/ortho-privacy";
import { filterWorkspaceByPrivacy } from "../lib/ortho-workspace-store";
import { presentationRecord } from "../lib/ortho-presentation-records";
import { buildDrawing } from "../lib/ortho-presentation-drawing";
import { caseReportSections } from "../components/ortho/orthocore/services/pptxExport";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCasePresentationDeck, generateEditablePptxBytes } from "../lib/ortho-case-presentation";
import { createDefaultOrthoWorkspace } from "../lib/ortho-workspace-types";

function fixture() {
  return { clinicName: "Synthetic clinic", patientName: "Synthetic patient", patientCode: "SYN-01",
    record: createDefaultOrthoWorkspace(1, 29), lang: "en" as const };
}

describe("recorded values in case presentations", () => {
  it("exports a case cover for an empty record without inferring a clinical finding or consent", () => {
    const deck = buildCasePresentationDeck(fixture());
    expect(deck.anonymized).toBe(false);
    expect(deck.slides).toEqual([{
      id: "cover", titleAr: "Orthodontic case presentation", subtitleAr: "Orthodontic case #29",
      bulletsAr: ["Synthetic patient · SYN-01"], approvalBadgeAr: "", footerAr: "Synthetic clinic", rtl: false,
    }]);
  });

  it("includes recorded history and signed diagnosis and plan, and omits draft interpretations and unselected sections", () => {
    const data = fixture();
    data.record.questionnaire.chiefComplaint = "Patient's own words <&>";
    data.record.diagnosisSummary.finalDiagnosisAr = "Recorded diagnosis";
    data.record.treatmentPlan.primaryGoals = ["Recorded goal"];
    data.record.orthoCoreCase = { analyses: [{ metrics: [{ value: 82, label: "Unapproved metric" }] }] };
    const draft = buildCasePresentationDeck(data);
    expect(draft.slides.map(s => s.id)).toEqual(["cover", "case_history"]);
    expect(draft.slides[1].bulletsAr).toEqual(["Chief complaint · Patient's own words <&>"]);
    const signed = { approvedBy: "Synthetic doctor", approvedAt: "2025-01-15T10:00:00Z" };
    Object.assign(data.record.diagnosisSummary, signed);
    Object.assign(data.record.treatmentPlan, signed);
    const signedDeck = buildCasePresentationDeck({ ...data, selectedSlideIds: ["treatment_plan","problem_diagnosis"] });
    expect(signedDeck.slides.map(s => s.bulletsAr)).toEqual([["Goal · Recorded goal"], ["Diagnosis · Recorded diagnosis"]]);
    expect(JSON.stringify(signedDeck)).not.toContain("Unapproved metric");
    const visits = buildCasePresentationDeck({ ...data, selectedSlideIds: ["sessions_timeline"],
      sessionSummaries: [{ id: 10, date: "2026-01-30", upperWire: "Recorded wire" }] });
    expect(visits.slides.map(s => s.bulletsAr)).toEqual([["Date · 2026-01-30","Upper wire · Recorded wire"]]);
  });

  it.each([
    ["aligning", "التسوية والمحاذاة"], ["working", "المرحلة العاملة"],
    ["finishing", "الإنهاء"], ["retention", "التثبيت"],
  ])("labels %s in Arabic without changing English or the recorded value", (phase, label) => {
    const session = { id: 10, date: "2026-01-30", phase, upperWire: "014 NiTi" };
    const before = structuredClone(session);
    const data = { ...fixture(), selectedSlideIds: ["sessions_timeline"], sessionSummaries: [session] };
    expect(buildCasePresentationDeck({ ...data, lang: "ar" }).slides[0].bulletsAr)
      .toEqual(["التاريخ · 2026-01-30", `المرحلة · ${label}`, "السلك العلوي · 014 NiTi"]);
    expect(buildCasePresentationDeck(data).slides[0].bulletsAr)
      .toEqual(["Date · 2026-01-30", `Phase · ${phase}`, "Upper wire · 014 NiTi"]);
    expect(session).toEqual(before);
  });

  it("does not infer missing phases or replace unrecognized historical phase text", () => {
    for (const lang of ["ar", "en"] as const) {
      const deck = buildCasePresentationDeck({ ...fixture(), lang, selectedSlideIds: ["sessions_timeline"],
        sessionSummaries: [{ id: 1, date: "", phase: null, done: "Synthetic unknown phase" },
          { id: 2, date: "", phase: "historical-custom" }] });
      expect(deck.slides[0].bulletsAr).toEqual([`${lang === "ar" ? "الإجراء" : "Procedure"} · Synthetic unknown phase`]);
      expect(deck.slides[1].bulletsAr).toEqual([`${lang === "ar" ? "المرحلة" : "Phase"} · historical-custom`]);
    }
  });

  it("places one native picture for a selected document, preserving its ID, exact bytes and aspect ratio", () => {
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMUsalgYGAAAAOSAMrfzQRPAAAAAElFTkSuQmCC", "base64");
    const asset = { docId: 81, title: "Patient photograph", ext: "png" as const, bytes };
    const deck = buildCasePresentationDeck({ ...fixture(), mediaAssets: [asset,asset] });
    expect(deck.slides.map(s => s.id)).toEqual(["cover","photo-81"]);
    const image = deck.slides[1].images![0];
    expect(image.cx).toBe(image.cy * 2);
    const directory = mkdtempSync(join(tmpdir(), "ortho-presentation-"));
    try {
      const file = join(directory, "synthetic.pptx");
      writeFileSync(file, generateEditablePptxBytes(deck));
      expect(execFileSync("unzip", ["-p",file,"ppt/media/image1.png"])).toEqual(bytes);
      const xml = execFileSync("unzip", ["-p",file,"ppt/slides/slide*.xml"], { encoding: "utf8" });
      expect(xml.match(/<p:pic>/g)).toHaveLength(1);
      expect(xml).toContain("Document #81");
      expect(xml).toContain("Orthodontic case #29");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

it("exports active studio exam fields and respects explicit clearing and legacy zero", () => {
  const data = fixture();
  data.record.clinicalExam.intraoral.overjetMm = 7;
  data.record.clinicalExam.intraoral.overbiteMm = 0;
  data.record.orthoCoreCase = { clinicalExam: {
    intraoral: { overjetMm: { status: "not_examined", value: "old" } },
    extraoral: { profile: { status: "finding", value: "SYN-profile" } },
  } };
  const exam = buildCasePresentationDeck(data).slides.find(slide => slide.id === "clinical_exam");
  expect(exam?.bulletsAr).toEqual(["Profile · SYN-profile", "Overbite · 0 mm"]);
});

it("keeps signed measurement tables editable and excludes drafts and uncalibrated lengths", () => {
  const data = fixture();
  const signed = { approvedBy: "Synthetic", approvedAt: "2026-01-01", stage: "T1", version: 3 };
  const metrics = Array.from({ length: 9 }, (_, value) => ({ key: "Angle" + value, unit: "deg", value }));
  const ceph = { ...signed, analysisType: "cephalometric", templateName: "SYN-CEPH",
    metrics: [...metrics, { key: "Missing", unit: "deg", value: null }, { key: "Unscaled", unit: "mm", value: 5 }] };
  data.record.orthoCoreCase = { analyses: [
    ceph, { ...ceph, templateName: "Unsigned", approvedBy: "" }, { ...ceph, templateName: "Draft", approvalStatus: "draft" },
    { ...signed, analysisType: "mixed_dentition", calibrationValid: true, metrics: [{ key: "Width", value: 12, unit: "mm" }] },
    { ...signed, analysisType: "photo_analysis", metrics: [metrics[2]] },
  ] };
  const deck = buildCasePresentationDeck({ ...data, selectedSlideIds: ["model_results", "ceph_results", "photo_results"] });
  expect(deck.slides.map(slide => slide.tables?.[0].rows.length)).toEqual([1, 8, 1, 1]);
  expect(deck.slides[1].tables?.[0].rows[0]).toEqual(["Angle0", "0", "deg"]);
  expect(JSON.stringify(deck)).not.toMatch(/Unscaled|Missing|Unsigned|Draft/);
  const dir = mkdtempSync(join(tmpdir(), "mini-slides-"));
  try {
    const path = join(dir, "tables.pptx");
    writeFileSync(path, generateEditablePptxBytes(deck));
    const xml = execFileSync("unzip", ["-p", path, "ppt/slides/slide*.xml"], { encoding: "utf8" });
    expect(xml.match(/<a:tbl>/g)).toHaveLength(4);
    expect(xml).toContain("SYN-CEPH · T1 · v3");
    expect(xml).toContain("Angle8");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("exports objectives and mechanics only for a signed studio plan with signed summary", () => {
  const data = fixture();
  const signed = { approvedAt: "2026-01-01", approvedBy: "Synthetic" };
  data.record.orthoCoreCase = { treatmentPlan: {
    ...signed, goals: [{ title: "SYN-GOAL", plannedProcedure: "SYN-ACTION", executionStage: "T1" }],
    phases: [{ name: "SYN-PHASE", objectives: "SYN-PHASE-GOAL" }],
    mechanotherapy: { wireSequence: ["Wire A", "Wire B"] },
  } };
  const slides = () => buildCasePresentationDeck({ ...data, selectedSlideIds: ["mechanics", "objectives"] }).slides;
  expect(JSON.stringify(slides())).not.toContain("SYN-ACTION");
  Object.assign(data.record.treatmentPlan, signed);
  expect(slides().map(s => s.bulletsAr)).toEqual([
    ["Wire sequence · Wire A → Wire B", "SYN-PHASE · SYN-PHASE-GOAL"], ["1. SYN-GOAL · SYN-ACTION · T1"],
  ]);
});

it("uses the same selected image, stage, dimensions and latest eligible version for the trace and values", () => {
  const data = fixture();
  const asset = { docId: 81, title: "SYN-XR", mode: "ceph" as const, stage: "T1", width: 2, height: 1,
    ext: "png" as const, bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMUsalgYGAAAAOSAMrfzQRPAAAAAElFTkSuQmCC", "base64") };
  const base = { linkedMediaId: "doc-81", stage: "T1", rasterWidth: 2, rasterHeight: 1,
    analysisType: "cephalometric", templateName: "SYN-CEPH", approvalStatus: "approved",
    approvedAt: "2026-01-01", approvedBy: "Synthetic", version: 1,
    landmarks: { S: { x: .15, y: .3 }, N: { x:.6, y:.3 } },
    metrics: [{ key: "SNA", value: 45, unit: "deg" }] };
  const draft = { ...base, approvalStatus: "draft", approvedAt: null, approvedBy: null, version: 2,
    landmarks: { S: {x:.25,y:.35}, N: {x:.7,y:.35} }, metrics: [{key:"SNA",value:51,unit:"deg"}] };
  data.record.orthoCoreCase = { analyses: [
    { ...base, version: 6, archivedAt: "2026-02-02" }, { ...base, version: 5, linkedMediaId:"doc-82" },
    { ...base, version: 4, stage:"T0" }, { ...base, version: 3, rasterWidth: 8 }, draft, base,
  ] };
  const deck = (review: boolean) => buildCasePresentationDeck({
    ...data, record: presentationRecord(data.record,[asset],review), reviewDrafts:review,
    selectedSlideIds: caseReportSections.map(s => s.id), mediaAssets:[asset],
  });
  const signed = deck(false), review = deck(true);
  expect(signed.slides.map(s=>s.id)).toEqual(["cover","photo-81","ceph_results-0-0"]);
  expect(signed.slides[1].drawing?.marks[0].x).toBe(.15);
  expect(signed.slides[2].bulletsAr).toEqual(["SNA · 45 · deg"]);
  expect(signed.slides[2].tables?.[0].rows[0]).toEqual(["Maxilla to cranial base", "SNA", "45", "deg"]);
  const visits = buildCasePresentationDeck({ ...data, selectedSlideIds:["sessions_timeline"],
    sessionSummaries:[{id:1,date:"2026-01-01"},{id:2,date:"2026-02-02"}],
    mediaAssets:[{...asset,adjustmentId:2},{...asset,docId:82,adjustmentId:1},{...asset,docId:83,adjustmentId:1}] });
  expect(visits.slides.map(s=>s.id)).toEqual(["sessions_timeline-1","photo-82","photo-83","sessions_timeline-2","photo-81"]);
  expect(review.slides[1].drawing?.marks[0].x).toBe(.25);
  expect(review.slides[2].bulletsAr).toEqual(["SNA · 51 · deg"]);
  expect(review.slides.every(slide => slide.approvalBadgeAr.includes("Draft for review"))).toBe(true);
  expect(presentationRecord(data.record,[],true).orthoCoreCase?.analyses).toEqual([]);
  expect((data.record.orthoCoreCase.analyses as unknown[]).length).toBe(6);
});

it("maintains clinical order and shows linked, unresolved and independent goals without inferring a strategy", () => {
  const data = fixture();
  const order = caseReportSections.map(s => s.id);
  expect(order).toEqual(["cover","case_history","initial_montage","photo_results","proportions","clinical_exam",
    "opg","ceph_trace","ceph_results","model_results","problem_diagnosis","objectives","treatment_plan","mechanics",
    "sessions_timeline","retention_plan"]);
  data.record.orthoCoreCase = { problems: [{id:"p1",title:"SYN-FINDING"},{id:"p2",title:"SYN-UNADDRESSED"}],
    treatmentPlan: { goals: [
      {id:"g1",problemId:"p1",title:"SYN-A",plannedProcedure:"SYN-ACTION",executionStage:"T1"},
      {id:"g2",title:"SYN-STANDALONE"}],
      alternatives:[{title:"SYN-OPTION",isSelected:true,rationale:"SYN-REASON"}],
    } };
  const standard = buildCasePresentationDeck({...data,selectedSlideIds:order});
  expect(standard.slides.map(s=>s.id)).toEqual(["cover"]);
  const review = buildCasePresentationDeck({...data,selectedSlideIds:order,reviewDrafts:true});
  const matrix = review.slides.find(s=>s.id.includes("-matrix-"));
  expect(matrix?.tables?.[0].rows).toEqual([
    ["SYN-FINDING","SYN-A","SYN-ACTION","T1","—"],["SYN-UNADDRESSED","—","—","—","—"],
    ["—","SYN-STANDALONE","—","—","—"],
  ]);
  expect(review.slides.find(s=>s.id.includes("-options-"))?.tables?.[0].rows[0]).toEqual(["✓ SYN-OPTION","—","—","—","SYN-REASON"]);
});

it("derives guide lines only from present landmarks and never substitutes landmarks from a different view", () => {
  const p = (x:number,y:number) => ({x,y});
  const frontal = {AlR:p(.45,.5),AlL:p(.55,.5),Tr:p(.5,.1),G:p(.5,.3),Sn:p(.5,.5),MeS:p(.5,.8)};
  const drawing = buildDrawing("frontal",frontal)!;
  expect(drawing.marks.length).toBe(6);
  expect(drawing.segments.filter(([a,b])=>a.x===b.x && a.label==="")).toHaveLength(6);
  expect(drawing.segments.filter(([a,b])=>a.y===b.y && a.label==="")).toHaveLength(4);
  expect(buildDrawing("intraoral_right", frontal)).toBeUndefined();
  expect(buildDrawing("profile",{G:p(.5,.1),PogS:p(.5,.8)})?.segments).toEqual([]);
  expect(buildDrawing("smile",{ChL:p(.9,.6),ChR:p(.1,.55)})?.segments).toHaveLength(1);
  for (const mode of ["intraoral_upper","intraoral_lower"] as const) {
    expect(buildDrawing(mode,{C3R:p(.35,.4),C3L:p(.65,.4)})?.segments).toHaveLength(1);
  }
});

it("respects the chart image and plan permissions even in a clinical review copy", () => {
  const data = fixture();
  data.record.treatmentPlan.primaryGoals = ["SYN-GOAL"];
  data.record.orthoCoreCase = {
    analyses: [{analysisType:"cephalometric",linkedMediaId:"doc-41",approvalStatus:"draft"}],
    miniFrontalDrafts:[{documentId:42, status:"draft"}],
    miniFacialDrafts:[{documentId:43, status:"draft"}],
    treatmentPlan:{goals:[{title:"SYN-PLAN"}]},
  };
  const access = clinicalWorkspaceAccess("doctor", {canViewXrays:false,canUploadXrays:false,
    canEditPatient:true,canViewPlans:false,canEditPlans:false});
  const { filtered } = filterWorkspaceByPrivacy(data.record,access);
  expect(filtered.orthoCoreCase?.analyses).toEqual([]);
  expect(filtered.orthoCoreCase?.miniFrontalDrafts).toBeUndefined();
  expect(filtered.orthoCoreCase?.miniFacialDrafts).toBeUndefined();
  expect(filtered.orthoCoreCase?.treatmentPlan).toBeUndefined();
  const record = presentationRecord(filtered, [], true);
  const deck = buildCasePresentationDeck({...data,record,reviewDrafts:true,selectedSlideIds:caseReportSections.map(s=>s.id)});
  expect(deck.slides.map(s=>s.id)).toEqual(["cover"]);
});
