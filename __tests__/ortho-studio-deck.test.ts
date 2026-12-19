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
const syntheticImage=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAMAAAAFBRFXAAAAA1BMVEUUNFRreVBsAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAPElEQVR4nO3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADoYJagAAF81AWkAAAAAElFTkSuQmCC","base64");
const raster = {documentId:77,patientId:7,caseId:5,stage:"T0" as const,width:240,height:160};
const point = (x:number,y:number)=>({x:x/240,y:y/160});
const landmarks = { S:point(30,10),N:point(100,10),A:point(146,80),B:point(140,120),OcclP:point(70,100),OcclA:point(170,100) };

it("reads each calibrated revision from exported XML alongside its actual method, independent of the current ruler",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  const bytes=syntheticImage;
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

it("exports selected mixed inputs with their quadrant and method, without substituting inactive values",async()=>{
  const { calculateMiniCastDraft } = await import("../lib/mini-ortho-cast-input");
  const draft = calculateMiniCastDraft({stage:"mixed",measurements:{
    sex:"female",moyersConfidence:85,spaceMode:"quadrant",canineSource:"radiographic",
    w42:5.4,w41:5.6,w31:5.1,w32:5.9,spaceLR:19.2,spaceLL:22.3,archPerimeterL:87.65,
    castRefToothLR:7.3,xrayRefToothLR:8,overbite:0,overjet:-1.75,
  }},"mixed");
  expect(draft.ok).toBe(true);
  const record=createDefaultOrthoWorkspace(7,5);
  record.orthoCoreCase={miniCastDrafts:[{...draft,status:"draft",createdAt:"2026-01-10"}]};
  const exportXml=(review:boolean)=>parts(buildCasePresentationDeck({...context,reviewDrafts:review,
    selectedSlideIds:["model_results"],record:presentationRecord(record,[],review)})).slides;
  expect(exportXml(false)).not.toContain("19.2");
  const xml=exportXml(true);
  const rows=xml.match(/<a:tr [\s\S]*?<\/a:tr>/g) ?? [];
  const cells=rows.map(row=>[...row.matchAll(/<a:t>(.*?)<\/a:t>/g)].map(v=>v[1]));
  expect(cells).toContainEqual(["Lower right","42 · 5.4","41 · 5.6"]);
  expect(cells).toContainEqual(["Lower left","31 · 5.1","32 · 5.9"]);
  expect(cells).toContainEqual(["Lower right","19.2","—","7.3","8","—","—"]);
  expect(cells).toContainEqual(["Lower left","22.3","—","—","—","—","—"]);
  expect(xml).not.toContain("87.65");
  for(const v of ["Moyers 85%","Female Table","Huckaba X-ray","<a:t>-1.75</a:t>","<a:t>0</a:t>","<a:t>21.5</a:t>"]) expect(xml).toContain(v);
});

it("prints per-reading mesh scales, signed-in examiner, and manual rows without fabricated calibration",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  const base={analysisType:"model3d_mesh",approvalStatus:"draft",scannerSchema:1,stage:"T1",
    linkedMediaId:"doc-539",examiner:"SYN-EXAMINER",createdAt:"2026-02-01",calibrationValid:true,metrics:[]};
  const calibration={knownMm:25.4,rawLength:1,mmPerUnit:25.4};
  const mesh={kind:"tooth_width",label:"Gauge",fdi:"11",rawLength:1,valueMm:25.4,calibration,source:"mesh"};
  const manual={kind:"tooth_width",label:"Width",fdi:"12",valueMm:7.15,calibration,source:"manual"};
  record.orthoCoreCase={analyses:[
    {...base,version:2,scannerValues:[mesh,manual]},
    {...base,version:1,scannerValues:[{...mesh,label:"SYN-OLD"}]},
  ]};
  const projected=presentationRecord(record,[],true);
  const xml=parts(buildCasePresentationDeck({...context,record:projected,reviewDrafts:true,
    scannerFormats:new Map([["doc-539","STL"]])})).slides;
  for (const str of ["STL · T1 · v2","SYN-EXAMINER","2026-02-01"]) expect(xml).toContain(str);
  const rows=xml.match(/<a:tr [\s\S]*?<\/a:tr>/g) ?? [];
  const cells=rows.map(row=>[...row.matchAll(/<a:t>(.*?)<\/a:t>/g)].map(v=>v[1]));
  expect(cells).toContainEqual(["Gauge","11","Calibrated mesh","1","25.4","25.4","1","25.4"]);
  expect(cells).toContainEqual(["Width","12","Manual entry","—","—","—","—","7.15"]);
  expect(xml).not.toMatch(/SYN-OLD|doc-539/);
  expect(teachingPresentation(projected,"en",true)).toBeNull();
});

it("keeps the brief in clinical order and exports the complete selection on request",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  record.questionnaire.chiefComplaint="SYN-CHIEF";
  record.orthoCoreCase={analyses:[{analysisType:"cast_bolton",approvalStatus:"approved",approvedBy:"SYN",
    approvedAt:"2026-01-01",calibrationValid:true,toothWidths:{16:10.2},metrics:[
      {key:"BOLTON_ALL_RATIO",labelEn:"Bolton",value:91.3,unit:"%"},
      {key:"LITTLE_SUM",labelEn:"Little",value:0,unit:"mm"}]}]};
  const input={...context,record,clinicalNotes:true,
    selectedSlideIds:["cover","case_history","model_results","sessions_timeline"],
    sessionSummaries:[1,2,3,4].map(n=>({id:n,visitNumber:n,date:"2026-02-0"+n,done:"SYN-VISIT-"+n,progressNotes:"SYN-FULL-"+n}))};
  const brief=parts(buildCasePresentationDeck({...input,brief:true})).slides;
  const full=parts(buildCasePresentationDeck({...input,brief:false})).slides;
  expect(brief.indexOf("SYN-CHIEF")).toBeGreaterThan(-1);
  expect(brief.indexOf("Bolton")).toBeGreaterThan(brief.indexOf("SYN-CHIEF"));
  expect(brief.indexOf("SYN-VISIT-4")).toBeGreaterThan(brief.indexOf("Bolton"));
  expect(brief).not.toMatch(/16 · 10.2|SYN-FULL|Little/);
  for (const term of ["16 · 10.2","SYN-FULL-4","Little","<a:t>0</a:t>"]) expect(full).toContain(term);
  const only=parts(buildCasePresentationDeck({...input,brief:true,selectedSlideIds:["model_results"]})).slides;
  expect(only).toContain("Little");
  expect(only).not.toMatch(/SYN-CHIEF|SYN-VISIT/);
});

it("keeps a seven-line visit including its recorder and return interval on one detail slide",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  const xml=parts(buildCasePresentationDeck({...context,record,brief:false,clinicalNotes:true,
    selectedSlideIds:["sessions_timeline"],
    sessionSummaries:[{id:1,date:"2026-02-01",visitNumber:1,done:"SYN-ACTIVATION",phase:"aligning",
      upperWire:"014 NiTi",lowerWire:"016 NiTi",progressNotes:"SYN-PROGRESS",clinician:"SYN-RECORDER",nextWeeks:4}]})).slides;
  const pages=xml.split("</p:sld>").filter(page=>page.includes("Adjustment visit"));
  expect(pages).toHaveLength(1);
  for(const field of ["SYN-ACTIVATION","SYN-RECORDER","SYN-PROGRESS","Return in · 4 weeks"]) expect(pages[0]).toContain(field);
});

it("keeps an editable partial trace separate from a plain contact sheet only in the chosen review scope",()=>{
  const record=createDefaultOrthoWorkspace(7,5);
  const mediaAssets=[1,2].map(docId=>({docId,stage:"T0",mode:"frontal" as const,initialPhoto:true,
    width:240,height:160,bytes:syntheticImage,ext:"png" as const,title:"SYN-PHOTO-"+docId}));
  record.orthoCoreCase={analyses:[{analysisType:"photo_analysis",photoViewMode:"frontal",stage:"T0",
    linkedMediaId:"doc-1",landmarks:{Tr:point(60,32)},approvalStatus:"draft",metrics:[]}]};
  const input={...context,record,mediaAssets,brief:true,reviewDrafts:true};
  const xml=parts(buildCasePresentationDeck(input)).slides;
  expect(xml.match(/name="Point-Tr"/g)).toHaveLength(1);
  expect(xml.match(/<p:pic>/g)).toHaveLength(3);
  expect(xml).toContain("SYN-PHOTO-1");
  expect(xml).not.toContain("SYN-PHOTO-2");
  expect(parts(buildCasePresentationDeck({...input,reviewDrafts:false})).slides).not.toContain("Point-Tr");
  expect(parts(buildCasePresentationDeck({...input,selectedSlideIds:["initial_montage","case_history","selected_photos"]})).slides).not.toContain("Point-Tr");
});
