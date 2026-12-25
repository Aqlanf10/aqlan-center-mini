import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PortalLoginAndTokenScreen } from "../components/PortalAccountFlow";
import { SETTING_DEFAULTS } from "../lib/settings";

/** No effects run on this initial render: it is exactly the information shown
 * until the public-bootstrap request succeeds (including a failed request). */
describe("public patient portal bootstrap fallback", () => {
  it("uses the clinic's canonical identity and hides unverified hours and owner-configured links", () => {
    const html = renderToStaticMarkup(createElement(PortalLoginAndTokenScreen, { onLogin: () => {} }));
    expect(html).toContain(SETTING_DEFAULTS["clinic.name"]);
    expect(html).toContain(SETTING_DEFAULTS["clinic.address"]);
    expect(html).toContain(SETTING_DEFAULTS["clinic.lead_doctor_title"]);
    expect(html).not.toContain("صنعاء");
    expect(html).not.toContain("السبت – الخميس · 9 صباحًا – 9 مساءً");
    expect(html).not.toContain('href="/book"');
  });
});
