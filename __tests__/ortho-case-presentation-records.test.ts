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
