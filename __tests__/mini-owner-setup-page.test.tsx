import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OwnerSetupPage from "../app/settings/owner-setup/page";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("next/navigation", () => ({
  redirect: (destination: string) => { throw new Error(`redirect:${destination}`); },
  notFound: () => { throw new Error("not-found"); },
}));
vi.mock("@/components/settings/OwnerIdentityCard", () => ({
  OwnerIdentityCard: () => <div data-testid="mini-owner-proof-card" />,
}));
beforeEach(() => mocks.requireSession.mockReset());

it("redirects unauthenticated visitors to login without rendering owner setup", async () => {
  mocks.requireSession.mockResolvedValue(null);
  await expect(OwnerSetupPage()).rejects.toThrow("redirect:/login?next=%2Fsettings%2Fowner-setup");
});

it.each(["reception", "assistant", "accountant", "cashier"])("denies unrelated staff role %s without rendering owner setup", async (role) => {
  mocks.requireSession.mockResolvedValue({ role });
  await expect(OwnerSetupPage()).rejects.toThrow("not-found");
});

it.each(["admin", "doctor"])("mounts Mini's existing proof card for eligible %s without granting ownership", async (role) => {
  mocks.requireSession.mockResolvedValue({ role });
  const markup = renderToStaticMarkup(await OwnerSetupPage());
  expect(markup).toContain('data-testid="mini-owner-proof-card"');
  expect(markup).toContain("الدخول إلى هذه الصفحة لا يمنح صلاحيات المالك");
});
