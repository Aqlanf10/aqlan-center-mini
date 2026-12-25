import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Core authority remains pinned to 055c399a, except the reviewed presentation-only
// sign delta in #380: clear invoiceReferenceState after an owner-bound successful
// sign response, before the canonical reread. It must not carry old invoice
// verification onto the response invoice ID. Request/guards/response validation,
// unknown-outcome handling, callback and dependencies are unchanged. Navigation
// is outside this slice. The extra equivalence assertion below pins that claim.
// The original sign SHA is retained there; the full current slice stays pinned too.
// The load boundary previously removed the retired catalogue modal reset.
// Mini43 adds two presentation-only notifications, pinned and checked below.
// CI1768 caught that obsolete setter; all owner/read/draft guards remain unchanged.
const baseline = [
  {
    "label": "load",
    "start": "  const load = useCallback(",
    "end": "  useEffect(() => { void load(); }",
    "sha": "51e41fabb87357800254996ac774418e2fbf3491d4061c8923bc4fd5fab2184d"
  },
  {
    "label": "send",
    "start": "  const send = useCallback(",
    "end": "  /** التوقيع",
    "sha": "a6afc51765da78bf0631a43360ffed82c272328606f6202ef35d287b5ed0b22d"
  },
  {
    "label": "sign",
    "start": "  const sign = useCallback(",
    "end": "  /** (VISIT-2) فتح ملف",
    "sha": "4e1cd839b93397762e4e96d0fa92467a877c6ea3864637a1d2e93ae353ca89f6"
  },
  {
    "label": "payload",
    "start": "  const payload = () => (",
    "end": "  /*\n   * «مخطَّط لليوم»",
    "sha": "e311cf68c9ceb5fb0305c20c5c07bc401ce06505dbb4515c5e84d3fa3e98afda"
  },
  {
    "label": "addPlannedItem",
    "start": "  const addPlannedItem = (",
    "end": "  /* ملاحظة جلسةٍ",
    "sha": "28ab4c344ef3a0bdb893778e4b0fe50405235e514251c0e8440d014a19905156"
  }
];
const source = readFileSync("components/ClinicalVisit.tsx", "utf8");
// Narrow, reviewed owner governance changes: require the existing live-grant
// booleans before command admission, and reject an unsaved adjustment without
// its separate grant. Normalize only these precise lines, not any guard,
// request, writer, response handling, lock, or other callback dependency.
function priorAuthority(label: string, slice: string) {
  if (label !== "send" && label !== "sign") return slice;
  expect(slice.indexOf("if (!canWrite || busy || !ownsVisit")).toBeGreaterThanOrEqual(0);
  expect(slice.indexOf("if (!canWrite || busy || !ownsVisit")).toBeLessThan(slice.indexOf("const attempt = { owner }"));
  if (label === "sign") {
    const adjustment = slice.indexOf("if (orthoSession && visit?.ortho?.visitAdjustmentId === null && !canEditAdjustment)");
    expect(adjustment).toBeGreaterThan(slice.indexOf("if (!canWrite || busy || !ownsVisit"));
    expect(adjustment).toBeLessThan(slice.indexOf("const attempt = { owner }"));
  }
  const replacements = [
    ["    if (!canWrite || busy || !ownsVisit", "    if (busy || !ownsVisit"],
    [label === "send"
      ? "  }, [canWrite, busy, ownsVisit, currentOwner, owner, visitId, load, orthoSession]);"
      : "  }, [canWrite, canEditAdjustment, busy, ownsVisit, currentOwner, owner, visitId, expectedPatientId, load, onSigned, overrideReason, orthoSession, visit, noChargeAdjustment, noChargeReason, signReadSequence]);",
     label === "send"
      ? "  }, [busy, ownsVisit, currentOwner, owner, visitId, load, orthoSession]);"
      : "  }, [busy, ownsVisit, currentOwner, owner, visitId, expectedPatientId, load, onSigned, overrideReason, orthoSession, visit, noChargeAdjustment, noChargeReason, signReadSequence]);"],
    ...(label === "sign" ? [["    if (orthoSession && visit?.ortho?.visitAdjustmentId === null && !canEditAdjustment) { setError(\"صلاحية تسجيل شدّة التقويم غير مفعّلة لحسابك.\"); return; }\n", ""]] : []),
  ];
  for (const [current, prior] of replacements) {
    expect(slice.split(current)).toHaveLength(2);
    slice = slice.replace(current, prior);
  }
  return slice;
}
describe("actual visit workspace retains its authoritative contracts", () => {
  it.each(baseline)("keeps $label byte-identical except precisely reviewed live admission", ({ label, start, end, sha }) => {
    const from = source.indexOf(start); expect(from).toBeGreaterThan(-1);
    const to = source.indexOf(end, from); expect(to).toBeGreaterThan(from);
    expect(createHash("sha256").update(priorAuthority(label, source.slice(from, to))).digest("hex")).toBe(sha);
  });
  it("preserves the previous load authority apart from two catalogue status notifications", () => {
    const from = source.indexOf("  const load = useCallback(");
    const to = source.indexOf("  useEffect(() => { void load(); }", from);
    let load = source.slice(from, to);
    for (const notification of [
      '    setCatalogRead({ owner, status: "loading" });\n',
      '      setCatalogRead({ owner, status: serviceResponse.ok ? "ready" : serviceResponse.status === 403 ? "denied" : "failed" });\n',
    ]) {
      expect(load.split(notification)).toHaveLength(2);
      load = load.replace(notification, "");
    }
    expect(createHash("sha256").update(load).digest("hex"))
      .toBe("4e6e0ebbf2630871c822df5a72ef321dde0ee540bdb55bff87098cddc96ff982");
  });
  it("changes only optimistic documentary verification within the original sign authority", () => {
    const from = source.indexOf("  const sign = useCallback(");
    const to = source.indexOf("  /** (VISIT-2) فتح ملف", from);
    const sign = priorAuthority("sign", source.slice(from, to));
    const reviewedInsertion = ", invoiceReferenceState: undefined";
    expect(sign.split(reviewedInsertion)).toHaveLength(2);
    expect(createHash("sha256").update(sign.replace(reviewedInsertion, "")).digest("hex"))
      .toBe("ef28cfac2060d5b9e80e2e17a947a49287c3daf8c0c6efe5a6798504c45a698e");
  });
  it("uses one catalog action and one worklist, preserving tooth and plan callbacks", () => {
    expect(source.match(/<ServiceSelect/g)).toHaveLength(1);
    // No render, import, state, or owner-reset references may survive modal removal.
    expect(source).not.toMatch(/\b(?:QuickServicePicker|pickerOpen|setPickerOpen|servicePickerTrigger)\b/);
    expect(source.match(/aria-label="بنود عمل الزيارة"/g)).toHaveLength(1);
    expect(source).toContain("onChange={(_id, service) => { if (service) addFreeProcedure(service as Service); }}");
    expect(source).toContain("catalogCurrency={visitCurrency}");
    expect(source).toContain("disabled={busy || !canEditWork}");
    expect(source).toContain("onClick={() => addPlannedItem(item)}");
    expect(source).toContain("<ToothField value={draft.toothCode}");
    expect(source).toContain("disabled={draft.planItemId !== null}");
    expect(source).toContain("disabled={busy || Boolean(signatureBlock)}");
  });
  it("dismisses review presentation without releasing a pending command or its write locks", () => {
    expect(source).toContain("const dismissReview = () => { if (currentOwner()) setReviewOpen(false); };");
    expect(source.match(/onClick=\{dismissReview\}/g)).toHaveLength(2);
    expect(source).toContain("dismissReview();");
    expect(source).toContain('busy ? "إغلاق المراجعة — التوقيع قيد الانتظار" : "رجوع — أكمل العمل"');
    expect(source).toContain("إغلاق المراجعة لا يلغي الطلب");
    expect(source).toContain('<button onClick={() => void send(payload())} disabled={busy}');
  });
});


describe("visit picker and reference ownership lint regressions", () => {
  it("updates the latest close callback only after commit without resetting focus lifetime", () => {
    const picker = readFileSync("components/QuickServicePicker.tsx", "utf8");
    expect(picker).toMatch(/useLayoutEffect\(\(\) => \{ closeRef\.current = onClose; \}, \[onClose\]\)/);
    expect(picker.match(/closeRef\.current = onClose/g)).toHaveLength(1);
    expect(picker).toContain("closeRef.current()");
    // The original mount-scoped timer/listener cleanup and focus return remain.
    expect(picker).toContain('window.clearTimeout(timer); window.removeEventListener("keydown", onKey);');
    expect(picker).toContain("if (previous?.isConnected) previous.focus();");
  });
  it("gives the presentation token explicit dependencies while retaining identity-based retirement", () => {
    const today = readFileSync("components/patient/TodayVisitTab.tsx", "utf8");
    expect(today).toContain("visitId: openVisit?.id ?? null, requestedCheckoutVisitId,");
    expect(today).toContain("}), [openVisit?.id, requestedCheckoutVisitId]);");
    expect(today).toMatch(/useLayoutEffect\(\(\) => \{\s*livePreviousReferenceOwner\.current = previousReferenceOwner;\s*\}, \[previousReferenceOwner\]\)/);
    expect(today.match(/livePreviousReferenceOwner\.current = previousReferenceOwner/g)).toHaveLength(1);
    expect(today).toContain("livePreviousReferenceOwner.current !== previousReferenceOwner");
    expect(today).toContain("previousReference?.owner === previousReferenceOwner");
  });
});
