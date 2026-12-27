"use client";

import { createContext, useContext, useLayoutEffect, useMemo, useState } from "react";
import { useSession } from "../SessionProvider";
import {
  beginMutation, beginRetryMutation, currentMutation, draftFor, endMutation,
  makeOwner, makeViewLease, sessionScope,
  type Draft, type Mutation, type OrthoOwner,
} from "./patientOrthoHelpers";

export const OrthoOwnerContext = createContext<OrthoOwner | null>(null);

/** A draft belongs to the workspace, not to a temporary rendered view. */
export function useOrthoDraft(key: string, patientId?: number, caseId?: number) {
  const parent = useContext(OrthoOwnerContext);
  const session = useSession();
  const authority = sessionScope(session);
  const fallback = useMemo(() => ({ authority, patientId, caseId, owner: makeOwner(true) }), [authority, patientId, caseId]).owner;
  const owner = parent ?? fallback;
  const draft = draftFor(owner, key);
  const lease = useMemo(() => ({ owner, draft, lease: makeViewLease() }), [owner, draft]).lease;
  const [, render] = useState(0);
  useLayoutEffect(() => {
    if (!parent) owner.activateStandaloneDraft(key, draft);
    lease.activate();
    return () => { lease.retire(); if (!parent) owner.retire(); };
  }, [owner, parent, lease, draft, key]);
  const redraw = () => { if (lease.active && owner.active) render((value) => value + 1); };
  const editable = () => lease.active && owner.active && owner.clinical && !owner.denied && draft.active && !draft.busy && !draft.uncertain;
  const field = <T,>(name: string, initial: T | (() => T)): [T, (value: T | ((before: T) => T)) => void] => {
    if (!draft.values.has(name)) draft.values.set(name, typeof initial === "function" ? (initial as () => T)() : initial);
    return [draft.values.get(name) as T, (update) => {
      if (!editable()) return;
      const previous = draft.values.get(name) as T;
      const next = typeof update === "function" ? (update as (before: T) => T)(previous) : update;
      draft.trackEdit(name, previous, next);
      draft.values.set(name, next);
      redraw();
    }];
  };
  const caseGranted = () => owner.active && !owner.denied && owner.clinical
    && (caseId === undefined || owner.standalone || owner.cases.some((row) => row.id === caseId));
  return { owner, draft, session, editable, field, caseGranted,
    viewActive: () => lease.active && caseGranted(),
    settle: (name: string, value: unknown) => {
      if (!caseGranted() || !draft.active || draft.busy || draft.uncertain) return;
      draft.settleField(name, value); redraw();
    },
    commit: (name: string, value: unknown) => { if (!owner.active || owner.denied || !draft.active) return; draft.values.set(name, value); redraw(); },
    begin: (allowed = true) => {
      if (!lease.active) return null;
      const operation = beginMutation(owner, draft, allowed && caseGranted());
      redraw(); return operation;
    },
    beginRetry: (allowed = true) => {
      const operation = beginRetryMutation(owner, draft, allowed && lease.active && caseGranted());
      redraw(); return operation;
    },
    current: (operation: Mutation) => currentMutation(owner, operation),
    checkHeaders: (response: Response, operation: Mutation) => {
      if (!currentMutation(owner, operation)) return false;
      if (response.status === 401 || response.status === 403) { owner.deny(); return false; }
      return true;
    },
    uncertain: () => { draft.markUncertain(); redraw(); },
    finish: (operation: Mutation) => { endMutation(owner, operation); redraw(); },
    release: (url: string) => { if (draft.urls.delete(url)) URL.revokeObjectURL(url); },
  };
}

export function UncertainWrite({ draft }: { draft: Draft }) {
  return draft.uncertain ? <p role="alert" data-testid="ortho-write-uncertain" className="mt-2 text-xs font-bold text-amber-900">
    تعذّر تأكيد نتيجة الطلب السابق. قد يكون نُفّذ؛ راجع السجل بعد إعادة التحميل قبل فتح نموذج جديد. إعادة التحميل لا تعيد إرسال الطلب.
  </p> : null;
}
