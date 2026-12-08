import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: null as null | { username: string; role: string; permissions?: { canViewClinicProfits?: boolean } },
}));
vi.mock("../components/SessionProvider", () => ({ useSession: () => state.session }));
vi.mock("../components/SettingsProvider", () => ({ useClinicName: () => "مركز اختبار اصطناعي" }));

import ExecutivePage from "../app/executive/page";

afterEach(() => { state.session = null; });

it("renders the refreshed leadership hub with all five operational sections for Mini admins only", () => {
  state.session = { username: "qa-admin", role: "admin" };
  const html = renderToStaticMarkup(<ExecutivePage />);
  for (const label of [
    "وحدة القيادة", "نظرة شاملة", "مراجعات اليوم", "متابعة المعمل", "الفريق والمهام",
    "المالية", "مركز اختبار اصطناعي",
  ]) expect(html).toContain(label);
  expect(html).toContain('href="/reports/daily-clinic"');
  expect(html).toContain('href="/reports"');
  expect(html).not.toContain("فحص التوازن الآن");
});

it.each(["reception", "assistant", "cashier", "accountant", "doctor"])(
  "does not broaden full leadership access to %s",
  (role) => {
    state.session = { username: "qa-staff", role };
    const html = renderToStaticMarkup(<ExecutivePage />);
    expect(html).toContain("غرفة القيادة للإدارة فقط");
    expect(html).not.toContain("leadership-workspace");
    expect(html).not.toContain("/reports/daily-clinic");
  },
);

it("retains granted doctors' financial-only shell without mounting admin sections", () => {
  state.session = { username: "qa-doctor", role: "doctor", permissions: { canViewClinicProfits: true } };
  const html = renderToStaticMarkup(<ExecutivePage />);
  expect(html).not.toContain("غرفة القيادة للإدارة فقط");
  expect(html).not.toContain("leadership-workspace");
  expect(html).not.toContain("/reports/daily-clinic");
});

it("does not mount the workspace without a session", () => {
  const html = renderToStaticMarkup(<ExecutivePage />);
  expect(html).toContain("سجّل الدخول");
  expect(html).not.toContain("leadership-workspace");
});
