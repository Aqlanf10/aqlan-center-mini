import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import StaffIntake from "../app/staff/intake/page";
import { SessionProvider } from "../components/SessionProvider";

it.each(["cancel", "reschedule"])("shows only the granted %s control on the ordinary staff desk", action => {
  const html = renderToStaticMarkup(<SessionProvider value={{
    username: "synthetic-cashier", role: "cashier", staffAccessOverrides: { ["appointments." + action]: true },
  }}><StaffIntake /></SessionProvider>);
  expect(html).toContain("رقم ملف المريض");
  expect(html).toContain("الوقت الحالي");
  expect(html.includes("تأكيد إلغاء الموعد")).toBe(action === "cancel");
  expect(html.includes("التاريخ الجديد")).toBe(action === "reschedule");
  expect(html).not.toContain('name="doctorId"');
  expect(html).not.toContain('name="serviceId"');
});
