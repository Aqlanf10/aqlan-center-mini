#!/usr/bin/env node
import "./load-env.mjs";
import { Client } from "pg";

/**
 * هل المخزون سجلٌّ يُعتمد عليه؟
 *
 * معيارا القبول في الدستور للمرحلة ٩ سؤالان لا ثالث لهما:
 *
 * ١) هل الرصيد اشتقاقٌ رياضي من الحركات؟ لا عمودَ رصيدٍ يُقرأ ولا يُكتب —
 *    والرصيد بعد كل حركة يساوي مجموع الحركات بالضبط.
 * ٢) هل كل تسوية مبرَّرها موثَّق؟ تسوية بلا سبب مرفوضة قبل أن تلمس القاعدة،
 *    والمرفوض لا يترك أثرًا في الحركات ولا في التدقيق.
 *
 * ويضاف إليهما سؤال السلامة: هل الصرف الذي يتجاوز الرصيد يُرفض حتى لو جاء
 * موظفان في اللحظة نفسها؟ القفل على صفّ البند داخل المعاملة هو الجواب.
 */

const source = process.env.SOURCE_DATABASE_URL ?? process.env.DATABASE_URL ?? "";
if (!source.trim()) { console.error("خطأ: SOURCE_DATABASE_URL غير مضبوط."); process.exit(1); }

const sslFor = (url) => {
  const l = url.toLowerCase();
  if (l.includes("sslmode=disable")) return false;
  if (/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(l)) return false;
  return { rejectUnauthorized: false };
};
const withDatabase = (url, name) => {
  const parsed = new URL(url); parsed.pathname = `/${name}`; return parsed.toString();
};

const temporary = `inventory_check_${Date.now()}`;
process.env.DATABASE_URL = withDatabase(source, temporary);
const admin = new Client({ connectionString: source, ssl: sslFor(source) });
let failed = false;
const check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failed = true;
};

try {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${temporary}`);
  const db = await import("../lib/db.ts");
  await db.ensureSchema();
  const { inventoryClinicDay } = await import("../lib/inventory-domain/legacy-expiry-store.ts");
  const today = inventoryClinicDay();
  const day = offset => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const near = day(30), later = day(365);
  const effects = async () => (await db.getPool().query(`SELECT
    (SELECT COUNT(*)::int FROM inventory_movements) AS movements,
    (SELECT COUNT(*)::int FROM audit_log WHERE entity IN ('inventory_item','inventory_movement')) AS audits`)).rows[0];
  const sameEffects = (a,b) => a.movements===b.movements && a.audits===b.audits;

  // ١) بند بلا رصيد ابتدائي — البداية بحركة إدخال موثقة لا برقم مفتعل.
  const item = await db.createInventoryItem({
    name: "مادة فاحص المخزون", category: "filling", unit: "سمّالة",
    minLevel: 5, note: null, createdBy: "فاحص",
  });
  check("بند جديد يبدأ برصيد صفر", item.balance === 0 && item.status === "out");

  // ٢) الصرف على رصيد صفر يُرفض — لا رصيد سالب بلا حركة.
  const baseline = await effects();
  const earlyOut = await db.createInventoryMovement({
    itemId: item.id, kind: "out", qty: 2, createdBy: "فاحص",
  });
  check("الصرف قبل أي إدخال يُرفض", earlyOut.ok === false && /لا يكفي/.test(earlyOut.message) && sameEffects(baseline,await effects()));

  // ٣) التسوية بلا سبب تُرفض، وبسببها تُكتب وتُدقَّق.
  const noReason = await db.createInventoryMovement({
    itemId: item.id, kind: "adjust", qty: -3, reason: null, createdBy: "فاحص",
  });
  check("تسوية بلا سبب مرفوضة (الدستور)", noReason.ok === false && sameEffects(baseline,await effects()));
  const adj = await db.createInventoryMovement({
    itemId: item.id, kind: "adjust", qty: 10, reason: "رصيد افتتاحي بجرد التشغيل", createdBy: "فاحص",
  });
  const afterAdjustment=await effects();
  check("تسوية موثَّقة السبب تمر", adj.ok === true && adj.balance === 10 && afterAdjustment.movements===baseline.movements+1 && afterAdjustment.audits===baseline.audits+1);

  // ٤) الاشتقاق الرياضي: إدخالان وصرفان — الرصيد مجموع الحركات بالضبط.
  const inboundLater = await db.createInventoryMovement({
    itemId: item.id, kind: "in", qty: 30, expiryDate: later, createdBy: "فاحص",
  });
  const inboundNear = await db.createInventoryMovement({
    itemId: item.id, kind: "in", qty: 20, expiryDate: near, createdBy: "فاحص",
  });
  const firstIssue = await db.createInventoryMovement({
    itemId: item.id, kind: "out", qty: 25, createdBy: "فاحص",
  });
  check("دفعتان صالحتان وصرف موثق نجحت", inboundLater.ok && inboundNear.ok && firstIssue.ok);
  const detail = await db.getInventoryItemDetail(item.id);
  const expected = 10 + 30 + 20 - 25;
  check("الرصيد المشتق = مجموع الحركات", detail?.item.balance === expected,
    `الرصيد ${detail?.item.balance} والمتوقع ${expected}`);
  const beforeRefusals=await effects();
  check("لا صرف يتجاوز الرصيد", (await db.createInventoryMovement({
    itemId: item.id, kind: "out", qty: expected + 1, createdBy: "فاحص",
  })).ok === false && sameEffects(beforeRefusals,await effects()));

  // ٥) FEFO على دفعات صالحة: صرف ٢٥ استهلك الدفعة الأقرب كاملة و٥ من الأبعد.
  const batches = detail?.batches.batches ?? [];
  const nearBatch = batches.find((b) => b.expiryDate === near);
  const laterBatch = batches.find((b) => b.expiryDate === later);
  check("الصرف يستهلك الأقرب انتهاءً أولًا", nearBatch?.remaining === 0 && laterBatch?.remaining === 25);
  check("الإجمالي ٣٥ والصالح ٢٥ والتسوية بلا صلاحية ١٠", detail?.item.availability?.usable === 25 && detail?.item.availability?.unavailableUndated === 10);
  const refused = await db.createInventoryMovement({itemId:item.id,kind:"out",qty:26,createdBy:"فاحص"});
  check("صرف يتجاوز الصالح مع أن الإجمالي يكفي يُرفض دون تغيير", refused.ok === false && (await db.getInventoryItemDetail(item.id))?.item.balance === expected && sameEffects(beforeRefusals,await effects()));

  // ٦) التنبيهات: الصالح فوق الحد لا يُنذر — وبنقصه يُنذر ولو ظل الإجمالي أكبر.
  check("قبل النقص لا تنبيه", !(await db.inventoryAlerts(today)).lowItems.some(i => i.id === item.id));
  const secondIssue = await db.createInventoryMovement({
    itemId: item.id, kind: "out", qty: 21, createdBy: "فاحص",
  });
  check("صرف ثانٍ من الصالح يحفظ الإجمالي", secondIssue.ok === true && secondIssue.balance === expected - 21);
  const afterIssue=await effects();
  check("الصرف المقبول يضيف حركة وتدقيقًا واحدًا", afterIssue.movements===beforeRefusals.movements+1 && afterIssue.audits===beforeRefusals.audits+1);
  const alerts = await db.inventoryAlerts(today);
  check("بند تحت حد الطلب يظهر في التنبيهات",
    alerts.lowItems.some((i) => i.id === item.id && i.balance === 4));

  // ٦-ب) مخزون منتهي فقط: لا صرف عادي ولا تعديل خفي لسجلّه.
  const expiredItem=await db.createInventoryItem({name:"مادة اختبار انتهاء الصلاحية",category:"filling",unit:"قطعة",minLevel:2,note:null,createdBy:"فاحص"});
  const expiredReceipt=await db.createInventoryMovement({itemId:expiredItem.id,kind:"in",qty:10,expiryDate:day(-1),createdBy:"فاحص"});
  const beforeExpiredRefusal=await effects();
  const expiredRefusal=await db.createInventoryMovement({itemId:expiredItem.id,kind:"out",qty:1,createdBy:"فاحص"});
  const expiredDetail=await db.getInventoryItemDetail(expiredItem.id);
  check("الصرف من المنتهي فقط مرفوض والإجمالي محفوظ", expiredReceipt.ok && !expiredRefusal.ok && expiredDetail?.item.balance===10 && expiredDetail.item.availability?.usable===0 && expiredDetail.item.availability?.expired===10 && sameEffects(beforeExpiredRefusal,await effects()));

  // ٧) التدقيق يشهد: إدارة بند وحركة — والمرفوض لا يترك سطرًا.
  // ملاحظة: `admin` متصل بقاعدة `source` الأصلية، لا بالقاعدة المؤقتة التي فيها
  // المخطط والبيانات — فيُستعمل تجمّع db نفسه لقراءة audit_log من القاعدة الصحيحة.
  const { rows: auditRows } = await db.getPool().query(
    `SELECT action, details FROM audit_log WHERE entity IN ('inventory_item','inventory_movement') ORDER BY id`,
  );
  check("التدقيق يشهد إدارة البند وحركاته",
    auditRows.some((r) => r.action === "inventory.item") && auditRows.some((r) => r.action === "inventory.move"));
  const adjustAudit = auditRows.find((r) => r.action === "inventory.move" && r.details?.النوع === "adjust");
  check("سبب التسوية موثَّق في التدقيق باسم من سجّله",
    adjustAudit != null && adjustAudit.details?.السبب === "رصيد افتتاحي بجرد التشغيل");

  // ٨) لا مسارًا لتعديل الرصيد كحقل: تعديل البند بيانات وصفية فقط.
  const renamed = await db.updateInventoryItem(item.id, { minLevel: 3, isActive: false }, "فاحص");
  const after = await db.getInventoryItemDetail(item.id);
  check("تعديل البند لا يمسّ الرصيد المشتق",
    renamed != null && renamed.minLevel === 3 && after?.item.balance === expected - 21);
} catch (error) {
  console.error("فشل الفحص بخطأ غير متوقع:", error.message);
  failed = true;
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${temporary}`).catch(() => {});
  await admin.end();
}

if (failed) { console.error("\nالنتيجة: فحص المخزون سقط — راجع البنود أعلاه."); process.exit(1); }
console.log("\nالنتيجة: المخزون سجلٌّ يُعتمد عليه — الرصيد اشتقاق والتسوية موثَّقة.");
