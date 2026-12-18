import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compileMiniCephTrace } from "../lib/mini-ortho-ceph-trace";
import { createDefaultOrthoWorkspace } from "../lib/ortho-workspace-types";
import { buildCasePresentationDeck, generateEditablePptxBytes, type PresentationDeck } from "../lib/ortho-case-presentation";
import { presentationRecord } from "../lib/ortho-presentation-records";
import { teachingPresentation } from "../lib/ortho-teaching-presentation";
import { photoBoards } from "../lib/ortho-slide-layout";

function parts(deck: PresentationDeck) {
  const folder = mkdtempSync(join(tmpdir(), "studio-deck-"));
  try {
    const file = join(folder, "sample.pptx");
    writeFileSync(file, generateEditablePptxBytes(deck));
    const read = (...args:string[]) => execFileSync("unzip", ["-p", file, ...args], { encoding:"utf8",maxBuffer:8_000_000 });
    return {
      slides:read("ppt/slides/slide*.xml"), metadata:read("docProps/*.xml"), relations:read("*.rels"),
      entries:execFileSync("unzip",["-Z1",file],{encoding:"utf8"}),
    };
  } finally { rmSync(folder,{recursive:true,force:true}); }
}
const context = {clinicName:"SYN-CLINIC",patientName:"SYN-PATIENT",patientCode:"SYN-CODE",studio:true,lang:"en" as const};
const raster = {documentId:77,patientId:7,caseId:5,stage:"T0" as const,width:240,height:160};
const point = (x:number,y:number)=>({x:x/240,y:y/160});
const landmarks = { S:point(30,10),N:point(100,10),A:point(146,80),B:point(140,120),OcclP:point(70,100),OcclA:point(170,100) };

it("reads each calibrated revision from exported XML alongside its actual method, independent of the current ruler",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  const bytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAMAAAAFBRFXAAAAA1BMVEUUNFRreVBsAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAPElEQVR4nO3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADoYJagAAF81AWkAAAAAElFTkSuQmCC","base64");
  const image={docId:77,stage:"T0",mode:"ceph" as const,ext:"png" as const,width:240,height:160,bytes,title:"SYN-RADIOGRAPH"};
  const snapshot=(mm:number|null,version:number)=>{
    const data=compileMiniCephTrace(raster,raster,{documentId:77,stage:"T0",system:"all",landmarks,
      calibration:mm?{first:point(190,40),second:point(190,100),mm}:null});
    if(!data.ok) throw Error(data.reason);
    return {version,analysisType:"cephalometric",templateName:"SYN-METHOD",linkedMediaId:"doc-77",stage:"T0",
      rasterWidth:240,rasterHeight:160,landmarks,metrics:data.metrics,calibrationValid:mm!==null,
      calibrationPoints:data.calibration,pixelsPerMm:data.pixelsPerMm,approvalStatus:"draft"};
  };
  const prior={...snapshot(40,1),approvalStatus:"approved",approvedBy:"SYN-DOCTOR",approvedAt:"2026-01-09"};
  const original=structuredClone(prior);
  const changed=snapshot(30,2);
  record.orthoCoreCase={analyses:[{...changed,stage:"T1",templateName:"SYN-WRONG"},
    {...changed,unreviewedKeys:["B"],templateName:"SYN-PENDING"},changed,prior]};
  const deck=(review:boolean)=>buildCasePresentationDeck({...context,reviewDrafts:review,mediaAssets:[image],
    record:presentationRecord(record,[image],review)});
  const read=(review:boolean)=>{
    const {slides}=parts(deck(review));
    const rows=slides.match(/<a:tr [\s\S]*?<\/a:tr>/g) ?? [];
    const row=rows.find(r=>r.includes("Wits on manually traced") && r.includes("<a:t>mm</a:t>"));
    expect(slides).not.toMatch(/SYN-WRONG|SYN-PENDING|doc-77|case #5/);
    expect(slides).toContain("Jacobson 1975");
    expect(slides).toContain("OcclP");
    const anb=rows.find(r=>r.includes("ANB Angle") && r.includes("<a:t>deg</a:t>"));
    expect(anb).toContain("<a:t>13.3</a:t>");
    return row;
  };
  expect(read(false)).toContain("<a:t>4</a:t>");
  expect(read(true)).toContain("<a:t>3</a:t>");
  expect(prior).toEqual(original);
  record.orthoCoreCase={analyses:[snapshot(null,3)]};
  expect(parts(deck(true)).slides).not.toContain("Wits on manually traced");
});

it("matches only known views and stages in order, with capture dates and undistorted image rectangles",()=>{
  const asset={ext:"png" as const,title:"SYN",bytes:new Uint8Array(),width:700,height:300,mode:"intraoral_right" as const};
  const initial={...asset,stage:"T0",docId:1,takenOn:"2026-03-01"};
  const end={...asset,stage:"T2",docId:2,takenOn:"2027-02-16",width:300,height:650};
  const left={...initial,mode:"intraoral_left" as const,docId:3};
  const boards=photoBoards([end,left,initial,{...end,docId:4,derived:true}],true,"SYN");
  const compare=boards.filter(b=>b.id.startsWith("comparison"));
  expect(compare).toHaveLength(1);
  expect(compare[0].photoIds).toEqual([1,2]);
  expect(compare[0].titleAr).toContain("يمين");
  expect(compare[0].images![1].caption).toContain("2027-02-16");
  expect(compare[0].images![0].cx/compare[0].images![0].cy).toBeCloseTo(7/3,5);
  expect(compare[0].images![1].cx/compare[0].images![1].cy).toBeCloseTo(3/6.5,5);
  expect(photoBoards([initial,end,{...initial,docId:5}],true,"").some(b=>b.id.startsWith("comparison"))).toBe(false);
});

it("keeps long table text across slides, excludes private and unselected content and strips teaching metadata",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  record.questionnaire.chiefComplaint="SYN-COMPLAINT";
  record.orthoCoreCase={questionnaire:{dentalHistory:{status:"recorded",value:"BEGIN "+"تفاصيل ".repeat(650)+"END"}},
    clinicalExam:{intraoral:{notes:"SYN-PRIVATE"}},feeTotal:123456789,privateNotes:"SYN-INTERNAL",
    analyses:[{analysisType:"cast_bolton",approvalStatus:"approved",approvedAt:"2025-08-09",approvedBy:"SYN-DOCTOR",
      metrics:[{key:"BOLTON_ANT_RATIO",labelAr:"SYN-LABEL",unit:"%",value:0},{key:"BOLTON_ALL_RATIO",unit:"%",value:null}]}]};
  const report=parts(buildCasePresentationDeck({...context,record,lang:"ar"}));
  expect(report.entries).toContain("ppt/branding/center.png");
  expect(report.slides).toContain("الملخص السريري");
  expect(report.slides).not.toMatch(/SYN-PRIVATE|SYN-INTERNAL|123456789/);
  expect(report.slides.match(/تفاصيل/g)).toHaveLength(650);
  expect(report.slides).toContain("END");
  expect(parts(buildCasePresentationDeck({...context,record,selectedSlideIds:["cover"]})).slides).not.toContain("SYN-COMPLAINT");
  const teaching=parts(teachingPresentation(record,"ar",false)!);
  expect(teaching.slides).toContain("<a:t>0</a:t>");
  expect(JSON.stringify(teaching)).not.toMatch(/SYN-|BOLTON_ALL_RATIO|2025-08-09|dcterms:created|ppt\/branding|ppt\/media|TargetMode="External"/);
});
