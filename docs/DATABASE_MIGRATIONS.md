# نظام هجرات قاعدة البيانات المُرقَّمة (P1.1 + P1-FIX)

> **الحالة:** P0 مُدمج في `main` (bd9a399). هذا المستند يصف نظام الهجرات كما وُضع في P1
> (فرع `hardening/production-readiness-p1`) — لم يُشغَّل أي migration على قاعدة الإنتاج بعد.

## الفكرة في سطر واحد

تطوير المخطط انتقل من «DDL تراكميّ داخل `ensureSchema()` بلا رقم ولا بصمة» إلى
**هجرات ملفات SQL مُرقَّمة بشهادة SHA-256 تُطبَّق داخل معاملات**، مع خط أساس
يُعتمد على قاعدة الإنتاج القائمة **بلا تنفيذ ولا فقد بيانات** — بعد إثبات توافقها
معه بمجسّ قوي (P1-FIX-1)، وتحت قفل advisory يمنع المهاجرين المتزامنين (P1-FIX-2).

## البنية

إضافات فرع الفاتورة الموحدة (اختُبرت على PostgreSQL محلي معزول فقط):

- `0059_invoice_debt_installments.sql`: جداول سداد الدين وإصداراتها وتخصيص التحصيل، دون إنشاء دين إضافي.
- `0060_historical_treatment_documents.sql`: مستند تاريخي متعدد البنود وإصدارات تصحيحه الإلحاقية، مع حماية نطاق العلاج؛ المتبقي وحده رصيد افتتاحي، دون فاتورة أو سند للمدفوع السابق.
- `0061_invoice_correction_lineage.sql`: تسلسل تصحيح الفواتير وإقراراته وبصمة ربط العلاج، مع بقاء إيصالات الأصل وتسوية المتبقي عبر التسلسل دون تكرار التحصيل.

```
migrations/
  0001_baseline_schema.sql                 ← خط الأساس: DDL + مزامنة عدادات الأعمال عبر setval
  0002_confirmation_claim_ttl_index.sql     ← فهرس تنظيف إقرارات AI المنتهية
  0003_payment_idempotency_and_reversal.sql ← مفتاح الإعادة ببصمة الطلب + رابط الردّ الجزئي
  0004_material_rate_history.sql            ← سجل نسب المواد الفعّال (TIMESTAMPTZ, append-only)
  0005_financial_append_only.sql            ← حرّاس UPDATE + DELETE للسجل المالي + رابط إبطال المصروف
  0006_appointment_lifecycle.sql             ← دورة حياة المواعيد وسجل الحالات
  0007_appointment_services_and_capacity.sql ← خدمات المواعيد وحجب المزوّد والسعة
  0008_appointment_chair_and_new_patient_snapshots.sql ← لقطات الكرسي/المريض الجديد
  0009_waiting_list.sql                      ← قائمة الانتظار
  0010_waiting_list_completion.sql           ← تفضيلات/مطالبات/سجل اتصال قائمة الانتظار
  0011_appointment_waiting_link.sql          ← ربط الموعد بقائمة الانتظار
  0012_doctor_commission_history.sql         ← سجل نسب عمولة الطبيب بوقت الحدث (P0-1)
  0013_supplier_payment_settlement.sql       ← لقطة تسوية سند المورد/المختبر + منع الزيادة (P0-2)
  0014_shift_close_expected_difference.sql   ← إغلاق الوردية: المتوقَّع والفرق والسبب (P1-3)
  0015_saved_reports.sql                     ← التقارير المحفوظة والمفضلة والقوالب المشتركة
  0016_finance_controls.sql                  ← سجل الأرصدة الافتتاحية + قيود CHECK للمال (P2-5/P2-9)
  0017_stock_supplier_link.sql               ← ربط شراء المخزون بالمورد والالتزام (P2-10)
  0018_patient_demographics.sql              ← تاريخ الميلاد وولي الأمر والرقم الوطني (P2-8)
  0019_audit_source.sql                      ← عنوان الجهاز والمتصفح في سجل التدقيق (P3-5)
  0020_expense_attachments.sql               ← مرفقات سندات الصرف append-only (P3-6)
  0021_patient_referrals.sql                 ← الإحالات الصادرة إلى الأخصائيين ونتيجتها (P3-8)
  0022_patient_referral_source.sql           ← من أين جاء المريض ومن أحاله (P3-8ب)
  0023_opening_balance_currency.sql          ← الرصيد الافتتاحي بعملته، والدفعة التي تسدّده (P1-5ب)
  0024_legacy_archive.sql                    ← أرشيف معالجات النظام القديم ودفعاته للقراءة (P1-5ج)
  0025_messaging_channels.sql                ← قنوات المراسلة (واتساب، الرسائل النصية، البريد) وسجل الرسائل (MSG-1)
  0026_visit_currency.sql                    ← عملة الزيارة وأسعار الدليل بالسعودي والدولار (DAY1)
  0027_medical_history.sql                   ← التاريخ الطبي المنظَّم (نسخ لا تُعدَّل) والعلامات الحيوية (PAT-2)
  0028_patient_identity.sql                  ← بريد المريض وقناته المفضّلة وصورته وأعلامه، وسجل موافقات التواصل (PAT-3)
  0029_planned_visit_interval.sql            ← فاصل الزيارة المخطَّطة بالأيام من قالب التخصص — لاقتراح موعد الجلسة التالية (SPEC-T4)
  0030_party_opening_balances.sql            ← الأرصدة الافتتاحية للمعامل والموردين (التزامٌ افتتاحي لا مصروف) وتصحيحاتها الإلحاقية والأرصدة المقدَّمة (FIA-1)
  0031_journal_line_currency.sql             ← عملة سطر القيد اليدوي (التاريخي = YER، وحدة إدخاله) والقيد اليدوي إلحاقيّ لا يُعدَّل ولا يُحذف (TD-REG-028)
  0032_specialty_cases.sql                   ← الحالات التخصصية (clinical_cases) وقائمة المشاكل وربط بنود الخطة بالحالة وأولويتها واعتمادياتها وسياق الزيارة (CASE-MODEL-1)
  0033_internal_referrals.sql                ← الإحالة الداخلية: امتداد patient_referrals (النوع، الطبيب المستقبِل، حالة سير العمل مربوطة بالحالة القديمة بقيد، روابط الحالة والبند والخدمة المطلوبة، خلاصة الإكمال) وappointments.referral_id (REF-1)
  0034_ortho_legacy_baseline.sql             ← الحالة التقويمية السابقة (قبل النظام) على ortho_cases: نوع اللقطة ووقتها والمطاطات والطبيب المسؤول والنظام المالي السابق والأهداف المتبقية — أعمدة قابلة للفراغ بلا تعبئة (CASE-1)
  0035_commission_case_overrides.sql         ← النسبة الخاصة بالحالة/الخطة لعمولة الطبيب — سجلٌّ إلحاقيّ (set/void يخلف سابقه) بحارس يرفض التعديل والحذف (COMM-DETAIL-1)
  0036_visit_clearance.sql                   ← إقرار جاهزية الزيارة للكرسي: visits.cleared_at/cleared_by (عمودان قابلان للفراغ؛ القائمة مشتقة لا مخزَّنة) (CHAIR-1)
  0037_patient_families.sql                  ← العائلات والضامن: patient_families (اسم العائلة، ضامنٌ مريضٌ أو من خارج المرضى لا الاثنان) وpatients.family_id/family_role — معلومةٌ وكشفٌ لا مال (PAT-4)
  0038_legacy_balance_arrangements.sql       ← ترتيب تحصيل الرصيد السابق: جدولة قسط على opening balance قائم فقط، بلا فاتورة أو principal جديد (P0-C)
  0039_ortho_adjustment_billing_decision.sql ← قرار فوترة شدّة التقويم خارج العقد: لقطة التصنيف عند التوقيع + القرار (فوتِرت/بلا رسوم) ومن قرّر — أعمدة قابلة للفراغ بلا تعبئة (P1-C)
  0040_endodontics.sql ← سير عمل علاج العصب: نوبة لكل (مريض، سن) مرتبطة بحالة تخصصية، سجلّ مهيكل لكل زيارة، قنوات بأطوالها العاملة، ملاحق إلحاقية بمفتاح طلب مقيد وفريد لكل سجل لمنع تكرار إعادة المحاولة، محمية من UPDATE/DELETE مع السماح بمسار TRUNCATE المقصود؛ قيد FDI يطابق الأسنان الدائمة واللبنية — أربعة جداول جديدة بلا مال ولا تعديل لقائم (ENDO-1)
  0041_invoice_clinical_linkage.sql ← الربط السريري للفاتورة: مفتاح إعادة للفاتورة، رابط البند المالي الحي (billed_invoice_id)، نسب سطر الفاتورة إلى بنده عبر التصحيحات (invoice_items.plan_item_id)، ومصدر البند والحالة (origin) — أعمدة قابلة للفراغ بلا تعبئة (INV-LINK B)
  0042_legacy_treatment_agreements.sql ← العلاج السابق للنظام: جدول legacy_treatment_agreements للاتفاق التاريخي (المتفق والمدفوع قبل النظام والمتبقي عند البداية بعملته وتاريخه، وبنده وحالته، وصلته بصف تاريخ الرصيد الافتتاحي) — المتبقي وحده رصيد افتتاحي، بلا فاتورة أو إيصال؛ إلحاقي بحارس لا يسمح إلا بالإبطال، وفهارس تمنع اتفاقين حيّين لنفس (مريض، خدمة، سن) أو لنفس البند — جدول جديد بلا تعديل لقائم (INV-LINK LEGACY)
  0043_legacy_treatment_coverage.sql   ← لقطة التغطية الثابتة للعلاج التاريخي: legacy_treatment_coverage_snapshots (صف واحد لكل اتفاق: نمط الموقع، والأسنان، والنطاق، والأسطح) مع دالة التحقق aqlan_legacy_coverage_site_valid حسب فئة الخدمة، وحارس يطابق الخدمة والسن المرجعي للاتفاق ويرفض التعديل والحذف المستقل — إضافية، بلا تعبئة للصفوف القديمة ولا مال ولا موافقة (INV-LINK LEGACY)
```

## إضافة HR في فرع التكامل المحلي

إضافة توثيق التقويم المحدودة في فرع `feat/ortho-assessment-strategy-v2-20261015`:

- `0051_ortho_treatment_strategy.sql`: مراجعات خطة الحالة الإلحاقية لحالة تقويم قائمة ذات جسر سريري صريح، دون إنشاء حالة أو تنفيذ مالي.
- `0052_ortho_assessment.sql`: مراجعات التقييم والقياسات الإلحاقية؛ الحسابات مسودات للمراجعة السريرية، دون منح اعتماد علاجي.

الملفان محفوظان ببايتاتهما الأصلية؛ يصبح اتحاد الملفات في هذا الفرع56 ملفًا. الإقلاع يضيفهما عبر القفل المشترك ومعاملات الملفات القائمة مع رفض الكائنات القديمة غير المسجلة وتعارضات السجل. حارس CLI المحدود اعتُمد من الجذر وطُبق قبل تخطي المسجل وداخل معاملة الكتابة؛ هذه ليست شهادة جاهزية للدمج أو التطبيق الحي.

الملفات التالية من مصدر HR المحفوظ ضمن سلسلة هذا الفرع، دون إعادة ترقيم أو تعديل محتواها:

- `0045_hr_staff.sql`: ملف الموظف وسجل تعديلاته.
- `0046_hr_tasks.sql`: المهام وتعليقاتها وقوائمها وروابطها وأحداثها.
- `0048_hr_contracts_attendance_leaves.sql`: العقود والحضور والإجازات والإعدادات.
- `0049_hr_payroll_disbursements.sql`: صرف الرواتب وأجزاؤه.
- `0050_hr_payroll_integrity.sql`: قيود سلامة مسير الرواتب والصرف.
- `0056_hr_employment_history.sql`: السجل المؤرخ الإلحاقي للموظف.
- `0057_hr_schedule_policy_versions.sql`: نسخ الجداول والسياسات، نسخة R1 ذات البصمة `8e4bf0f0adf3d2284f64bd792b3903958ce6ed62923b4cb0c61ac405b82b8791`.
- `0058_hr_temporal_write_receipts.sql`: إيصالات كتابة التاريخ الإلحاقية؛ تخصيص المنسق موثق في `docs/hr-composed-integration/MIGRATION_ALLOCATION.md`، بنفس بايتات المقترح المحفوظ.

هذه قائمة مصدر محلي وليست شهادة تطبيق على قاعدة حية. المشغّل الكامل في تركيب15 أكتوبر يسجل54 ملفًا مع0059–0061 للفواتير؛ الإقلاع يسجل امتدادات0056–0058 فقط بعد DDL القديم، دون إعادة تعبئة البيانات المالية القديمة. SQL الإيصالات المنسوخ من المقترح محفوظ بنفس البصمة؛ وصفه التاريخي بأنه غير مرقم مستبدل بسجل التخصيص الجديد. لا يُستدل على فراغ الأرقام الغائبة من غياب ملفاتها. تفاصيل الحدود وموانع الاستعادة في `docs/hr-composed-integration/SOURCE_MAP_AR.md`.

المصدر الحي لهذه القائمة هو مجلد `migrations/` نفسه — إن اختلفت القائمة أعلاه
عنه فالمجلد هو الصحيح وهذه الوثيقة هي المتأخرة.

جدول التسجيل:

```sql
CREATE TABLE schema_migrations (
  version    TEXT PRIMARY KEY,   -- "0001"
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,      -- SHA-256 لمحتوى الملف وقت التطبيق
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  adopted    BOOLEAN NOT NULL DEFAULT FALSE  -- خط الأساس المعتمد بلا تنفيذ؟
);
```

**القواعد:**
- اسم الملف: `NNNN_اسم_بالسنك_flatz_snake.sql` — غير المطابق يُتجاهل، والمكرر/الناقص
  الأول يوقف التحميل (fail closed).
- الترتيب حتمي برقم الإصدار، والبصمة تُحتسب من المحتوى؛ **تعديل ملف طُبِّق مسبقًا
  = انحراف يوقف كل شيء** — لا يُعدَّل الماضي أبدًا؛ الصحيح هجرة جديدة.
- كل هجرة تُطبَّق داخل `BEGIN … COMMIT` واحدة (PostgreSQL يدعم DDL المعاملات):
  فشلٌ في المنتصف يتراجع بكل شيء — بما فيه تسجيل الهجرة نفسها — فإعادة التشغيل
  تعيد المحاولة من نفس النقطة بأمان.
- الهجرات **إضافية** قدر الإمكان، ولا عملية هدمية إلا بموافقة مستقلة.

## استراتيجية اعتماد خط الأساس (P1-FIX-1 — مجسّ التوافق القوي)

قاعدة الإنتاج موجودة فعلًا — **ممنوع** كتابة هجرة تفترض قاعدة فارغة ثم تهدم أو
تعيد إنشاء الموجود. المسار:

| الحالة | السلوك |
|---|---|
| قاعدة **فارغة جديدة** | تُنفَّذ `0001` كاملًا (كل DDL فيه `IF NOT EXISTS`) ثم تُسجَّل. |
| قاعدة **قائمة من النظام الحالي** | **مجسّ توافق خط الأساس** (lib/baseline-probe.ts): معاملة تُتراجع دائمًا تنشئ مخططًا مؤقتًا فريدًا، تنفّذ فيه DDL 0001 حرفيًّا، ثم تستقرئ كتالوج PostgreSQL نفسه للمخططين **بنفس الاستعلامات ونفس الخادم** وتقارن. إن طابق: يُسجَّل `0001` بعلامة `adopted=TRUE` **دون إعادة تشغيل DDL خط الأساس على جداول `public` القائمة**. مجسّ التوافق نفسه ينشئ مخططًا مؤقتًا ويشغّل 0001 داخله ثم يتراجع؛ لذلك ليس «SELECT-only/zero-DDL» حرفيًا. |
| قاعدة غير فارغة **ولا تطابق** المخطط المعروف | `BASELINE_SCHEMA_MISMATCH` بقائمة الفروق الحقيقية، ولا يُسجَّل 0001 (fail closed). |

**ما يقارنه المجسّ (اتجاهًا واحدًا: المتوقَّع ⊆ الفعلي — الإضافات لا تكسر، الناقص/المغاير يكسر):**
- الجداول كاملة (55 جدولًا في 0001).
- الأعمدة: الوجود، النوع، الطول/الدقة، الإبطال (NOT NULL)، والقيمة الافتراضية حيث
  يعرّفها الأساس (بما فيها تسلسلات SERIAL مطبَّعة الأسماء).
- المفاتيح الأساسية، والمفاتيح الأجنبية بسلوك الحذف/التحديث، وقيود UNIQUE وCHECK.
- الفهارس بتعريفها الكامل بما فيها الفهارس الجزئية (شرط WHERE).
- الـtriggers الحرجة (الاسم/الجدول/التوقيت/الأحداث/الدالة).

الحتمية مضمونة بنيويًّا: الطرفان يُستقرآن من نفس الكتالوج بنفس نسخة الخادم داخل
نفس المعاملة — لا فرق عرض (rendering) ممكن. المخطط المؤقت يختفي بالتراجع فلا يبقى أثر على جداول `public`، لكن المجسّ ينفذ DDL مؤقتًا؛ لذلك لا يُستخدم كبديل عن preflight إنتاجي صارم بـSELECT فقط.

**فشل هجرة في المنتصف:** التراجع المعاملاتي يترك `schema_migrations` بلا صفٍّ لتلك
الهجرة — الحالة متسقة دائمًا، وإعادة `db:migrate` تُعيد المحاولة.

**بذور البيانات ليست هجرات:** حسابات الطاقم الافتراضية، دليل الخدمات، المخزون
المبدئي، مجموعة السيفالو المرجعية — كلها تبقى مسؤولية التطبيق عبر `ensureSchema`
(مع الانتباه أن `SKIP_SEED=true` لا يعني no-write كاملًا: توجد إصلاحات ومزامنة sequences قبل حارس البذر). لهذا **أُزيلت** عبارات
البذور/التصحيحات المضمّنة في نص `ensureSchema` الأصلي من ملف `0001` حين
استُخرج — وإلا اصطدمت الاستعادة بمفاتيح مكررة.

## قفل advisory للمهاجرين المتزامنين (P1-FIX-2)

`migrate()` يمسك `pg_advisory_lock` بمفتاح bigint ثابت مشتق حتميًّا من هوية
المشروع (SHA-256 لـ`aqlan-center-mini:schema-migrations:v1`، 48 بتًا) على **اتصال
مخصص واحد يبقى ممسكًا بالقفل طوال الrun**: قراءة الحالة → الاعتماد/التطبيق →
التحقق، ثم `pg_advisory_unlock` في `finally` دائمًا (وموت الاتصال يفكّ القفل
تلقائيًّا من الخادم).

التدفق:

```
connect (اتصال واحد مخصص)
→ pg_advisory_lock(مفتاح المشروع)
→ قراءة حالة الهجرات (بعد القفل — لا قبله)
→ اعتماد خط الأساس (بعد المجسّ القوي) أو تطبيقه
→ هجرات 0002+ بالترتيب داخل معاملات
→ تحقق نهائي
→ pg_advisory_unlock (finally)
→ release
```

النتيجة المُثبتة باختبار حقيقي (مهاجران متزامنان على PostgreSQL): الأول يمسك
ويطبّق، والثاني **ينتظر** ثم يقرأ الحالة محدَّثة فيرى up-to-date — وSQL الهجرة
يُنفَّذ مرة واحدة بالضبط. `ON CONFLICT DO NOTHING` وحده لم يكن ليكفي: هو يمنع
تكرار صف التسجيل، لا تنفيذ DDL الهجرة مرتين.

## القرارات المحاسبية في هجرات 0003–0005 (P1-FIX)

### 0003 — مفتاح الإعادة ببصمة الطلب + الردود الجزئية (P1-FIX-4/5)

- `idempotency_key` وحده ليس هو العملية: معه `idempotency_request_hash` —
  SHA-256 فوق الطلب الكانوني (الممثّل/المريض/الفاتورة/النوع/المبلغ/العملة/الأساس/
  سعر الصرف الفعلي/الطريقة/سند الأصل). نفس المفتاح بنفس البصمة ⇒ **replay** للسند
  نفسه؛ نفس المفتاح ببصمة مختلفة ⇒ `idempotency_conflict` (HTTP 409) — لا يُعاد
  سند عملية مختلفة أبدًا. الممثّل داخل البصمة (actor-scoped).
- **الردود الجزئية هي النموذج المعتمد** (قرار موثَّق): القيد الفريد الجزئي على
  `reversal_of_id` **أُزيل** — عدة ردود للسند نفسه مسموحة. الحارس: الأصل يجب أن
  يكون `kind='payment'` لنفس المريض، وبعملة الأصل نفسها (ردّ بعملة مختلفة مرفوض)،
  وبسعر صرف الأصل snapshot (المكافئ الأساسي يُحسب بسياق الأصل)، والمبلغ موجب،
  و**مجموع الردود ≤ مبلغ الأصل** — يُحسب داخل المعاملة مع `SELECT … FOR UPDATE`
  على صف الأصل فتتسلسل الردود المتزامنة.

### 0004 — سجل النسب بحسب وقت الحدث (P1-FIX-6)

- `effective_from` صار **TIMESTAMPTZ** (لا DATE): السريان لحظة كتابة، لا يومًا.
- السجل **append-only حقيقي**: لا `UNIQUE(category, effective_from)` ولا
  `ON CONFLICT DO UPDATE` — تغييران في اليوم نفسه صفّان والأحدث هو الساري.
- كتابة النسبة الحالية + سطر التاريخ في **معاملة واحدة** (`setMaterialRate`).
- **تقرير العمولة يحلّ النسبة لكل حدث تحصيل بترويخه** (وقت الدفعة نفسها) عبر
  إعادة تمثيل تغطية FIFO حدثًا حدثًا — لا النسبة السارية في نهاية مدى التقرير
  لكامل الفترة: حدث قبل تغيير النسبة يُحسب بنسبته القديمة، وحدث بعده بالجديدة،
  وتغيير النسبة لاحقًا لا يمسّهما. عند ثبات النسب تطابق النتيجة النموذج الكلي
  السابق تمامًا.

### 0005 — append-only كامل: UPDATE وDELETE (P1-FIX-3)

- حرّاس UPDATE كما كانت (الأعمدة المحاسبية).
- **حرّاس DELETE جديدة** على `payments` و`expenses` و`inventory_movements`:
  الأحداث المالية/المخزونية التاريخية لا تُحذف بDELETE عادي — من التطبيق أو من
  psql أو بتتالٍ. التصحيح أحداث صريحة: ردّ (payments)، **إبطال بقيد معاكس**
  (`voidExpense` — صف expenses سالب يشير للأصل عبر `reversal_of_id`)، حركة تسوية
  (inventory). حذف مريض له تاريخ مالي/مخزوني يُرفض مسبقًا برسالة واضحة
  (`has_financial_history`) — والحارس شبكة الأمان. أي purge قانوني/GDPR مستقبلًا:
  workflow منفصل مصرَّح ومدقَّق، ليس DELETE من النظام.

### فترة الانتقال المزدوجة (موثَّقة بوعي)

`ensureSchema()` لم يُحذف (تعليمات P1 صريحة) ولا يُقترب تقاعده قبل P2. خلال P1
يعمل المساران معًا: نفس تغييرات 0002–0005 مضافة إلى `ensureSchema` أيضًا، فالقاعدة
الجديدة من أي المسارين تتطابق، و`db:status` يتحقق. التقاعد الكامل لـ`ensureSchema`
قرار P2 بعد إثبات المسار في الإنتاج.

## الأوامر (CLI) — تصنيف بيئة الهدف (P1-FIX-8)

```bash
npm run db:migrate                 # dry-run: يعرض ما سيل فقط (الافتراضي الآمن)
npm run db:migrate -- --apply      # تطبيق (localhost فقط)
DATABASE_ENVIRONMENT=staging npm run db:migrate -- --apply --allow-remote
npm run db:status                  # تقرير حالة بلا أثر دائم؛ قد يشغّل DDL مؤقتًا متراجعًا عبر baseline probe
npm run db:verify                  # نفس الفحص — alias
```

**قواعد أمان CLI:**
- يطبع هوية الهدف (host/port/database/user) **بلا كلمات سر أبدًا**، مع تصنيف
  بيئته وأسبابه.
- الافتراضي dry-run؛ التنفيذ يتطلب `--apply`.
- **التصنيف على الهدف لا على جهاز التشغيل** (`lib/db-target.ts`):
  `DATABASE_ENVIRONMENT=test|development|staging|production` الصريح هو المصدر
  الأول؛ بدونه: المضيف المحلي ⇒ development، والبعيد داخل عملية Railway ⇒
  production، وما عدا ذلك ⇒ **unknown-remote**.
- `production` أو `unknown-remote` ⇒ **رفض بنيوي ل`--apply` و`restore:full` لا
  يتجاوزه علم في P1** — لا `--allow-remote` ولا `NODE_ENV=development` في الجهاز
  يفتحان قاعدة إنتاج. القراءة الآمنة (status/dry-run) مسموحة.
- قاعدة بعيدة مصنَّفة (staging/test) تتطلب `--allow-remote` إضافية.
- يرفض `USE_LOCAL_DB=true` (PGlite) — **لم يُنفَّذ أي أمر ضد الإنتاج في P1**.

## كشف الانحراف (P1.2 + P1-FIX-1 — db:status / db:verify)

التقرير يعرض، ويخرج بـ`exit 0` فقط إذا كان كل شيء متسقًا:

1. **الهجرات المطبَّقة** — نسخة، اسم، بصمة، وقت، وطريقة (تنفيذ أم اعتماد).
2. **الهجرات الناقصة** (pending).
3. **بصمات مخالفة** — ملف عُدِّل بعد التطبيق.
4. **صفوف مجهولة** (unknown future migration) — القاعدة هُجِّرت بإصدار كود أحدث.
5. **انحراف حرج** — جدول/عمود أساسي مفقود رغم تسجيل هجرته.
6. **مجسّ خط الأساس** (لقاعدة قائمة بلا تسجيل): نتيجة الفرق الحقيقي — جداول/
   أعمدة/أنواع/قيود/فهارس/triggers — مع بصمتي المتوقَّع والفعلي، أو قائمة الفروق
   نصًّا عند عدم المطابقة.

الـ**fail closed** مقصود: التطبيق لا «يصلح» اختلافًا مجهولًا تلقائيًا — القرار
البشري إلزامي، ولا يترك الأمر تغييرًا دائمًا في مسار الفحص؛ لكنه ليس SELECT-only حرفيًا عند تشغيل baseline probe.

## اختبارات الإثبات

`__tests__/migrations.test.ts` (PGlite — 14 اختبارًا): قاعدة فارغة ⇒ كل الهجرات؛
قاعدة قائمة ⇒ اعتماد بلا فقد؛ تشغيل ثانٍ ⇒ no-op؛ هجرة تفشل في المنتصف ⇒ تراجع
كامل وإعادة محاولة تنجح؛ بصمة مخالفة ⇒ مكتشفة وموقفة؛ صف مجهول ⇒ مُبلَّغ؛
انحراف حرج ⇒ مغلق؛ **انحرافات دقيقة (عمود محذوف/نوع مختلف/فهرس محذوف) ⇒
BASELINE_SCHEMA_MISMATCH ولا تسجيل**؛ dry-run لا يكتب شيئًا؛ أسماء غير صالحة
تُتجاهل؛ الترتيب حتمي.

`__tests__/postgres/` (PostgreSQL حقيقي): مجسّ التوافق على قاعدة حقيقية
(baseline-adoption — 10 اختبارات: اعتماد سليم + 7 حالات انحراف DENY + عرض الفروق)،
المهاجرون المتزامنون بقفل advisory (migration-advisory-lock — 4 اختبارات بينها
«SQL ينفَّذ مرة واحدة» وفكّ القفل بعد الفشل)، حرّاس DELETE (append-only-delete —
6 اختبارات)، الردود الجزئية المتزامنة (payment-concurrency — 9)، وتدريب
الاستعادة الكامل (restore-drill — 8).

## حدود معروفة (صراحة كاملة)

- لم يُطبَّق النظام على قاعدة الإنتاج بعد — أول تشغيل تشغيلي سيكون قرار P2.
- `ensureSchema` ما زال يركض عند أول طلب لكل عملية (بارد) — إبطاء أول طلب
  يُعالَج في P2 بتقاعد المسار القديم.
- أداة كتابة الهجرات يدوية (اكتب الملف بنفسك) — لا توليد آلي؛ هذا مقبول
  بمعدّل تغيّر المخطط الحالي وموثَّق.
- مجسّ خط الأساس يقارن الاتجاه الحرج فقط (المتوقَّع ⊆ الفعلي) — الكائنات
  الإضافية في القاعدة القائمة لا تُبلَّغ كفروق لأنها لا تكسر التشغيل/الهجرات.


## إضافة هجرة جديدة — القائمة الكاملة (0012 وما بعدها)

منذ 0012 تتبع كل هجرة النمط نفسه: المخطط يُعرَّف **مرة واحدة** ثابتًا نصيًّا في
TypeScript، ويُطبَّق من المسارين (الهجرة و`ensureSchema`) بالنص نفسه حرفيًّا.
الخطوات بالترتيب — نسيان أيٍّ منها يُسقط CI:

1. `lib/<الميزة>-schema.ts` يصدّر ثابتًا (مثل `EXPENSE_ATTACHMENTS_SQL`) — DDL
   إضافي فقط و`IF NOT EXISTS` حيث أمكن. قيد CHECK على جدولٍ فيه بيانات قديمة
   يُضاف `NOT VALID` حتى لا يفشل الإقلاع على صفٍّ قديم.
2. `migrations/NNNN_<الاسم>.sql`: أسطر تعليق `--` في الأعلى، ثم نصٌّ **مطابق بايتًا
   ببايت** للثابت.
3. `lib/db.ts` ← `ensureSchema()`: `await getPool().query(<الثابت>)` بعد آخر خطوةٍ مماثلة.
4. اختبار وحدة `__tests__/<الميزة>-schema.test.ts` يثبت تطابق جسم الملف مع الثابت.
5. `scripts/verify-schema-ownership.ts`: ارفع `Array.from({ length: N })` إلى رقم الهجرة الجديدة.
6. `__tests__/postgres/schema-ownership.test.ts`: أضف الإصدار إلى القائمة، وارفع طول
   السجل، وعدد الجداول إن أضفت جدولًا.
7. أعد توليد عقد المخطط على PostgreSQL 18: `npm run schema:contract`، والتزم
   `schema/current-schema-contract.pg18.json` مع التغيير.
8. شغّل `npm run verify:full` محليًّا على `docker compose up -d pg18` قبل فتح الطلب.

لا تُعدَّل هجرةٌ دُمجت أبدًا — التصحيح هجرة جديدة برقمٍ تالٍ.

## بوابة توصيف ملكية المخطط (تحضير TD-01A)

`npm run schema:ownership:verify` يبني مسارين مستقلين على PostgreSQL 18 محلي مؤقت:
سلسلة الهجرات كاملةً (0001 حتى آخر هجرة في `migrations/`) و`ensureSchema()`. يقارن الكتالوج تفصيليًا في الاتجاهين،
ويفصل `schema_migrations` عن مخطط التطبيق، ويرفع أثرًا sanitized في CI.
هذه البوابة تحضير فقط: `TD08A_COMPLETE=NO` و`TD01A_COMPLETE=NO` و
`PRODUCTION_WRITES_ALLOWED=NO`. لا اتصال staging/Production ولا adoption.


## Strict read-only preflight (`db:preflight`)

For TD-REG-001 evidence collection, use `npm run db:preflight` with an explicitly
provided `DATABASE_URL`; remote targets additionally require `DATABASE_ENVIRONMENT`.
First verify connection provenance from the running web service, not merely a
project/database service name. MINI’s existing `databaseUrlForProject` resolver
rewrites Railway’s raw default database to `aqlan_center_mini_v2`; this CLI reuses
that exact resolver and rejects a different Railway project. When running outside
Railway against Production, supply the verified effective database URI (the
Production guard rejects the old default database). A database name alone still
does not establish the host/service binding; never infer app adoption from another
service’s catalog. No credentials belong in the resulting artifact.
The command deliberately does not load `.env` files. Keep URLs/credentials in the
process environment, never in reports or committed files. The supported database
major is PostgreSQL 18. `--help` requires no connection.

This extends the existing `lib/schema-preflight.ts` owner and reuses the catalog
projector. A dedicated connection starts `REPEATABLE READ READ ONLY`, verifies the
server-enforced mode, pins catalog search path, and applies connection 5s, statement 5s,
lock 1s, idle-transaction 10s and whole-transaction 30s limits. A client watchdog
bounds connect/inspection to 40s even if the network stops responding. Cleanup
has a separate 2s limit and force-closes only its dedicated socket if needed.
No success JSON is published before cleanup completes. It performs no
application-row or sequence-value reads, DDL/DML, advisory locking, runtime
initialization, baseline probe, migration execution, adoption or repair.

JSON contains catalog section counts/hashes and registry existence, pending/unknown
versions and checksum/name mismatches. Registry relation/column/row shape must be
valid; inaccessible or malformed evidence fails closed with no partial report.
Connection identities, credentials, SQL bodies and raw server errors are omitted.
`exit 0` means evidence collection completed, even for an absent registry or recorded
mismatch; inspect `registry.matchesFiles`. `exit 1` means incomplete/failed collection.
Stable validation codes (for example `PG_VERSION_UNSUPPORTED`, `REGISTRY_ROWS_INVALID`)
and PostgreSQL SQLSTATEs identify the failure without raw server text.
Both `schemaEquivalence: NOT_ASSESSED` and `adoptionAssessment: NOT_PERFORMED` remain
explicit even when every checksum matches. Hashes alone are not adoption proof.

The existing `db:status` / `db:verify` path can run rollback-scoped baseline DDL on an
unregistered nonempty database. It is not a substitute for this strict preflight.
No Production connection is part of the test suite or command installation. Live
adoption, runtime-DDL retirement and seeds remain separately governed work in the
[canonical roadmap matrix](MASTER_ROADMAP_GAP_MATRIX.md).

### Packaged operator command

The source command above uses build/development tooling. Production images package
the same command explicitly, including its JavaScript PostgreSQL driver and exact
immutable migration assets. `npm run build:preflight` creates `.preflight/`; Docker
copies it to `/app/preflight`. Building uses the locked development dependencies
installed by `npm ci` (tsx and esbuild). The delivered artifact needs Node 22, with
no TypeScript runner or runtime `node_modules` install. Build/smoke steps do not
execute migrations or connect to a database. Build environment values are
not substituted into the bundle; CI checks a synthetic secret canary and copied SQL
checksums. The manifest records bundle/notices hashes, the exact migration inventory and
version/license provenance for every bundled dependency. Third-party notices are
included. Before loading the database driver, the packaged entry validates that
manifest and rejects missing, changed or extra migration files, a damaged bundle,
or missing notices. This detects incomplete/corrupt packaging relative to its
emitted inventory; it is not cryptographic attestation of a malicious build.
Native-driver environment overrides are explicitly rejected with a redacted error;
the native dependency is not loaded from any ambient runtime path.

For a connection-free smoke check inside an authorized service executor:

```sh
node /app/preflight/runner/run.mjs --help
```

After separately verifying that executor is the actual MINI web service with its
existing connection environment, an authorized metadata-only run is:

```sh
DATABASE_ENVIRONMENT=production node /app/preflight/runner/run.mjs
```

This sets a classification for that process only. It does not alter service
settings, credentials, startup, health checks, or schema. The existing project and
logical-database guard still applies. Do not paste a connection URI into commands,
logs or reports, and do not use a similarly named default database as evidence.
Packaging does not itself authorize or perform a live run; if no verified service
execution path is available, actual MINI catalog/registry evidence remains pending.

The normal image command remains `node server.js`; preflight is never automatic
startup work. The packaged workflow is exercised against isolated PostgreSQL 18,
from a directory outside the repository, with no developer dependency fallback.

### Optional bounded fingerprint drilldown

`--fingerprint-drilldown` is the only additional inspection flag, supported by
both the source CLI and packaged runner. It adds evidence for **columns,
constraints and internalTriggers only**, from the exact same enforced read-only
snapshot and canonical projector. No extra database query, normalization,
initialization, seed, migration executor or adoption path is added. All default
report fields and all eleven aggregate hashes remain unchanged when omitted.
Write flags and combined/duplicate flags are rejected. The only detail selector is
`--fingerprint-drilldown=SECTION:BUCKET`, where SECTION is one of the three names
and BUCKET is exactly two lowercase hex digits from `00` through `3f`.

The optional report includes exact numeric `server_version_num` (for example
180004), domain-separated identity/entry/property SHA-256 fingerprints, and the
disclosure-policy digest. CLI provenance records exact source-file and migration
inventory hashes. Packaged runs also record the verified bundle and manifest
hashes; source runs explicitly return null for those two packaged identities.
Artifact manifest v2 binds the source-file inventory, including the disclosure
policy, to constants embedded in its integrity-checked bundle. This is
reproducible inventory evidence, not signed build/deployment attestation.

Disclosure is deliberately asymmetric:

- Identities must match the committed source-known allowlist, including key,
  table and name. Unknown identities contribute **counts only**, never their
  names, identity hashes, value hashes or per-object records
- Only explicitly classified structural numeric/boolean properties or
  source-known textual values may receive fingerprints. Unknown SQL, defaults,
  identifiers or other text produce `WITHHELD`; no hash of that property is
  emitted, and the complete entry hash is null. Unexpected property/wrapper
  fields are count-only and likewise suppress the entry hash; missing fixed
  properties are marked `MISSING`
- Source-known identity and property values are not encryption secrets.
  SHA-256 is **not encryption**; low-entropy values can be inferred by dictionary
  comparison. The unchanged pre-existing aggregate hashes retain their existing
  evidence/privacy boundary, including when detailed evidence is withheld
- Arrays preserve duplicate multiplicity. Constraint renames and ordinal
  history remain differences; generated internal-trigger OID names are treated
  only by the existing projector. No new normalization or expansion of the
  sixteen open-convergence findings is performed

The internal optional projection refuses over 5,000 entries in any selected
section or over 4 MiB of compact filtered evidence. The operator CLI never emits
that full multi-megabyte projection. `--fingerprint-drilldown` emits a compact
64-bucket count/digest summary per section. An identity's first hash byte modulo
64 selects its bucket; bucket arrays retain multiplicity and contain only
already-filtered evidence. Unknown identities stay in global count-only totals.
A detail selector emits one bucket, its count/digest and complete filtered
entries, plus global count/withholding totals. Every response retains the full
original aggregate catalog and provenance/version evidence.

Optional CLI stdout is one complete JSON line, with a hard **48 KiB including
newline** limit. An oversized bucket fails closed with
`FINGERPRINT_RESPONSE_LIMIT`; it is never silently truncated. Current isolated
runtime evidence has 26 entries in its largest column bucket and 24 in its
largest constraint bucket (about 35 KiB of detail before provenance); full
three-section raw detail was 3.8 MB/50,570 lines and must not be pasted through
Console scrollback. Hashes can validate a fully captured JSON response; they
cannot prove that a terminal captured a missing/truncated response. Future
oversized buckets need a separately reviewed narrower capture route.
Failure gives no partial success report.
It contains no application rows, mutable sequence state, connection identity,
role identity, credential, raw SQL definition or raw default expression.
Withheld evidence is not evidence of equivalence or a known harmless difference.

`schema/preflight-disclosure.pg18.json` was generated against isolated PostgreSQL
18.4 from the numbered and runtime source schemas at the tree of main
`250aa99c07fed6575d3560c674e62222fb2b316c`. Reproduce a **review candidate** with
`node --import tsx scripts/generate-preflight-disclosure.ts` under the existing
ownership harness's clean test environment and loopback-only `aqlan_p1_test`
target. This offline-only script creates/drops generated disposable databases
from `template0` through the existing guarded harness and rejects a nonempty
initial public/user catalog or event triggers before either builder runs. A
private synthetic `template1` canary must not affect generated policy. Other
harness callers retain their existing template choice; it is not shipped in the operator bundle.
It never expands policy from live catalog content. Review source changes before
committing any regenerated policy; do not add Production unknowns automatically.
CI regenerates the policy from fresh source schemas and checks exact equality.

Invoice continuation, 2026-10-14: regenerated the disclosure candidate on disposable
PG18.6 from the reviewed 0059–0061 source additions. The two removed/replaced legacy
constraint fingerprints follow 0060's explicit amount/opening constraint replacements;
the remaining differences describe the new debt, historical-document and invoice-correction
objects. No operator database was queried. Exact regeneration and the private template1
canary tests passed; the equality and disclosure guards remain unchanged.

Each selector invocation has its own read-only snapshot. Combine captures only
when **all eleven aggregate hashes/counts, registry evidence, source/projector/
policy/bundle provenance and exact server version match** across every response.
A change invalidates cross-capture attribution; restart the comparison rather
than guessing or merging inconsistent snapshots. Node/ICU versions are recorded
for reproduction. Map identities locally by `fingerprintIdentity`
against those same source catalogs. A missing known identity plus withheld counts
may indicate a rename; it does not identify or authorize disclosure of the new
name. Property hashes localize reviewed structural differences; `WITHHELD`
localizes only the affected known object/property and requires a separately
reviewed next step. Neither outcome permits adoption or runtime-DDL retirement.
This implementation and its tests perform **no Production drilldown execution**.

### 0063_invoice_currency_reclassification.sql

إعادة تصنيف تسوية فاتورة من YER إلى SAR بسجل غير نقدي وإثبات مستقل لكل سند.
لا يغيّر النقد أو أرقام السندات أو مبالغها أو أسعار صرفها. يُسجّل العقد في
مسار التهيئة المضاف تحت قفل الترحيلات نفسه. لا يتطلب HR 0062. ترحيل محلي قيد
التحقق؛ لم يُطبّق على قاعدة حية. استعادة البيانات تُدرج السندات أولًا، ثم وثيقة
إعادة التصنيف وأحداثها، وتتحقق من اكتمال التغطية عند الالتزام.

### 0064_approved_agreement_principal.sql

Explicit full financial approval of a treatment agreement. Adds immutable source
and terms records and guards against duplicate principal and silent changes to
approved sources. No automatic historical posting or backfill. Clinical consent
alone creates no approval record.0062 remains reserved for HR. Runtime/CLI use
identical SQL/checksum. See [design and limits](review/approved-agreement-principal/design.md).

### 0065_inventory_purchase_receipts.sql

Durable retry outcomes for the existing inventory purchase command. Adds only
`inventory_purchase_receipts`: a globally unique request key, authenticated actor,
versioned request digest, and an allowlisted immutable committed result or terminal
business rejection. A committed outcome references exactly one stock movement;
stock, optional supplier payable, mandatory audit and outcome share one transaction.
No raw request body, historical backfill, expiry or key cleanup is introduced.

Numbered and existing checksum-checked runtime registration use identical SQL.
The Production/unknown-remote migration CLI `--apply` guard is unchanged. Release
verification requires the packaged strict read-only preflight to confirm 0065 is
registered without name/checksum mismatch; health alone is not migration proof.
Historical registry differences must remain separately disclosed.

Preserve this table and all outcome keys on rollback. New versioned purchase
envelopes fail closed on older code; never downgrade uncertain retries to unkeyed
writes. Demo reset refuses before backup when any committed or rejected outcome
exists. Only a genuinely empty table may join the existing reset truncation under
the reviewed serialization/table locks and an empty-table trigger recheck; receipts
are not an unconditional wipe target. See [protocol and release limits](INVENTORY_PURCHASE_RETRY.md).

### 0066_agreement_delta_amendments.sql

Append-only agreement price-increase event and difference-only invoice lineage. A logical collection can allocate across the original source and difference invoices with an immutable group receipt. Existing invoices, receipts and historical records are not revised. Production rollout is blocked until the precise PG18, HTTP, chronology, statement, checkout and migration parity checks pass; neither this migration listing nor CI alone authorizes a production deploy.


### 0067_patient_appointment_history_index.sql

Adds only the nonunique B-tree `appointments_patient_history_idx` on
`appointments (patient_id, scheduled_date, scheduled_time, id)` for patient-scoped
keyset reads. Numbered and checksum-checked runtime registration use identical
SQL. There are no table, row, financial-write, reader or reset-ownership changes.
0066 and 0068 remain owned by the independent finance work in PR #408;
this integration composes their unchanged SQL with 0067. Both application orders
must preserve catalog, registry and rows; re-run that proof if migration bytes change.

This is ordinary transactional `CREATE INDEX`, not `CONCURRENTLY`: writes can
wait during the build, existing writers can delay it, and application readiness
waits for migration completion. Review actual database size, traffic, storage,
lock/statement limits and a maintenance window before deployment. Keep the
Production/unknown-remote CLI apply prohibition and all existing safeguards.
The synthetic benchmark demonstrates reduced read work, not a reader correctness
fix, a universal scan bound or a Production latency/zero-downtime promise. See
[measurement, migration-order proof and deployment limits](../PATIENT_APPOINTMENT_HISTORY_INDEX.md).

### 0068_collection_attempt_retirements.sql

Durable proof for a collection attempt key. `POST /api/payments/attempts/retire` records a key only when no receipt (`payments.idempotency_key`) and no split collection group carries it; afterwards no receipt or group may use that key. The retirement insert and every keyed receipt/group insert take the same per-key transaction advisory lock, so a send still in flight is waited for and reported as `committed`. Each row binds the proof to the attempt's patient, operation (`payment`/`installment`), SHA-256 of the exact saved request body and the user who sent it; only that user's live money session may retire it, and a repeat must present the identical attempt. Rows are permanent history: no update or delete, no patient cascade (patient delete and merge treat them as financial footprint), and TRUNCATE only of an empty table. A factory reset refuses before backup or deletion while any row exists (`protected-collection-attempt-history`), because a reset restarts identities while sessions survive. Validation only: no rows are generated, so a backup replay passes. Reserved on #408 before use; `0067` belongs to the nonfinancial appointment index (#417). Neither this listing nor CI authorizes a production deploy.

### 0069_unpaid_currency_transitions.sql

Currency correction of an **unpaid** invoice lineage in any of the six YER/SAR/USD directions, through the existing correction path and the existing 0063 transition document. A direction other than YER → SAR is accepted only while no receipt has ever referenced the lineage (row lock on the lineage invoices, then a receipt check), and never carries receipt events; a second currency change on a lineage stays refused. Target amounts are the replacement's explicit lines — never an exchange rate. Validation only, so a backup replay passes (proved by a SAR → USD restore round trip). This replaces the #392 candidate design, whose claim trigger issued the target invoice on INSERT and made any database holding one such correction unrestorable. Neither this listing nor CI authorizes a production deploy.

### 0078_agreement_reconciliation.sql

Registers the append-only classic-agreement reconciliation header, exact source
invoice membership and permanent rejected-attempt identities. Adoption records
agreed principal minus already billed principal (not minus payments); only a
positive unbilled remainder creates a difference invoice. A zero remainder
records adoption without a zero-value invoice. Existing invoices, payments,
cash movements and historical commissions are not rewritten or backfilled.

Numbered and checksum-checked runtime registration use identical SQL. The
historical proposal comments in the SQL are retained to preserve the reviewed
checksum; registration is now supplied by the migration registry. Intermediate
reserved numbers are not introduced by this standalone change. Membership and
immutable-history guards preserve source ownership and operation identities.
Backup/restore and empty-reset ownership include all three tables; a reset must
refuse when reconciliation or rejection history exists, rather than erase it.

Require exact-head PostgreSQL, schema/ownership, populated SQL/full-archive
restore, HTTP/browser retry and Staging acceptance evidence before release.
Neither this listing nor passing unit tests alone authorizes Production rollout.

### 0087_agreement_reminder_metadata.sql

Additive replacement of the reconciliation terms guard permits only
`plan_installments.last_reminder_at` to change on reconciled installments.
Whole-row JSON equality excluding that field keeps all other current and future
columns immutable; INSERT/DELETE and invoice-item guards remain unchanged.
Published 0078 bytes and its registry checksum are preserved. Numbered and
runtime 0087 SQL are identical and checksum checked. Reminder timestamps and
mandatory audit rows commit together in one transaction, including bulk requests.

An application rollback does not undo this migration: old 480 startup preserves
the new guard, but its old preflight manifest reports 0087 as unknown. Do not
delete registry history to hide that mismatch. Exact-head CI and Staging
acceptance remain required before Production rollout.


### 0089_lab_shade_specification.sql

Adds nullable, versioned `lab_orders.shade_specification` JSONB for explicit
per-tooth cervical, body and incisal/occlusal shade selections. The immutable
validator and CHECK constraint accept only valid FDI identities and the reviewed
VITA classical / 3D-MASTER guide-code pairs, reject duplicate teeth and unknown
keys, and preserve SQL NULL for orders without structured shade instructions.

Existing global shade strings and tooth roles are not rewritten, inferred or
backfilled. Numbered and checksum-checked runtime SQL use identical bytes.
Migration 0088 remains separately reserved; this change does not fill that gap.
Application shade edits commit their audit record in the same transaction and
use the previously observed specification to reject stale writes. Rollback of
application code must not delete the new column or migration registry history.
Exact-head CI and Staging verification remain required before Production rollout.

### 0140 — Orthodontic clinical workspaces

`0140_ortho_clinical_workspaces.sql` adds case-scoped orthodontic workspaces, their immutable revision history, and the optional parent-document reference. The numbered runner and runtime register the same SQL bytes. The previous staging application can run against the additive schema while the new tables and revision records remain available for recovery.

### 0145 — Preserve the category of invoiced services

`0145_invoiced_service_category_guard.sql` prevents changing a service's category after an invoice item references it. The database enforces the restriction for both the candidate and the previous staging application. Services without invoice items can still change category. To use a different category for future work, create a separate catalog service. The numbered runner and runtime register the same SQL bytes.

### 0146 — Reversible presentation on the original photo record

`0146_document_photo_appearance.sql` adds nullable `patient_documents.presentation_state` JSONB. The numbered and runtime runners use the same SQL bytes. It makes no changes to existing rows, file contents, storage keys, dimensions, diagnostic input, or numbering. Older application versions can still read original files; an application rollback must preserve the column and migration registry. Resetting the display keeps the original bytes and records the change separately in audit.

### 0147 — Durable doctor permission revocation evidence

`0147_doctor_revocation_evidence.sql` adds the append-only tables
`doctor_revocation_evidence` and `doctor_revocation_receipts`. The numbered
runner and runtime register identical SQL. Existing accounts and grants are
unchanged. Clinic reset preserves both tables along with the audit log.

Stop admission and drain old readers, writers and workers before cutover.
Review unlinked doctor accounts before startup. Freeze permission changes
during migration and verify the registered checksum, both immutable triggers
and outstanding receipts before reopening. Recovery delivers audit events in
account order without repeating the permission changes. During rollback keep
0147, its registry entry, grants, evidence and receipts intact. Keep incompatible
writers offline. After an orthodontic restriction has been used, only a release
that enforces those restrictions may serve reads, even after recovery.

### 0148 — Durable staff permission revocation evidence

`0148_staff_revocation_evidence.sql` adds the append-only tables
`staff_revocation_evidence` and `staff_revocation_receipts` covering every
delegable permission across all six roles (`reception`, `doctor`, `assistant`,
`cashier`, `accountant`, `admin`). The numbered runner and runtime register
identical SQL. Existing accounts and grants are unchanged. Clinic reset
preserves both tables along with `audit_log`.

During an audit-sink outage (`55P03` / `42P01` / `PDA01`), pure revocations
from the verified owner panel persist durable append-only evidence and deliver
audit entries on recovery without re-applying permission writes, while any grant
or mixed grant/revocation fails closed with HTTP 503.

#### Restore, Upgrade & Rollback Path

- **Restore contract:** Both `scripts/restore.mjs` (SQL) and `stagedRestore`
  (full archive) strip historical `schema_migrations` lines via
  `prepareBackupSql()` so schema ownership stays on the target database's
  runtime-owned registry (`0148`). Application data — including
  `users.permissions`, `staff_revocation_evidence`, `staff_revocation_receipts`,
  and the append-only triggers — is restored intact. Pending evidence rows
  drain idempotently once on recovery without replaying already-receipted rows.
- **Upgrade from `0147` → `0148`:** Purely additive. Never alters existing
  `users.permissions` rows, never re-grants previously revoked flags, and never
  auto-grants opt-in flags to legacy `NULL` accounts.
- **Rollback:** Rolling application code back to `2d130fefe` leaves
  `users.permissions`, `0148`'s registry entry, evidence, and receipts intact;
  dropping `staff_revocation_evidence` or `staff_revocation_receipts` is
  **forbidden** whenever any rows exist. Pre-use teardown is permitted only on
  an unused isolated database with zero rows after verifying no undelivered
  revocations remain.

### `0149_prescription_doctor_snapshot.sql` — Prescription prescribing doctor snapshot (`prescribing_doctor_name`)

Purely additive column on `prescriptions` (`ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS prescribing_doctor_name TEXT;`). Captures the immutable active doctor name snapshot at issuance time without altering existing rows.

### `0150_radiology_requests.sql` — Radiology requests (`radiology_requests`)

Purely additive table storing patient radiology orders (`patient_id`, `doctor_party_id`, `doctor_name`, `center_name`, `requested_study`, `created_by`, `created_at`, `request_key` with idempotent uniqueness per `(patient_id, created_by, request_key)`).

### Coordinated Review Pack (`0151`–`0161`)

All migrations below are additive, idempotent (safe after `stage-recovery` `0074`/`0079`/`0081`/`0082`), and registered byte-for-byte in `ensureSchema()`. `0148`, `0149`, and `0150` remain unmodified. Inventory supplier-finance/returns/advances DDL proposals remain isolated under `docs/proposals/parity-migrations/` until base procurement (`0083`/`0084`) numbering is approved.

| Version | File | Feature | Dependency | SHA-256 |
| --- | --- | --- | --- | --- |
| `0151` | `0151_invoice_advance_allocations.sql` | Transactional advance allocation (non-cash append-only link) | `0005`, `0061` | `38ab1e8a2b01b38ce2bad375aa833932f287fd060bfb3aa5d28f93389b1b8966` |
| `0152` | `0152_invoice_archive.sql` | Invoice archive/restore immutable events & rejections (F2) | `0001` (idempotent over `stage-recovery/0081`) | `3b21ba95cbf250c5ad4e98b43f26f8db2b743332eb0a63cf73a85716f64de369` |
| `0153` | `0153_invoice_service_additions.sql` | Separate-document invoice add-service evidence & rejections (F3) | `0001` (idempotent over `stage-recovery/0082`) | `27b35fe9d6780e181e55429e8510d97e5d4109de14a60cf035fb9aa0e265b352` |
| `0154` | `0154_insurance_billing.sql` | Insurance companies, approvals, append-only payments (F4a) | `0001` | `c79563bbe026cd54284f368445d5dacb7bee8908af8bb8a180bf9df33c779bf9` |
| `0155` | `0155_insurance_company_settings.sql` | Insurance coverage rules & GL mapping (F4b) | `0154` | `dccfc3a80ad19e4545f4795157067073c1075a91006cb5436d011a2cd2a1126d` |
| `0156` | `0156_lab_work_intents.sql` | Explicit lab work identities & deferred graph (L1a) | `0061` (idempotent over `stage-recovery/0074`) | `84c3f438a9099927129f10fd110e450059f28ba555ea6195da0039d022cf909d` |
| `0157` | `0157_lab_dispatch_and_units.sql` | `multi_crown` & revocable dispatch task grants (L1b) | `0156`, `0046` | `b15da758cbaa5fd0a98f47a3b54c94f31ba8d653b50d3680e86c3518fd408980` |
| `0158` | `0158_lab_operations_custody_and_agreements.sql` | 8-step custody + 9th doctor close, exceptions, drawer audits, agreements (L2–L6) | `0001` | `39d6b2a8d61ac7701504322f86310800bb60d9b8566009de243191bc02076227` |
| `0159` | `0159_ortho_followup_coverage.sql` | Routine ortho follow-up coverage revisions & signed proof (O1) | `0051` (idempotent over `stage-recovery/0079`) | `a394b876938d272b2410c608f4169a9b156affeaa735c6928d0a8652f161622a` |
| `0160` | `0160_ortho_adjustment_photos.sql` | Adjustment multi-photo album & lock/reopen governance (O2–O3) | `0051` | `c2998ee23867f9dc174f602a92cb1ec9123e43eb320abd9fb07f6b1a78d56be9` |
| `0161` | `0161_hr_staff_lifecycle_and_suspension.sql` | Security login suspensions & HR service terminations tables (H2) | `0045` | `50c2e72a6056336db538015cc8d110bb81fad57ca0b48f0dd28bdc8e60a9e4d3` |

- **Rollback plan:** Before upgrading Staging/Production, take a full verified backup. Rolling back application code leaves additive tables and `schema_migrations` entries intact; **never** drop history tables or delete rows from append-only tables (`invoice_advance_allocations`, `invoice_archive_events`, `invoice_service_additions`, `lab_custody_handoffs`, `ortho_followup_coverage_revisions`). Full schema rollback is performed only by restoring the pre-upgrade backup onto an isolated database.

### Inventory & Suppliers Parity Pack (`0162`–`0166`)

All migrations below are additive, idempotent, pure LF, and registered byte-for-byte in `ensureSchema()` via `lib/inventory-parity-schemas.ts`. Migrations `0148`–`0161` remain unmodified. Classic's `0086_inventory_command_lifecycle.sql` (`Canonical*` command lifecycle tables) is intentionally **not** ported because Mini keeps its own session and `inventory_operations` idempotency boundary. Runtime access remains gated behind `INVENTORY_INTEGRATION_ENABLED=true`.

| Version | File | Feature | Dependency | SHA-256 |
| --- | --- | --- | --- | --- |
| `0162` | `0162_inventory_procurement.sql` | Inventory locations, unit versions, approval policies, purchase requests/orders, receipts, lots, quarantine, allocations, supplier invoices, operations (19 tables, I0–I1) | `0001`, `0017` | `a9b419bdec9f3d70c3967c205cebb3bb8cd2d3d3f4c372708794a2898561d2b2` |
| `0163` | `0163_inventory_custody.sql` | Custody transfers, acknowledgements, waste approvals, usage events, stocktakes, package closures, annual settlements & objections (10 tables, I1) | `0162` | `967ee4ae1e6d1cdaaa7227336c34f3a4e21c98c06326461a762b7f4fb698fce9` |
| `0164` | `0164_inventory_supplier_finance.sql` | Supplier invoice finance roots, revisions, postings, cancellations, number claims, views & source guards (5 tables, I2) | `0162` | `ead98592f19e90f55a542419958722a26815fce24e8a4627d5ca4dd029553471` |
| `0165` | `0165_supplier_partial_returns.sql` | Append-only supplier partial returns / credit notes & updated adjustment source guard (1 table, I2) | `0162`, `0164` | `22d096fc426c0ed98af9333fd7ed2e1df27a41cda06f62a272863d910df03298` |
| `0166` | `0166_supplier_advances_and_opening_import.sql` | Supplier PO advances/settlements & historical opening balance import batches/rows (4 tables, I3) | `0162`, `0164` | `3c84d587cf01fdbe87980f728668d4e9a985f92db0c534cc2c4ac7de074bbec7` |

- **Rollback plan:** Take a full verified backup before upgrading. Rolling back application code leaves additive inventory tables and `schema_migrations` intact; **never** drop or truncate non-empty append-only history tables (`ProtectedInventoryHistoryError` enforces this during reset). Full schema rollback is performed only by restoring the pre-upgrade backup onto an isolated database.

### Final Classic Parity Pack (`0167`–`0170`)

All migrations below are additive, idempotent, pure LF, and registered byte-for-byte in `ensureSchema()`. Migrations `0148`–`0166` remain untouched. Classic's `0107` full staff-cutover login replacement and `0086`/`0103`/`0104` Classic-specific tables are intentionally **not** ported; Mini uses its own verified owner-proof authority (`lib/owner-proof-runtime.ts`), native numbering authority (`patient_number_writer` + `0065`/`0066`), and `inventory_operations` idempotency table.

| Version | File | Feature | Dependency | SHA-256 |
| --- | --- | --- | --- | --- |
| `0167` | `0167_ortho_privacy_permissions.sql` | Narrowing-only ortho privacy rules, bounded owner delegations, and append-only audit log (3 tables, Classic `0095`) | `0001` | `5ca85419ecc469aabaecf2eb2f29865ff76d9c85c6db4bf106e7665c50bb03da` |
| `0168` | `0168_ortho_advanced_workspace.sql` | Optimistic-concurrency ortho workspace versions, diagnosis/plan approvals, dual-clinician ceph review, `educational_photo_consent` (default `false`), and strictly local deterministic AI usage log (2 tables, Classic `0097`) | `0001`, `0051` | `aab6be9ba6beb15acb4346ee20fa4bb676efc57a0ac828a7fa6b8644319cee42` |
| `0169` | `0169_owner_clinician_binding.sql` | Append-only verified owner-as-clinician binding & unbind audit ledger (`owner_clinician_binding_runs`, 1 table) | `0001`, `0045` | `4b862c5ed48ad47a15e5f0ce94fc3e8c0f8db1277769158ad30d660622deb902` |
| `0170` | `0170_staff_revocation_evidence_keys.sql` | Expands `staff_revocation_evidence_revoked_check` from 67 to 79 delegable staff permission keys without modifying `0148` | `0148` | `499cc13315bb914a5282621f30dc734ad412bef66b1cbe8f8e576379d5884561` |

- **Rollback plan:** Take a full verified backup before upgrading. Rolling back application code leaves `0167`–`0170` additive tables/constraints and `schema_migrations` intact without breaking prior Mini routes or historical names/records (`0149` `prescribing_doctor_name` snapshots remain untouched). **Never** drop or truncate non-empty append-only audit tables (`ortho_permission_audit_logs`, `ortho_ai_usage_logs`, `owner_clinician_binding_runs`, `staff_revocation_evidence`, `staff_revocation_receipts`). Full schema rollback is performed only by restoring the pre-upgrade backup onto an isolated database.



### 0171 — Single responsible clinician cephalometric approval

`0171_ortho_ceph_single_clinician.sql` adds the first-clinician final approval check and removes only the obsolete mandatory-second-review constraint from 0168. The independent second reviewer constraints remain in force. Existing records are not rewritten, and the older application must not be rolled back after writes using the new rule. Use a forward fix or isolated pre-upgrade backup recovery. Runtime SQL matches numbered SQL. SHA256: `a85dc0090d5730ab6bd2eee492389cb598fb2e29733aea24911b3e58eaec910a`.

### 0172 — Patient portal security (`0172_patient_portal_security.sql`)

`0172_patient_portal_security.sql` adds the three additive patient-portal security tables (`patient_portal_accounts`, `patient_portal_tokens`, and `patient_portal_staff_grants`) with scrypt-only password hashes, single-use activation/reset token SHA-256 digests (`token_hash`), and independent portal staff grants without any local `is_owner` column (clinic owner authority is resolved strictly from canonical staff authority). Existing tables and rows are not altered. Runtime SQL (`PATIENT_PORTAL_SECURITY_SQL` in `lib/patient-portal-security-schema.ts`) matches numbered SQL byte-for-byte. Rollback: take a verified pre-upgrade backup; rolling back application code leaves additive portal security tables and `schema_migrations` intact without affecting prior routes, and full schema rollback is performed only by restoring the pre-upgrade backup onto an isolated database. SHA256: `f8771647e3a149536af80bc54439fef7cd6bb1bc750707a87c51f9d336de535f`.

### 0173 — Patient portal policies and announcements (`0173_patient_portal_policies_and_announcements.sql`)

`0173_patient_portal_policies_and_announcements.sql` adds the singleton configurable portal settings table (`patient_portal_settings`, defaulting fail-closed to `operating_mode = 'disabled'` and `show_xray_documents = FALSE`), the center announcements table (`patient_portal_announcements`), failed-login lockout columns on `patient_portal_accounts`, and granular staff delegation columns on `patient_portal_staff_grants`. Existing clinical and financial tables are untouched. Runtime SQL (`PATIENT_PORTAL_POLICIES_SQL` in `lib/patient-portal-security-schema.ts`) matches numbered SQL byte-for-byte. Rollback: take a verified pre-upgrade backup; rolling back application code leaves additive portal policy/announcement tables, columns, and `schema_migrations` intact, and full schema rollback is performed only by restoring the pre-upgrade backup onto an isolated database. SHA256: `c534388334bd574b54ea46b305d6584a96cd8c23be2fcd9e94e148456e3b1db4`.

### 0174 — Expanded durable owner revocation-evidence key allowlist

`0174_staff_revocation_evidence_governance_keys.sql` replaces only the definition of `staff_revocation_evidence_revoked_check` from 0170, retaining its 1–120 cardinality, non-null-member and explicit allowlist checks while expanding the allowlist from 79 to 95 reviewed permission keys. It is registered byte-for-byte in runtime via `lib/staff-revocation-governance-keys-schema.ts` after 0173; 0170 and its checksum remain unchanged. There is no data rewrite, re-grant, deletion, or modification of historical evidence/receipts or append-only triggers. The preflight disclosure fingerprint reflects the new constraint definition; the current schema contract's object identities are unchanged.

Synthetic PG18 durable clean/runtime registration and 0173→0174 upgrade tests cover all sixteen new keys during owner emergency revocation, rejection of grants while ordinary audit is unavailable, receipt drain, normal regrant, and preservation/immutability of historical rows. Take a verified pre-upgrade backup before any authorized deployment. Keep 0174 and its evidence intact on application rollback; never reinstate a narrower CHECK over existing evidence, delete evidence, or roll back a live database to erase history. Use a forward fix or isolated pre-upgrade recovery. SHA256: `f827946435be63eee679eb2033383bef5984cf9e372ea7b9c54a11c5f4457074`.

### 0175 — Durable staff-session logout revocations (`0175_staff_session_logout_revocations.sql`)

Adds `staff_session_logout_revocations` with a keyed digest of the signed staff session identity, expiry, revocation timestamp, and expiry index. No raw tokens or passwords are stored. The runtime SQL in `lib/staff-session-logout-schema.ts` matches the numbered migration byte-for-byte. Explicit logout revokes only the selected session; subsequent cookie/Bearer use is denied, while independently issued sessions remain valid. Legacy signed tokens are covered. The table is preserved by clinic reset and included in full SQL backups. In-flight requests already admitted may finish; restoring an older snapshot may restore earlier revocation state and requires a separate authorized session-secret rotation at actual cutover. No existing migration or data is rewritten. Take a verified pre-upgrade backup and prefer a forward fix; do not remove the revocation table during application rollback. SHA256: `e6318ca1ceb292fb9db7151788f6247a67f8dc3c5a3efac5a9d0d4202fcb57e1`.

### 0176 — Recoverable owner user archive guard (`0176_owner_user_trash_guard.sql`)

Adds SQL functions and triggers on `users` and `hr_staff` protecting archived user tombstones from direct updates/deletes or HR relinking. The runtime SQL in `lib/owner-user-trash-schema.ts` matches the numbered migration byte-for-byte. Owner archive is limited to inactive accounts without historical attribution; existing IDs, usernames, audit trails, and records remain intact. Restoration within 30 days removes the archive marker without reactivating login. Expired archives remain retained, not permanently purged. The trigger guards and row-lock/version checks prevent concurrent reactivation and relinking. Existing migrations, clinical and financial data are unchanged. Take a verified pre-upgrade backup; do not remove guards or tombstones on rollback—use a forward fix or isolated recovery. SHA256: `df5a010bfc1e9d007264f8a649e8e985bf1b2f252049ba57ec41675c53cb7487`.

### 0177 — Owner-granted full backup downloads (`0177_owner_full_backup_download_grant.sql`)

Adds a nullable `users.full_backup_download_grant` with no default grant, plus a trigger that clears authorization on account activation-state, role or password changes. The grant is bound to the current verified owner scope/binding generation and recipient credential version, stored independently of ordinary permissions. The owner-only editor records actor and reason, and the existing durable staff revocation allowlist is extended only with `canDownloadFullBackup`; historical migrations, evidence and receipts remain unchanged. No grant is restored from a data backup, although audit records remain. All three export endpoints check authorization live; CSV, backup scheduling, restore and deletion are separate. The rollback is forward-only: preserve the added column/trigger and revocation evidence and fix application code; never reapply the narrower 0174 constraint over new evidence.

Migration SHA256: `82d8e115dc8ff6552605795797f312b748c269f650ce83e5dc854a4c0d5d0ade`.

### 0178 — Legacy forward inventory issue evidence (`0178_legacy_inventory_expiry_issue_evidence.sql`)

Add nullable immutable JSONB on `inventory_movements` for new ordinary legacy issue allocations. Historical rows remain unchanged. A deferred trigger verifies source identity, original timestamp-to-clinic-zone date agreement, date/eligibility, positive exact allocation and quantity conservation; one movement transaction is preserved. No default rewrite or new canonical feature activation. Fresh and upgraded schemas use the same registered SQL; full backup includes the new column and restores source records before deferred verification. Do not roll back to a legacy writer that ignores the new availability/evidence boundary after use. See `docs/inventory/LEGACY_EXPIRY_FORWARD_ALLOCATION_20270102.md` for candidate acceptance and reconciliation limitations.

Migration SHA256: `89cffc1a64a1d3d8e85b1c03ad591e76b28f7b0c5021fa605af1f77c62c184aa`.
