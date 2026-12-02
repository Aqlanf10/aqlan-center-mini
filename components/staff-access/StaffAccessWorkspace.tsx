"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Modal } from "@/components/Modal";
import { PageHeader } from "@/components/PageHeader";
import { useSession } from "@/components/SessionProvider";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import type { StaffAccessSummary } from "@/lib/staff-access-types";
import { StaffPermissionEditor } from "./StaffPermissionEditor";

const roleLabel = (role: string) => ROLE_LABEL[role as Role] ?? role;
const button =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-navy-800 hover:bg-navy-50 disabled:opacity-50";

type Destination = { employee: number } | { href: string };

export function StaffAccessWorkspace({ initialEmployee }: { initialEmployee: number | null }) {
  const session = useSession();
  const [selected, setSelected] = useState(initialEmployee);
  const [pickerOpen, setPickerOpen] = useState(!initialEmployee);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [composing, setComposing] = useState(false);
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [users, setUsers] = useState<StaffAccessSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [bound, setBound] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const editor = useRef<HTMLElement>(null);
  const leaving = useRef(false);

  useEffect(() => {
    if (composing || query.trim() === search) return;
    const timer = window.setTimeout(() => {
      setOffset(0);
      setSearch(query.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, search, composing]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      if (offset === 0) setUsers([]);
      try {
        const params = new URLSearchParams({ q: search, offset: String(offset) });
        const response = await fetch(`/api/staff-access?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            setBound(null);
            setUsers([]);
            setSelected(null);
          }
          throw new Error(body?.message || "تعذّر تحميل دليل الطاقم.");
        }
        if (
          typeof body?.ownerVerified !== "boolean" ||
          !Array.isArray(body.users) ||
          !Number.isSafeInteger(body.total)
        )
          throw new Error("تعذّر قراءة دليل الطاقم.");
        setBound(body.ownerVerified);
        setTotal(body.total);
        setUsers((previous) => (offset ? [...previous.slice(0, offset), ...body.users] : body.users));
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof TypeError
              ? "تعذّر الاتصال بدليل الطاقم."
              : cause instanceof Error
                ? cause.message
                : "تعذّر تحميل دليل الطاقم.",
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [search, offset, attempt]);

  useEffect(() => {
    if (!dirty && !saving) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = "";
    }
    function follow(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download") ||
        (anchor.hash && anchor.pathname === location.pathname)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!saving) setDestination({ href: anchor.href });
    }
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", follow, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", follow, true);
    };
  }, [dirty, saving]);

  const choose = useCallback((id: number) => {
    setDirty(false);
    setSelected(id);
    setPickerOpen(false);
    setDestination(null);
    requestAnimationFrame(() => editor.current?.focus());
  }, []);
  function discard() {
    if (!destination) return;
    if ("employee" in destination) choose(destination.employee);
    else {
      leaving.current = true;
      window.location.assign(destination.href);
    }
  }

  return (
    <main dir="rtl" className="mx-auto max-w-6xl px-2 pb-16 sm:px-4">
      <PageHeader
        title="الطاقم والصلاحيات"
        subtitle="اختر موظفًا لمراجعة صلاحياته وتعديلها."
        back={{ href: "/settings", label: "الإعدادات" }}
      >
        {(session?.role === "admin" || session?.isOwner === true) && bound === true && (
          <Link className={button} href="/settings/users">
            <Icon name="briefcase" className="h-4 w-4" />
            إدارة الحسابات والأتعاب
          </Link>
        )}
      </PageHeader>
      {bound === false ? (
        <section
          aria-label="إدارة الطاقم"
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-card"
        >
          <h2 className="text-lg font-bold text-navy-900">إدارة حسابات المركز</h2>
          <p className="my-3 text-sm leading-6 text-slate-700">
            يتطلب تعديل الصلاحيات التحقق من هوية المالك المرتبط بالمركز.
          </p>
          <Link className={button} href="/settings/users">
            إدارة الحسابات والأتعاب
            <Icon name="arrow" className="h-4 w-4" />
          </Link>
        </section>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)] xl:grid-cols-[19rem_minmax(0,1fr)]">
          {selected !== null && bound === true && (
            <button
              type="button"
              aria-controls="staff-directory"
              aria-expanded={pickerOpen}
              className={`${button} justify-self-start lg:hidden`}
              disabled={saving}
              onClick={() => setPickerOpen((value) => !value)}
            >
              <Icon name="user" className="h-4 w-4" />
              {pickerOpen ? "إغلاق دليل الطاقم" : "تغيير الموظف"}
            </button>
          )}
          <section
            id="staff-directory"
            aria-label="دليل الطاقم"
            className={`min-w-0 rounded-2xl border border-navy-100 bg-white shadow-card ${selected !== null && bound === true && !pickerOpen ? "hidden lg:block" : ""}`}
          >
            <div className="border-b border-slate-200 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-bold text-navy-900">دليل الطاقم</h2>
                {bound === true && !loading && !error && (
                  <span className="text-xs font-semibold text-slate-600">
                    {total.toLocaleString("ar")} حساب
                  </span>
                )}
              </div>
              <label htmlFor="staff-search" className="sr-only">
                بحث عن موظف
              </label>
              <div className="mt-3 flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3 focus-within:border-navy-500">
                <Icon name="search" className="h-4 w-4 shrink-0 text-slate-500" />
                <input
                  id="staff-search"
                  type="search"
                  maxLength={100}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  placeholder="الاسم أو اسم المستخدم"
                  autoComplete="off"
                  className="min-h-11 min-w-0 flex-1 bg-transparent text-sm placeholder:text-slate-500"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="مسح البحث"
                    onClick={() => setQuery("")}
                    className="inline-grid min-h-11 min-w-11 place-items-center rounded-lg text-slate-600"
                  >
                    <Icon name="close" className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
            {error && (
              <div role="alert" className="m-3 space-y-2 rounded-xl bg-danger-50 p-3 text-sm text-danger-900">
                <p>{error}</p>
                <button className={button} type="button" onClick={() => setAttempt((n) => n + 1)}>
                  إعادة المحاولة
                </button>
              </div>
            )}
            <ul
              className="max-h-[28rem] overflow-y-auto divide-y divide-slate-100 lg:max-h-[38rem]"
              aria-busy={loading}
            >
              {users.map((user) => (
                <li key={user.id}>
                  <button
                    type="button"
                    disabled={saving}
                    aria-pressed={selected === user.id}
                    onClick={() => {
                      if (selected === user.id) {
                        setPickerOpen(false);
                        editor.current?.focus();
                      } else if (dirty) setDestination({ employee: user.id });
                      else choose(user.id);
                    }}
                    className={`flex w-full items-center gap-3 border-s-4 px-3 py-3 text-start disabled:opacity-60 ${selected === user.id ? "border-accent-500 bg-navy-50" : "border-transparent hover:bg-slate-50"}`}
                  >
                    <span
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${selected === user.id ? "bg-navy-800 text-white" : "bg-navy-50 text-navy-700"}`}
                    >
                      <Icon name={user.isOwner ? "crown" : "user"} className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <strong className="block break-words text-sm text-navy-900">{user.displayName}</strong>
                      <span className="block break-all text-xs text-slate-600">
                        <bdi>{user.username}</bdi> · {user.isOwner ? "مالك المركز" : roleLabel(user.role)}
                        {user.isSelf ? " · حسابك" : ""}
                        {!user.isActive ? " · غير نشط" : ""}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {loading && (
              <p role="status" className="p-4 text-sm text-slate-600">
                جارٍ تحميل الطاقم…
              </p>
            )}
            {!loading && !error && !users.length && (
              <p role="status" className="p-4 text-sm text-slate-600">
                {search ? "لا يوجد موظف مطابق لهذا البحث." : "لا توجد حسابات لعرضها."}
              </p>
            )}
            {!loading && !error && users.length > 0 && users.length < total && (
              <div className="p-3">
                <button type="button" className={`${button} w-full`} onClick={() => setOffset(users.length)}>
                  عرض المزيد
                </button>
              </div>
            )}
          </section>
          <section aria-label="محرّر الصلاحيات" ref={editor} tabIndex={-1} className="min-w-0 rounded-2xl">
            {selected && bound === true ? (
              <StaffPermissionEditor
                key={selected}
                employee={selected}
                viewerIsOwner={session?.isOwner === true}
                onDirty={setDirty}
                onSaving={setSaving}
              />
            ) : (
              <div className="flex min-h-44 flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-card">
                <Icon name="clipboard" className="h-8 w-8 text-navy-500" />
                <p className="text-sm font-semibold text-navy-800">
                  اختر موظفًا من دليل الطاقم لعرض صلاحياته.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
      {destination && (
        <Modal label="تغييرات غير محفوظة" onClose={() => setDestination(null)} initialFocus="[data-keep]">
          <section dir="rtl" className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-raised">
            <h2 className="text-lg font-bold">تغييرات غير محفوظة</h2>
            <p className="mt-2 text-sm text-slate-700">هل تريد تجاهل تعديلات هذا الموظف والمغادرة؟</p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" className={button} data-keep onClick={() => setDestination(null)}>
                متابعة التعديل
              </button>
              <button type="button" className={button} onClick={discard}>
                تجاهل التغييرات
              </button>
            </div>
          </section>
        </Modal>
      )}
    </main>
  );
}
