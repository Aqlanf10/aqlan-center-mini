import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { StudioStaffAccessFrame, matchingStudioModules } from "../components/settings/studio-staff-access-frame";
import { studioActions, studioModules, studioOwnerOperations } from "../components/settings/studio-staff-access-catalogue";
const users=[{id:1,username:"desk.fixture",displayName:"موظف تجريبي",role:"reception" as const},{id:2,username:"peer.fixture",displayName:"زميل تجريبي",role:"reception" as const}];
describe("Google AI Studio staff matrix adapted to Mini",()=>{
  it("retains the ten original modules and 69 unique labels, without donor authorization defaults or storage",()=>{
    expect(studioModules.map(m=>m.id)).toEqual(["patients","appointments","visits","clinical","lab","finance","reports","inventory","hr","settings"]);
    expect(studioActions).toHaveLength(69);expect(new Set(studioActions.map(a=>a.key)).size).toBe(69);expect(studioOwnerOperations).toHaveLength(4);
    for(const a of studioActions){expect(a).not.toHaveProperty("status");expect(a).not.toHaveProperty("serverEndpoints");expect(a).not.toHaveProperty("effective");expect(studioModules.some(m=>m.id===a.moduleId)).toBe(true);}
  });
  it("shows the complete module navigation, responsive selector and audit without inferring 69 grants",()=>{
    const html=renderToStaticMarkup(<StudioStaffAccessFrame staff={users} selectedId={1} onSelect={vi.fn()}/>);
    for(const mod of studioModules) expect(html).toContain(mod.titleAr);
    expect(html).toContain("dir=\"rtl\"");expect(html).toContain("اختيار الموظف");expect(html).toContain("سجل التغييرات");
    expect(html).not.toContain("role=\"switch\"");expect(html).not.toContain('type="checkbox"');expect(html).not.toContain("موروثة من الدور");
  });
  it("shows real controls only from the verified target editor; unmapped rows remain reference text",()=>{
    const view=(selectedId:number|null,editor:boolean)=>renderToStaticMarkup(<StudioStaffAccessFrame staff={users} selectedId={selectedId} onSelect={vi.fn()} backedActions={["finance.payments.collect"]} moduleEditors={editor?{finance:<button type="button">شاهد محرر التحصيل</button>}:{}}/>);
    for(const s of [null,99])expect(view(s,true)).not.toContain("شاهد محرر التحصيل");
    expect(view(1,false)).not.toContain("متاح في محرّر الوحدة");
    const html=view(1,true); expect(html).toContain("شاهد محرر التحصيل"); expect(html).toContain("متاح في محرّر الوحدة"); expect(html).toContain("غير قابل للتعديل هنا");
  });
  it("finds a module, a capability, Arabic hamza-insensitive text, and an empty result",()=>{
    const find=(q:string)=>matchingStudioModules(q).filter(g=>g.matches.length);
    expect(find("المختبر").some(g=>g.mod.id==="lab"&&g.matches.length===g.all.length)).toBe(true);
    expect(find("اشعة").flatMap(g=>g.matches).some(a=>a.key==="patients.documents.upload")).toBe(true);
    expect(find("finance.payments.collect").flatMap(g=>g.matches).map(a=>a.key)).toEqual(["finance.payments.collect"]);expect(find("غيرموجودةقطعاً")).toEqual([]);
  });
});
