# لوحة صلاحيات Classic في Mini

مرجع الشيفرة لتصميم اللوحة وترتيبها: Classic `6d7bc8bb4cc464370c70dbfe5720840efadcc3a4`، `lib/studio-staff-modules.ts`. أساس Mini: `f3dd47e01b722e5ea080929a3d1cc8a43ad68039`.

زر «الأذونات التفصيلية» يفتح لوحة المالك على الموظف المختار. اللوحة تستخدم ترتيب الوحدات العشر من Classic، مع بحث وقائمة للكمبيوتر واختيار للجوال، وفصل السجل عن الأذونات. يظهر قسم «صلاحيات وحدة تقويم الأسنان» مباشرة بعد اختيار الموظف؛ حساب الطبيب يعرض القيود الفعلية، والأدوار الأخرى تعرض سبب عدم توفرها. لا تُمنح صلاحيات أو تتغير أدوار بسبب فتح اللوحة.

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
| `appointments.export` | الإذن الفردي مؤجل لدفعة الهجرات؛ يوجد حاليًا الإذن الأساسي المشترك `canExportData`. |
| `visits.view` | `canViewVisits` |
| `visits.create` | `canCreateVisits` |
| `visits.edit` | `canEditVisits` |
| `visits.delete` | `canDeleteVisits` |
| `visits.export` | الإذن الفردي مؤجل لدفعة الهجرات؛ يوجد حاليًا الإذن الأساسي المشترك `canExportData`. |
| `clinical.record.view` | له صلاحيات سريرية مقيدة في Mini، ولم يثبت تطابق النطاق في كل دور. |
| `clinical.record.edit` | `canDocumentClinicalVisit` |
| `clinical.plans.view` | `canViewPlans` |
| `clinical.plans.edit` | `canEditPlans` |
| `clinical.ortho.view` | قيد الطبيب يشمل الاستديو وأرشيف السيفالو وطرق العرض والطباعة الموثقة أدناه؛ ليس منحًا عامًا خارج نطاق المرضى والأشعة. |
| `clinical.ortho.edit` | قيد الطبيب يشمل تعديل الاستديو ودراسات السيفالو؛ لتوثيق الشدّات الجديدة وصيانة مرحلة/مثبّت/إغلاق الحالة قيدان مستقلان. |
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
| `finance.invoices.edit` | `canCancelMistakenInvoices` للإلغاء فقط. مسار تصحيح الفاتورة الحالي مستقل ومحكوم بدور المدير؛ إذنه الفردي مؤجل لدفعة الهجرات. |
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

## نطاق قسم التقويم في هذه الدفعة

- خيارات الطبيب هي **قيود** ضمن الصلاحيات القائمة. رفع القيد لا يمنح حقًا مفقودًا ولا يفتح ملف مريض خارج نطاق الطبيب.
- قيد القراءة يشمل قائمة أرشيف السيفالو الخاصة بالمريض وفتح الدراسة ومقارنتها. قيدا التعديل والقياسات يمنعان كتابة الدراسة دون توسعة صلاحيات الأشعة الأصلية.
- قيد الطباعة يشمل طباعة السيفالو من الأرشيف وPDF العرض؛ تصدير PPTX يبقى بقيد منفصل.
- خارج هذه الدفعة: إعادة تعيين الطبيب، حجز موعد العودة، وفوترة الشدّات. لهذه الأوامر حراس قائمة؛ لا تُعرض كصلاحيات قابلة للتبديل حتى يثبت التحكم الفعلي بها.

