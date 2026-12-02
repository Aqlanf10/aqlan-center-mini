# سجل مطابقة الأذونات مع مرجع Google AI Studio

هذه قائمة مرجعية للتنفيذ والقبول. وجود رابط أو توصيف في المرجع لا يعني أنه قابل للتفويض في Mini. لا يتحول أي بند إلى مفتاح قبل مطابقة جميع مساراته، إثبات السلوك في الاستيجنج الاصطناعي، وضمان عدم توسيع الدور أو تغيير أذونات قائمة. لا يتضمن السجل أي بيانات تشغيلية.

المصدر: وصف الإجراءات في نسخة OrthoCore المرجعية، ملف `lib/staff-modules.ts` ‏`cf84b794`. لكل إجراء: اجرد تحقّق الخادم الحالي، نطاق الموظف، اعتماداته المعلنة، مسارات القراءة والكتابة والطباعة غير المباشرة، اختبار المنح والسحب في نفس الجلسة، وحاجز تزامن المحرر. قارن نسخة Mini المنشورة في الاستيجنج، لا الحزمة المرجعية فقط.

## المرضى والملفات

- **عرض ملفات المرضى والبحث الإداري** (`patients.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/patients`؛ `GET /api/patients/[id]`؛ `/print/patient-card/[id]`.
- **إضافة مريض جديد** (`patients.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/patients`.
- **تعديل البيانات الإدارية للمريض** (`patients.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/patients/[id]`.
- **أرشفة أو حذف أو دمج ملف مريض** (`patients.archive`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `DELETE /api/patients/[id]`؛ `POST /api/patients/[id]/merge`.
- **رفع مستندات وأشعة خارجية للملف** (`patients.documents.upload`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/patients/[id]/documents`.
- **معاينة وتنزيل صور ومستندات المريض** (`patients.documents.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/patients/[id]/documents`؛ `GET /api/documents/[id]`.
- **إخفاء أو أرشفة مستندات المريض** (`patients.documents.delete`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `DELETE /api/documents/[id]`.
- **تصدير قائمة المرضى (CSV)** (`patients.export`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/export?table=patients`.

## المواعيد

- **عرض جدول المواعيد والتوفر** (`appointments.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/appointments`؛ `GET /api/appointments/availability`؛ `GET /api/appointments/mine`.
- **حجز موعد جديد** (`appointments.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/appointments`؛ `POST /api/planned-visits/[id]/schedule`.
- **تعديل حالة أو توقيت الموعد** (`appointments.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/appointments/[id]`؛ `POST /api/planned-visits/[id]/rebook`.
- **إلغاء وحذف الموعد** (`appointments.cancel`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `DELETE /api/appointments/[id]`.
- **تجاوز سعة المواعيد عند الامتلاء** (`appointments.override_capacity`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/appointments`.
- **تصدير جدول المواعيد (CSV)** (`appointments.export`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/export?table=appointments`.

## الزيارات والانتظار

- **عرض طابور الانتظار والزيارات** (`visits.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/visits`؛ `GET /api/visits/readiness`؛ `GET /api/waiting-list`.
- **تسجيل وصول مريض وفتح زيارة** (`visits.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/visits`؛ `POST /api/waiting-list`.
- **تحديث حالة الزيارة والكرسي وتسليم الاستقبال** (`visits.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/visits/[id]`؛ `POST /api/visits/[id]/next`؛ `POST /api/visits/[id]/reception-handoff`.
- **حذف أو إلغاء زيارة** (`visits.delete`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `DELETE /api/visits/[id]`.
- **تصدير سجل الزيارات (CSV)** (`visits.export`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/export?table=visits`.

## العيادة والتقويم والأشعة

- **عرض السجل السريري والتشخيص والمخطط السني** (`clinical.record.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/patients/[id]/clinical-context`؛ `GET /api/patients/[id]/chart`؛ `GET /api/patients/[id]/diagnoses`؛ `GET /api/visits/[id]/clinical`.
- **توثيق الزيارة السريرية وتوقيعها** (`clinical.record.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/visits/[id]/clinical`؛ `POST /api/patients/[id]/chart`؛ `POST /api/patients/[id]/diagnoses`؛ `POST /api/patients/[id]/endo`.
- **عرض خطط العلاج وطباعتها** (`clinical.plans.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/plans`؛ `GET /api/patients/[id]/plans`؛ `/print/plan/[id]`.
- **إنشاء وتعديل خطط العلاج وبنودها** (`clinical.plans.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/plans`؛ `POST /api/plans/[id]/items`؛ `PATCH /api/plans/[id]/items`؛ `DELETE /api/plans/[id]/items`.
- **عرض حالات التقويم والأشعة السيفالومترية** (`clinical.ortho.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/ortho`؛ `GET /api/ortho/[id]`؛ `GET /api/patients/[id]/ceph`؛ `GET /api/ceph/[id]`؛ `/print/ceph/[id]`.
- **تعديل حالات التقويم والشدّات وصور التقويم** (`clinical.ortho.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/ortho`؛ `PUT /api/ortho/[id]/workspace`؛ `POST /api/ortho/[id]/media`؛ `POST /api/patients/[id]/ceph`.
- **عرض وطباعة الوصفات الطبية** (`clinical.prescriptions.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/patients/[id]/prescriptions`؛ `/print/prescription/[id]`.
- **إصدار وإلغاء الوصفات الطبية** (`clinical.prescriptions.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/prescriptions`؛ `POST /api/prescriptions/[id]/void`.

## المختبر

- **عرض أوامر المختبر وطباعتها** (`lab.orders.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/lab`؛ `/print/lab/[id]`.
- **إنشاء أمر مختبر جديد** (`lab.orders.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/lab`.
- **تحديث حالة أمر المختبر** (`lab.orders.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/lab/[id]`.
- **إلغاء وحذف أمر مختبر** (`lab.orders.cancel`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `DELETE /api/lab/[id]`.
- **عرض أسعار وتسعير المختبرات** (`lab.pricing.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/lab/pricing`.
- **تعديل تسعير ودليل المختبرات** (`lab.pricing.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/lab/pricing`؛ `PUT /api/lab/pricing/[id]`؛ `DELETE /api/lab/pricing/[id]`.

## المالية

- **عرض رصيد المريض وكشف حسابه الفردي** (`finance.patient_balance.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/patients/[id]/ledger`؛ `GET /api/patients/[id]/treatment-financial-context`؛ `/print/statement/[id]`؛ `/print/family-statement/[id]`.
- **عرض الفواتير وطباعتها** (`finance.invoices.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/invoices`؛ `GET /api/invoices/[id]`؛ `/print/invoice/[id]`.
- **إصدار فاتورة جديدة** (`finance.invoices.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/invoices`؛ `POST /api/invoices/clinical-preview`.
- **تعديل أو إلغاء أو تصحيح الفاتورة** (`finance.invoices.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/invoices/[id]`؛ `POST /api/invoices/[id]/correct`.
- **تحصيل دفعة وإصدار سند قبض** (`finance.payments.collect`). تجربة الاستقبال #662 فقط؛ باقي مسارات هذا الإذن قيد المطابقة. مسارات المرجع: `POST /api/payments`؛ `POST /api/payments/attempts/retire`.
- **رد دفعة أو تصحيح سند قبض** (`finance.payments.refund`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/payments (kind=refund)`؛ `POST /api/payments/[id]/correct`.
- **طباعة سندات القبض التي أصدرها الموظف نفسه** (`finance.receipts.print_own`). تجربة الاستقبال #662 فقط؛ إثبات المتصفح والاستيجنج جارٍ. مسارات المرجع: `GET /print/receipt/[id] (own)`.
- **طباعة سندات قبض بقية الموظفين** (`finance.receipts.print_all`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /print/receipt/[id] (all)`.
- **فتح وإقفال وردية الصندوق** (`finance.shifts.operate`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/shifts`؛ `POST /api/shifts`؛ `PATCH /api/shifts`؛ `/print/shift/[id]`.
- **عرض سندات الصرف والمصروفات** (`finance.expenses.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/expenses`؛ `GET /api/expense-attachments/[id]`؛ `/print/voucher/[id]`.
- **تسجيل سند صرف مصروف** (`finance.expenses.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/expenses`؛ `POST /api/expenses/quote`؛ `POST /api/expenses/[id]/attachments`.
- **عرض إجماليات العيادة واليومية والمطابقة وذمم التأمين** (`finance.clinic_totals.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/payments`؛ `GET /api/accounting`؛ `GET /api/finance/report`؛ `GET /api/finance/reconciliation`؛ `GET /api/insurance/receivables`.
- **عرض عمولات الطبيب الشخصية** (`finance.commissions.view_own`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/finance/commissions (own)`.
- **عرض عمولات جميع الأطباء وكشوفها** (`finance.commissions.view_all`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/finance/commissions (all)`؛ `/print/commission-statement/[id]`.
- **تصدير البيانات المالية والمحاسبية (CSV)** (`finance.export`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/export?table=invoices|payments|expenses|journal`.

## التقارير

- **عرض وطباعة التقارير التشغيلية** (`reports.operational.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/reports (operational)`؛ `/print/report (operational)`.
- **عرض وطباعة التقارير المالية وتقارير الدخل** (`reports.financial.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/reports (financial)`؛ `GET /api/reports/daily-clinic`؛ `/print/report (financial)`.
- **عرض التقارير السريرية والمختبرية** (`reports.clinical.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/reports (clinical)`؛ `/print/report (clinical)`.
- **تصدير التقارير والجداول الشاملة** (`reports.export`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/export`.

## المخزون والمشتريات

- **عرض أصناف المخزون والتنبيهات** (`inventory.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/inventory`؛ `GET /api/inventory/[id]`.
- **إضافة وتعديل أصناف المخزون** (`inventory.manage`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/inventory`؛ `PATCH /api/inventory/[id]`.
- **تسجيل الصرف والاستهلاك والمشتريات** (`inventory.movements`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/inventory/[id]/movements`؛ `GET/POST /api/inventory/procurement`.
- **عرض القيمة المالية وتكلفة المخزون** (`inventory.value.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/inventory/value`.

## الموارد البشرية

- **عرض دليل الطاقم وجداول الدوام** (`hr.directory.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/hr/directory`؛ `GET /api/hr/schedules`.
- **إدارة الحضور والانصراف والإجازات** (`hr.attendance.manage`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET/POST /api/hr/attendance`؛ `GET/POST /api/hr/leaves`.
- **إدارة ملفات الموظفين والعقود وطباعتها** (`hr.staff.manage`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET/POST /api/hr/staff`؛ `GET/PATCH /api/hr/staff/[id]`؛ `/print/hr/staff`.
- **إدارة مسيرات الرواتب وصرفها** (`hr.payroll.manage`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET/POST /api/hr/payroll/periods`؛ `GET/POST /api/hr/payroll/runs`؛ `GET/POST /api/hr/payroll/disburse`.

## الإعدادات والطاقم والتدقيق

- **عرض إعدادات العيادة** (`settings.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/settings`.
- **تعديل الإعدادات التشغيلية والعامة** (`settings.operational.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/settings (operational categories)`.
- **تعديل الإعدادات المالية والأسعار والتأمين** (`settings.finance.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/settings (finance)`؛ `POST /api/services/prices`؛ `POST/PATCH /api/insurance/companies`.
- **عرض حسابات الطاقم وصلاحياتهم** (`staff.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/users`؛ `GET /api/staff-access`؛ `GET /api/staff-access/[id]`.
- **إنشاء حسابات طاقم جديدة** (`staff.accounts.create`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `POST /api/users`.
- **تعديل بيانات حسابات الطاقم الأساسية** (`staff.profile.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/users/[id]`.
- **تفعيل أو إيقاف حسابات الطاقم** (`staff.accounts.disable`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PATCH /api/users/[id]`.
- **تعديل صلاحيات الطاقم ضمن سقف المفوّض** (`staff.permissions.edit`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `PUT /api/staff-access/[id]`.
- **عرض سجل التدقيق والرقابة** (`audit.view`). قيد التحقق، غير قابل للتخصيص من هذه الدفعة. مسارات المرجع: `GET /api/audit`؛ `GET /api/staff-access/audit`.

## نتائج مطابقة الصندوق والمحاسبة على Mini

- الصندوق: `operateShift` على فتح/إقفال الوردية، `collectPayments` على القبض وإعادة المحاولة، `createExpenses` على إنشاء المصروف وعرض السعر وإرفاق مستند الصرف، `viewPatientLedger` على الرصيد وكشفه. توجد حواجز لخدماتها في `lib/role-routes.ts` وبعض المعالجات؛ لا تستنتج أن كل مسار مشتق مخوّل بنفس الطريقة.
- المحاسب: `viewPatientLedger`، `viewReports`، `viewSuppliers`، `viewCommissions`، `viewReconciliation`. يحظر العقد الحالي الكتابة المالية للمحاسب ويمنع الكاشير من التقارير العامة ولو كُتبت قيمة أوسع في سجل الصلاحيات.
- الفجوة الحاسمة: `proxy.ts` يتخذ قرار الأدوار المالية باستخدام الأذونات داخل الجلسة الموقّعة، بينما `lib/session.ts` يرفض الجلسة المالية كلها عند اختلاف `permissionVersion`. نقل المفاتيح مباشرة إلى اللوحة الجديدة يغيّر الوصول بعد تسجيل الدخول مرة أخرى، **ولا** يحقق تغيير الإذن وحده في الجلسة نفسها. لا ترفع حاجز مقارنة النسخة قبل بديل يراجع الحالة الحالية لجميع مسارات الصفحة وAPI والطباعة الخاضعة لها. وثّق نتيجة الرفض والمنح بعد التحديث، وحافظ على رفض الدور والعميل والملف غير المخوّلين.

## ضوابط المال المعتمدة في عمل كلاود

| مجموعة التحكم | ما يحكمه عقد الحوكمة | حالة النقل الفعلية |
| --- | --- | --- |
| الوردية والصندوق | عرض الإجماليات ضابط مستقل. تفاصيل السندات تحتاج إذن قراءة المقبوضات ونطاق المريض على كل سند. تفاصيل المصروفات تحتاج إذن قراءة المصروفات. الملاحظات غير المنسوبة وفروق الجرد تتطلب الإذنين ونطاق كل المرضى. | لا تستعمل إذن تشغيل الوردية أو `canViewCashDrawer` كبديل للثلاثة، ولا توسّع الاستقبال خارج قراءة معرّف الوردية القائمة المسموح به. |
| المحاسب والإقفال اليومي | قراءة التقارير المالية لا تعني تقرير الإقفال اليومي الشامل. | المسار `app/api/reports/daily-clinic/route.ts` في #660 يتحقق من المدير بشكل مستقل. تُختبر أطراف القراءة والطباعة من دون تغيير هذا الحاجز. |
| المختبر | رؤية تكاليف المختبر إذن مستقل عن تحرير الأسعار. فتح الوحدة لا يمنح أياً منهما. محرر الأسعار الذي لا يملك الرؤية لا يستلم المبالغ في رد الكتابة أو البحث أو الطباعة والتصدير. | في #660 تُحرس قراءة الأسعار للمدير أو الطبيب الممنوح له علم رؤية التكلفة، والكتابة للإدارة. لا تظهر مفاتيح التفويض المستقلة من اللوحة الجديدة إلى أن تتطابق المسارات كلها. |

المراجع الداخلية في رأس كلاود `e01d667f`: [وثيقة التسليم](https://github.com/Aqlanf10/aqlan-center-mini/blob/e01d667f5291cc5f541435edc70e166df8cab7af/docs/security/staff-cutover/HANDOFF.md)، [جرد رؤية المال](https://github.com/Aqlanf10/aqlan-center-mini/blob/e01d667f5291cc5f541435edc70e166df8cab7af/docs/review/work-money-visibility-inventory-20261103.md)، [اختبارات شريحة أسعار المختبر](https://github.com/Aqlanf10/aqlan-center-mini/blob/e01d667f5291cc5f541435edc70e166df8cab7af/docs/review/work-lab-pricing-slice70b-20261103.md).
