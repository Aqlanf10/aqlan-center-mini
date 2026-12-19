# لوحة صلاحيات Classic في Mini

مرجع الشيفرة لتصميم اللوحة وترتيبها: Classic `6d7bc8bb4cc464370c70dbfe5720840efadcc3a4`، `lib/studio-staff-modules.ts`. أساس Mini: `f3dd47e01b722e5ea080929a3d1cc8a43ad68039`.

زر «الأذونات التفصيلية» يفتح لوحة المالك على الموظف المختار. اللوحة تستخدم ترتيب الوحدات العشر من Classic، مع بحث وقائمة للكمبيوتر واختيار للجوال، وفصل السجل عن الأذونات. تبقى المحررات المتخصصة في وحداتها، وتُدار بيانات الحساب والعمولات من محرر الملف الحالي. لا تعديل على الحراس أو قيم الأذونات أو البيانات.

**قراءة الجدول:** مفتاح Mini بين علامات الاقتباس البرمجية يعني نظيرًا مسجلًا في كتالوج Mini، وليس تطابقًا في كل دور أو كل مسار. الجدول يجرد المصدر؛ لا يضيف صلاحيات تلقائيًا. تعديل هاتف الاستقبال مؤجل، ولا توسعة للوصول للصور أو الطباعة أو المال.

| مفتاح Classic | المقابل أو الحدّ في Mini |
|---|---|
| `patients.view` | `canViewPatients` |
| `patients.create` | `canAddPatient` |
| `patients.edit` | `canEditPatient`, `canEditPatientName` |
| `patients.archive` | `canDeletePatient` |
| `patients.documents.upload` | `canUploadXrays` |
| `patients.documents.view` | محرر مستندات الطبيب (canViewXrays)؛ لا يمنح الاستقبال رؤية الصور السريرية. |
| `patients.documents.delete` | لا مفتاح فردي مقابل في اللوحة؛ لا تعديل لمسار الحذف. |
| `patients.export` | `canExportData` |
| `appointments.view` | `canViewAppointments` |
| `appointments.create` | `canCreateAppointments` |
| `appointments.edit` | `canEditAppointments` |
| `appointments.cancel` | `canCancelAppointments` |
| `appointments.override_capacity` | `canOverrideCapacity` |
| `appointments.export` | ليس إذنًا مستقلًا في لوحة Mini؛ لا يُستبدل بتصدير التقارير. |
| `visits.view` | `canViewVisits` |
| `visits.create` | `canCreateVisits` |
| `visits.edit` | `canEditVisits` |
| `visits.delete` | `canDeleteVisits` |
| `visits.export` | ليس إذنًا مستقلًا في لوحة Mini؛ لا يُستبدل بتصدير التقارير. |
| `clinical.record.view` | له صلاحيات سريرية مقيدة في Mini، ولم يثبت تطابق النطاق في كل دور. |
| `clinical.record.edit` | `canDocumentClinicalVisit` |
| `clinical.plans.view` | `canViewPlans` |
| `clinical.plans.edit` | `canEditPlans` |
| `clinical.ortho.view` | محرر قيود التقويم المتقدمة للطبيب؛ ليس إذن مشاهدة عامًا جديدًا. |
| `clinical.ortho.edit` | محرر قيود التقويم المتقدمة للطبيب؛ لا توسيع لصلاحيات سجل التقويم. |
| `clinical.prescriptions.view` | `canViewPrescriptions` |
| `clinical.prescriptions.create` | `canWritePrescriptions` |
| `lab.orders.view` | `canViewLabOrders` |
| `lab.orders.create` | `canCreateLabOrders` |
| `lab.orders.edit` | `canEditLabOrders` |
| `lab.orders.cancel` | `canCancelLabOrders` |
| `lab.pricing.view` | محرر تكاليف المعمل للطبيب ضمن سياقه؛ لا منح عام للأسعار. |
| `lab.pricing.edit` | `canManageLabPricing` |
| `finance.patient_balance.view` | `canViewPatientPayments` |
| `finance.invoices.view` | `canViewInvoices` |
| `finance.invoices.create` | `canCreateInvoices` |
| `finance.invoices.edit` | `canCancelMistakenInvoices` |
| `finance.payments.collect` | `canCollectPayments` |
| `finance.payments.refund` | `canRefundPayments` |
| `finance.receipts.print_own` | `canPrintOwnReceipts` |
| `finance.receipts.print_all` | `canPrintAllReceipts` |
| `finance.shifts.operate` | `canOperateShift` |
| `finance.expenses.view` | `canViewExpenses` |
| `finance.expenses.create` | `canCreateExpenses` |
| `finance.clinic_totals.view` | `canViewClinicFinance` |
| `finance.commissions.view_own` | أذونات مالية الطبيب الحالية؛ لا كشف حساب طبيب آخر. |
| `finance.commissions.view_all` | `canViewCommissions` |
| `finance.export` | لا يُعامل كتصدير شامل لكل المالية؛ يُفصل عن أذونات تصدير Mini الحالية. |
| `reports.operational.view` | `canViewOperationalReports` |
| `reports.financial.view` | `canViewFinancialReports` |
| `reports.clinical.view` | لا مفتاح موحد مستقل للتقارير السريرية في Mini؛ مصنف كاختلاف دلالة. |
| `reports.export` | `canExportReports` |
| `inventory.view` | `canViewInventory` |
| `inventory.manage` | `canManageInventory` |
| `inventory.movements` | `canRecordInventoryMovements` |
| `inventory.value.view` | `canViewInventoryValue` |
| `hr.directory.view` | `canViewHrDirectory` |
| `hr.attendance.manage` | `canManageHrAttendance` |
| `hr.staff.manage` | `canManageHrStaff` |
| `hr.payroll.manage` | `canManageHrPayroll` |
| `settings.view` | `canViewSettings` |
| `settings.operational.edit` | `canEditOperationalSettings` |
| `settings.finance.edit` | `canEditFinanceSettings` |
| `staff.view` | قواعد قراءة الحسابات الحالية؛ لا مفتاح عام جديد. |
| `staff.accounts.create` | `canManageUsers` |
| `staff.profile.edit` | تعديل الملف في قائمة الحسابات ضمن حارس Mini الحالي. |
| `staff.accounts.disable` | تعطيل الحساب ضمن محرر الملف وحارس حماية المالك. |
| `staff.permissions.edit` | لوحة Mini المركزية للمالك الموثّق فقط؛ لا تفويض إلى مدير غير مالك. |
| `audit.view` | `canViewAudit` |
| `owner.account.protect` | محجوز للمالك. |
| `owner.admin.role_and_credentials` | محجوز للمالك ضمن حراس Mini الحالية. |
| `owner.delegation.grant` | محجوز للمالك؛ لا منح تلقائي. |
| `owner.security_and_reset` | محجوز للمالك؛ لا تشغيل لهذا الأمر ضمن التغيير. |

المجموع: 73 مفتاحًا في الجرد، بما فيها العمليات المحجوزة.
