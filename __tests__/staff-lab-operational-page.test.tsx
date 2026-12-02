import {renderToStaticMarkup} from "react-dom/server";
import {describe,expect,it} from "vitest";
import LabPage from "../app/lab/page";
import {SessionProvider} from "../components/SessionProvider";

describe("operational lab page for a newly authorized clinical assistant",()=>{
  function render(overrides:Record<string,boolean>){
    return renderToStaticMarkup(<SessionProvider value={{username:"lab-assistant",role:"assistant",staffAccessOverrides:overrides}}><LabPage/></SessionProvider>);
  }
  it("offers only the individually allowed operation, without a broad order search or financial UI",()=>{
    const html=render({"lab.orders.track":true});
    expect(html).toContain("تحديث حالة الطلب");expect(html).toContain("تعديل موعد التسليم");expect(html).toContain("رقم طلب المختبر");
    expect(html).not.toContain("إنشاء طلب غير مرسل");expect(html).not.toContain("إلغاء إرسالية قائمة");expect(html).not.toContain("تكلفة");
  });
  it("offers the exact-order lookup for a cost-only user", () => {
    const html = render({ "lab.orders.view-cost": true });
    expect(html).toContain("عرض تكلفة الطلب");
    expect(html).not.toContain("تحديث حالة الطلب");
    expect(html).not.toContain("طباعة إرسالية المختبر");
    expect(html).not.toContain("لا توجد إجراءات مختبر");
  });
  it("renders no executable control when the actor lacks an operation",()=>{
    const html=render({});expect(html).toContain("لا توجد إجراءات مختبر");expect(html).not.toContain("<form");
  });
});
