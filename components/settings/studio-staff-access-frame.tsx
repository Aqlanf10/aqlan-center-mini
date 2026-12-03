"use client";

// Visual workspace ported from Google AI Studio's StaffAccessPanel (d3d391ec).
// Only caller-supplied canonical editors perform reads or writes; this frame owns presentation state.
import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, Clock, Lock, Search, Shield, Users } from "lucide-react";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { studioActions, studioModules, studioOwnerOperations, type StudioModuleId } from "./studio-staff-access-catalogue";

export type { StudioModuleId } from "./studio-staff-access-catalogue";
export type StudioStaffEmployee = { id: number; username: string; displayName: string; role: Role };
export interface StudioStaffAccessFrameProps {
  staff: readonly StudioStaffEmployee[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  navigationBlocked?: boolean;
  moduleEditors?: Partial<Record<StudioModuleId, ReactNode>>;
  /** Exact equivalent donor keys ONLY. An unknown entry never creates a control. */
  backedActions?: readonly string[];
  audit?: ReactNode;
  onAuditOpen?: () => void;
  review?: ReactNode;
  notice?: ReactNode;
}
const kindLabels: Record<string, string> = { view:"عرض", create:"إنشاء", edit:"تعديل", cancel:"إلغاء / أرشفة", print:"طباعة", export:"تصدير", manage:"إدارة" };
const arNormalize = (s: string) => s.trim().toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/gu,"").replace(/[أإآٱ]/gu,"ا").replace(/ى/gu,"ي");
const labels = new Map(studioActions.map(a => [a.key, a.labelAr]));
export function matchingStudioModules(query:string) {
  const q=arNormalize(query);
  return studioModules.map(mod => {
    const all = studioActions.filter(a => a.moduleId === mod.id);
    const full = !q || arNormalize(mod.titleAr).includes(q);
    const matches = full ? all : all.filter(a=>arNormalize([a.labelAr,a.descriptionAr,a.scopeNoteAr??"",kindLabels[a.actionKind],a.key].join(" ")).includes(q));
    return {mod, all, matches};
  });
}
const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-blue";
const inputClass="w-full rounded-lg border border-slate-300 bg-white py-2 pr-9 pl-3 text-sm text-navy-900 placeholder:text-slate-500 focus:border-brand-blue focus:outline-brand-blue disabled:bg-slate-100";
const tabClass=(on:boolean)=>`inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50 ${focus} ${on?"bg-white text-navy-900 shadow-sm":"text-slate-600 hover:text-navy-900"}`;
export function StudioStaffAccessFrame(props:StudioStaffAccessFrameProps) {
  const { staff, selectedId, onSelect, navigationBlocked=false }=props;
  const [staffSearch,setStaffSearch]=useState("");
  const selected=staff.find(p=>p.id===selectedId);
  const shown=staff.filter(p=>arNormalize(`${p.displayName} ${p.username} ${ROLE_LABEL[p.role]}`).includes(arNormalize(staffSearch)));
  const rootId=useId();
  function choose(id:number) {
    if (!navigationBlocked && staff.some(s=>s.id===id) && id!==selectedId) onSelect(id);
  }
  return <section dir="rtl" aria-label="صلاحيات الطاقم حسب الوحدات" className="overflow-hidden rounded-2xl border border-slate-200 bg-white text-right">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
      <div><h1 className="text-lg font-black text-navy-900">صلاحيات الطاقم حسب الوحدات</h1>
      <p className="mt-1 text-xs leading-relaxed text-slate-600">اختر الموظف، ثم افتح الوحدة لمراجعة صلاحياته. الحفظ يغيّر أذونات هذا الحساب فقط.</p></div>
      <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700"><Shield aria-hidden="true" size={15}/> إدارة الوصول</span>
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)]">
      <aside className="min-w-0 border-b border-slate-200 bg-slate-50/70 p-4 lg:border-b-0 lg:border-l">
        <div className="mb-3 flex items-center justify-between text-xs font-bold text-slate-700"><label htmlFor={rootId+"-staff"} className="inline-flex items-center gap-1.5"><Users aria-hidden="true" size={16}/> اختر الموظف</label><span className="tabular-nums">{staff.length}</span></div>
        <div className="relative mb-3"><Search size={15} aria-hidden="true" className="pointer-events-none absolute right-3 top-2.5 text-slate-500"/>
        <input id={rootId+"-staff"} type="search" placeholder="ابحث بالاسم أو اسم الدخول" value={staffSearch} onChange={e=>setStaffSearch(e.target.value)} className={inputClass}/></div>
        <div className="lg:hidden"><select aria-label="اختيار الموظف" value={selected?.id??""} onChange={e=>choose(Number(e.target.value))} disabled={navigationBlocked} className={"min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm "+focus}>
          <option value="" disabled>اختر حساب الموظف</option>
          {selected && !shown.some(p=>p.id===selected.id) && <option value={selected.id}>{selected.displayName} · {ROLE_LABEL[selected.role]}</option>}
          {shown.map(p=><option key={p.id} value={p.id}>{p.displayName} · {ROLE_LABEL[p.role]}</option>)}
        </select></div>
        <ul aria-label="حسابات الموظفين" className="hidden max-h-[34rem] space-y-1 overflow-y-auto p-0.5 lg:block">
          {shown.map(p=><li key={p.id}><button type="button" disabled={navigationBlocked} aria-pressed={p.id===selectedId} onClick={()=>choose(p.id)} className={`w-full rounded-lg border px-3 py-2.5 text-right transition-colors disabled:opacity-70 ${focus} ${p.id===selectedId?"border-brand-blue/50 bg-blue-50 text-navy-900":"border-transparent text-slate-700 hover:border-slate-200 hover:bg-white"}`}>
            <span className="block break-words text-sm font-bold">{p.displayName}</span>
            <span className="mt-0.5 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-600"><span>{ROLE_LABEL[p.role]}</span><bdi dir="ltr" className="break-all font-mono">@{p.username}</bdi></span>
          </button></li>)}
        </ul>
        {shown.length===0 && <p role="status" className="py-3 text-xs text-slate-600">{staff.length===0?"لا توجد حسابات متاحة للعرض.":"لا يوجد موظف يطابق البحث."}</p>}
      </aside>
      <StudioWorkspace key={selected?.id??"no-employee"} {...props} employee={selected}/>
    </div>
  </section>;
}
function StudioWorkspace({employee, moduleEditors={},backedActions=[],audit,onAuditOpen,review,notice,navigationBlocked=false}:StudioStaffAccessFrameProps & {employee?:StudioStaffEmployee}) {
  const [search,setSearch]=useState(""); const [subView,setSubView]=useState<"permissions"|"audit">("permissions");
  const [expanded,setExpanded]=useState<Record<string,boolean>>({});
  const [reserved,setReserved]=useState(false); const id=useId();
  const groups=matchingStudioModules(search), isSearching=Boolean(arNormalize(search)), backed=new Set(backedActions);
  const hasEditor=(k:StudioModuleId)=> Boolean(employee && moduleEditors[k] != null && moduleEditors[k] !== false);
  function tab(k:"permissions"|"audit") {if(navigationBlocked || !employee || k===subView) return; setSubView(k);if(k==="audit")onAuditOpen?.();}
  return <div className="min-w-0 space-y-4 p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
      <div><div className="flex flex-wrap items-center gap-2"><h2 className="break-words text-base font-black text-navy-900">{employee?.displayName??"اختر موظفًا لمراجعة أذوناته"}</h2>
        {employee && <><bdi dir="ltr" className="break-all font-mono text-xs text-slate-600">@{employee.username}</bdi><span className="text-xs font-semibold text-slate-600">· قالب الدور: {ROLE_LABEL[employee.role]}</span></>}</div>
      <p className="mt-1 text-xs text-slate-600">دليل من {studioModules.length} وحدات · {studioActions.length} صلاحية مرجعية</p></div>
      <div role="group" aria-label="عرض لوحة الصلاحيات" className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
        <button type="button" aria-pressed={subView==="permissions"} disabled={navigationBlocked} onClick={()=>tab("permissions")} className={tabClass(subView==="permissions")}><Shield aria-hidden="true" size={15}/>الصلاحيات</button>
        <button type="button" aria-pressed={subView==="audit"} disabled={!employee || navigationBlocked} onClick={()=>tab("audit")} className={tabClass(subView==="audit")}><Clock aria-hidden="true" size={15}/>سجل التغييرات</button>
      </div>
    </div>
    {notice}
    <div hidden={subView!=="permissions"}>
      <div className="mb-4 grid gap-3 md:grid-cols-3">
        <div><label htmlFor={id+"-search"} className="mb-1 block text-xs font-bold text-slate-700">بحث عن صلاحية</label><div className="relative"><Search aria-hidden="true" size={15} className="pointer-events-none absolute right-3 top-2.5 text-slate-500"/>
          <input id={id+"-search"} type="search" placeholder="فاتورة، سند، أشعة، تصدير…" value={search} disabled={navigationBlocked} onChange={e=>setSearch(e.target.value)} className={inputClass}/></div></div>
        <Scope title="نطاق الوصول لملفات المرضى" text="لا يُستنتج نطاق الملفات من اسم الدور."/><Scope title="نطاق الوصول للمواعيد" text="أذونات الجدول مستقلة عن ملفات المرضى."/>
      </div>
      <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-relaxed text-slate-600" aria-label="دليل حالات الصلاحية">
        <span className="inline-flex items-center gap-1 font-bold text-brand-blue"><Shield size={13} aria-hidden="true"/>المحرّر المرتبط بالخادم</span>
        <span className="inline-flex items-center gap-1"><Lock size={13} aria-hidden="true"/>مرجع فقط: ليس بيانًا بمنح الصلاحية أو سحبها</span>
      </p>
      <div className="space-y-2.5">{groups.map(({mod, all, matches})=>{
        const live=hasEditor(mod.id);
        const isOpen=isSearching || (expanded[mod.id]??(live||mod.id==="patients"&&!employee));
        const regionId=id+"-"+mod.id;
        // Keep an editor mounted when hidden so filters and disclosures cannot silently drop drafts.
        return <section key={mod.id} hidden={isSearching&&!matches.length} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <button type="button" aria-expanded={isOpen} aria-controls={regionId} disabled={navigationBlocked||isSearching} onClick={()=>setExpanded(v=>({...v,[mod.id]:!isOpen}))} className={"flex w-full items-center justify-between gap-3 px-4 py-3 text-right transition-colors hover:bg-slate-50/80 "+focus}>
            <span className="min-w-0"><span className="block text-sm font-black text-navy-900">{mod.titleAr}</span><span className="mt-1 block text-xs leading-relaxed text-slate-600">{mod.subtitleAr}</span></span>
            <span className="flex shrink-0 items-center gap-2"><span className="hidden text-xs font-semibold text-slate-600 sm:inline">{all.length} صلاحيات</span>{isOpen?<ChevronDown size={16} aria-hidden="true"/>:<ChevronLeft size={16} aria-hidden="true"/>}</span>
          </button>
          <div id={regionId} hidden={!isOpen} className="border-t border-slate-100">
            {live && <div className="space-y-2 border-b border-blue-100 bg-blue-50/50 p-3 sm:p-4"><p className="text-xs font-bold text-brand-blue">محرّر صلاحيات {employee?.displayName}</p>{moduleEditors[mod.id]}</div>}
            {isOpen && matches.map(a=><div key={a.key} className="border-b border-slate-100 px-4 py-2.5 last:border-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><span className="text-xs font-bold text-navy-900">{a.labelAr}</span><span className="text-xs text-slate-500">· {kindLabels[a.actionKind]}</span>
                {live&&backed.has(a.key)?<span className="text-xs font-semibold text-brand-blue">متاح في محرّر الوحدة</span>:<span className="inline-flex items-center gap-1 text-xs text-slate-500"><Lock aria-hidden="true" size={11}/>غير قابل للتعديل هنا</span>}</div>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{a.descriptionAr}</p>
              {a.prerequisites?.length ? <p className="mt-1 text-xs leading-relaxed text-slate-500">يعتمد في المرجع على: {a.prerequisites.map(k=>labels.get(k)??k).join("، ")}</p>:null}
            </div>)}
          </div>
        </section>;
      })}</div>
      {!groups.some(g=>g.matches.length>0)&&<p role="status" className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">لا توجد صلاحية تطابق البحث.</p>}
      <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70">
        <button type="button" aria-expanded={reserved} aria-controls={id+"-owner"} onClick={()=>setReserved(v=>!v)} className={"flex w-full items-center justify-between px-4 py-3 text-xs font-bold text-slate-700 "+focus}><span className="inline-flex items-center gap-2"><Lock size={14} aria-hidden="true"/>عمليات المالك المحمية في المرجع</span><ChevronDown size={15} aria-hidden="true"/></button>
        <div id={id+"-owner"} hidden={!reserved} className="space-y-2 border-t border-slate-200 px-4 py-3 text-xs text-slate-600"><p>للتوضيح فقط؛ لا تُمنح هذه العمليات من هذه اللوحة.</p><ul className="list-inside list-disc space-y-1">{studioOwnerOperations.map(item=><li key={item.key}>{item.titleAr}</li>)}</ul></div>
      </div>
      {review && <div className="sticky bottom-2 z-10 mt-3 rounded-xl border border-slate-200 bg-white p-3 shadow-lg" aria-label="مراجعة التغييرات قبل الحفظ">{review}</div>}
    </div>
    {subView==="audit" && <section aria-label="سجل صلاحيات الموظف" className="space-y-3"><h3 className="text-sm font-black text-navy-900">سجل تغييرات صلاحيات {employee?.displayName}</h3>{audit??<p className="rounded-xl border border-dashed border-slate-300 p-5 text-sm text-slate-600">لا يتوفر سجل موحّد لهذا الحساب هنا. راجع سجل الوحدة في محرّرها إن وُجد.</p>}</section>}
  </div>;
}
function Scope({title,text}:{title:string;text:string}) {
  return <div className="min-w-0"><p className="mb-1 text-xs font-bold text-slate-700">{title}</p><p className="flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"><Lock size={12} aria-hidden="true" className="shrink-0"/>{text}</p></div>;
}
