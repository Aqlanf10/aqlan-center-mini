import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../components/SessionProvider";
import { RECEPTION_PERMISSIONS } from "../lib/doctor-permissions";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void | (() => void))[],
  mounted: false,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const idx = hooks.cursor++;
      if (!(idx in hooks.values)) {
        hooks.values[idx] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      return [
        hooks.values[idx],
        (next: unknown) => {
          hooks.values[idx] = typeof next === "function" ? (next as (prev: unknown) => unknown)(hooks.values[idx]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const idx = hooks.cursor++;
      if (!(idx in hooks.values)) {
        hooks.values[idx] = { current: initial };
      }
      return hooks.values[idx];
    },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useEffect: (effect: () => void | (() => void)) => {
      if (!hooks.mounted) hooks.effects.push(effect);
    },
  };
});

describe("SessionProvider pre-login /api/auth/me race guard", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    hooks.values = [];
    hooks.cursor = 0;
    hooks.effects = [];
    hooks.mounted = false;
    fetchMock.mockReset();
    vi.stubGlobal("localStorage", {
      removeItem: vi.fn(),
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderProvider() {
    hooks.cursor = 0;
    const el = SessionProvider({ value: null, children: null }) as ReactElement<{
      value: {
        session: { username: string; role: string; permissions?: { canUseAiChat?: boolean } | null } | null;
        setSession: (s: { username: string; role: string; permissions?: typeof RECEPTION_PERMISSIONS | null } | null) => void;
        ready: boolean;
      };
    }>;
    if (!hooks.mounted) {
      hooks.mounted = true;
      for (const eff of hooks.effects.splice(0)) eff();
      return renderProvider();
    }
    return el.props.value;
  }

  it("does not overwrite an explicit login session when an older unauthenticated /api/auth/me resolves 401 later", async () => {
    let resolveInitialMe!: (res: { ok: boolean; status: number }) => void;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInitialMe = resolve;
        }),
    );

    const ctx1 = renderProvider();
    expect(ctx1.session).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // يسجّل موظف الاستقبال دخوله قبل أن يعود فحص /api/auth/me المبدئي غير الموثّق
    ctx1.setSession({
      username: "rec_staff",
      role: "reception",
      permissions: { ...RECEPTION_PERMISSIONS, canUseAiChat: true },
    });

    const ctxAfterLogin = renderProvider();
    expect(ctxAfterLogin.session?.username).toBe("rec_staff");
    expect(ctxAfterLogin.session?.permissions?.canUseAiChat).toBe(true);

    // يعود الطلب المبدئي القديم بحالة 401 — يجب ألا يمسح الجلسة الجديدة
    resolveInitialMe({ ok: false, status: 401 });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    const ctxAfterStale401 = renderProvider();
    expect(ctxAfterStale401.session?.username).toBe("rec_staff");
    expect(ctxAfterStale401.session?.role).toBe("reception");
    expect(ctxAfterStale401.session?.permissions?.canUseAiChat).toBe(true);
    expect(ctxAfterStale401.ready).toBe(true);
  });
});
