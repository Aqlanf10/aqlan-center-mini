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
