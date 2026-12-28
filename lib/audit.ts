/**
 * سجل التدقيق — المنطق الخالص.
 *
 * المبدأ الخامس في الدستور: **تاريخٌ واحد قابل للتدقيق**. وهو المبدأ الوحيد الذي لا
 * يُطلب منه أن «يعمل» بل أن **يشهد**.
 *
 * والسؤال الذي يُبنى له سؤالٌ يُطرح مرة واحدة في السنة ولا جواب له بلا سجل: «من ألغى
 * فاتورة المريض الفلاني؟» و«من غيّر سعر الدولار قبل الجرد؟» و«من فتح صلاحية
 * الصندوق لهذا الموظف؟». وفي عيادة يعمل فيها أكثر من شخص، غياب الجواب ليس نقص
 * ميزة — هو أن **الثقة تُبنى على الظنّ**، وأن الخطأ الصادق لا يُفرَّق عن غيره.
 *
 * والقاعدة الحاكمة: **يُكتب ولا يُقرأ منه إلا للمراجعة، ولا يُحذف ولا يُعدَّل أبدًا** —
 * لا من الواجهة ولا من مسار برمجي. سجلٌّ يمكن محوه يشهد لمن يملك محوه وحده.
 */

/** الأفعال المسجَّلة. قائمة مغلقة عمدًا: نصٌّ حرّ يجعل السجل غير قابل للتصفية. */
export type AuditAction =
  | "invoice.create" | "invoice.cancel" | "invoice.correct" | "invoice.status" | "invoice.advance_allocate"
  | "invoice.archive" | "invoice.restore" | "invoice.service_add"
  | "accounting.trial_balance.check" | "accounting.trial_balance.imbalance"
  | "insurance.company.create" | "insurance.company.update"
  | "insurance.approval.create" | "insurance.approval.void"
  | "insurance.payment.create" | "insurance.payment.refund"
  | "payment.create" | "payment.refund" | "payment.idempotent_replay"
  | "payment.recover_installment" | "payment.attempt_retire"
  | "debt_repayment.create" | "debt_repayment.revise" | "debt_repayment.cancel" | "debt_repayment.collect"
  /* (RC-1) تصحيح سند قبض خطأ: عكسٌ + سندٌ بديل (أو إبطالٌ وحده) — بسببٍ مكتوب. */
  | "collection.assign" | "collection.revoke"
  | "payment.correct"
  | "expense.create"
  | "shift.open" | "shift.close"
  | "patient.create" | "patient.update"
  /* (P2-7) دمج ملفٍّ مكرَّر في الملف الأصلي. */
  | "patient.merge"
  /* (P1-5) استيراد دفعة مرضى من ملف المركز القديم — ببصمة الملف. */
  | "patient.import"
  /* (P2-12) جولة التذكير الآلي بواتساب للأعمال — أرقامٌ فقط. */
  | "reminder.auto"
  /* (MSG-1) قنوات المراسلة: تغيير إعداد قناة (بلا قيمة السرّ)، وإرسال رسالة عبر قناة خارجية، وحذف الرسائل الآمن ومعاينة عهدتها. */
  | "messaging.channel.update" | "messaging.send"
  | "message.delete" | "portal.message.delete" | "message.retained.inspect"
  | "patient.medical_history" | "patient.vitals"
  /* (PAT-3) صورة المريض، وقيد موافقة التواصل (منح/سحب). */
  | "patient.photo" | "patient.contact_consent"
  /* (P1-5ج) استيراد معالجات النظام القديم ودفعاته — ببصمة الملفين. */
  | "legacy.import"
  /* (P1-6) سعر إجراءٍ خالف الدليل (خصم/رفع/خدمة غير مسعّرة) — بسببه وقراره. */
  | "visit.price_override"
  /* (P1-4) الجهات والخدمات وأسعارها — كانت تتغيّر بلا أثر. */
  | "party.create" | "party.update"
  | "service.create" | "service.update" | "service.prices.batch" | "service.prices.provisional"
  | "plan.create" | "plan.create_v2" | "plan.installment" | "plan.status" | "plan.consent" | "plan.financial_approval" | "plan.agreement_reconciliation" | "plan.agreement_reconciliation_refused" | "plan.agreement_delta_amendment" | "plan.approved_collection" | "plan.proposal_contact"
  /* (FIA-1) الأرصدة الافتتاحية للمعامل والموردين: دَينٌ سابق وتصحيحه، ورصيدٌ مقدَّم وإلغاؤه. */
  | "party_opening.create" | "party_opening.adjust" | "party_advance.create" | "party_advance.void"
  /* (FIN-5) سعر بند خطةٍ خالف الدليل عند إضافته لخطة قائمة — بسببه وقراره. */
  | "plan.price_override"
  | "opening_balance.set" | "opening_balance.clear"
  | "legacy_balance_arrangement.create" | "legacy_balance_arrangement.cancel"
  /* (INV-LEGACY) علاجٌ بدأ قبل النظام: الاتفاق التاريخي وإبطاله. */
  | "legacy_treatment.create" | "legacy_treatment.void"
  | "legacy_document.create" | "legacy_document.correct"
  | "fx.revalue"
  | "journal.manual"
  | "settings.update"
  /* إعدادات المركز المركزية — فعلٌ مستقلّ عن "settings.update" المُثقَل بمسارات
     المختبرات ومحاسبتها، ومعه entity="clinic_setting" فيصير التمييز مزدوجًا. */
  | "clinic_settings.update" | "clinic_settings.reset"
  | "clinic_settings.secret.replace" | "clinic_settings.secret.remove"
  | "user.create" | "user.update" | "user.disable"
  | "doctor.permissions.update" | "user.finance-permissions.update" | "user.role-permissions.update" | "user.module-visibility.update" | "user.full-backup-permission.update" | "doctor.commission.update"
  /* (COMM-DETAIL-1) نسبة خاصة بحالة/خطة لطبيب — تعيين أو إلغاء بصفٍّ جديد مسبَّب. */
  | "commission.case_override.set" | "commission.case_override.void"
  | "backup.download" | "export.download"
  | "document.reprint"
  | "chart.record" | "perio.record" | "visit.sign" | "visit.addendum" | "visit.draft_notes_update"
  /* (LIVE-3) حركات الطابور: من نادى، أعاد النداء، أجلس، أعاد للانتظار، أنهى التشغيل. */
  | "visit.call" | "visit.call_again" | "visit.seat" | "visit.return_to_waiting" | "visit.finish"
  /* (CHAIR-1) إقرار الجاهزية للكرسي، وتجاوز الطوارئ بسببٍ مكتوب، وتأجيل الدفع عند الشبّاك. */
  | "visit.clear" | "visit.clearance_bypass" | "visit.payment_deferred"
  | "visit.reception_handoff_completed"
  | "document.upload" | "document.remove" | "document.restore" | "document.permanent_purge_pending" | "document.permanent_purge" | "document.permanent_purge_failed" | "document.appearance.save" | "document.classify"
  /* (P3-6) مرفق سند صرف — صورة إيصال أو فاتورة مورّد. */
  | "expense.attachment"
  | "document.upload.rejected_signature"
  | "ceph.create" | "ceph.update" | "ceph.complete" | "ceph.discard"
  | "inventory.item" | "inventory.move"
  | "lab.create" | "lab.update" | "lab.delete"
  | "lab_order.cancel" | "lab_order.delete" | "lab_order.shade" | "lab_order.clinical" | "lab_order.accounting"
  | "lab_service.create" | "lab_service.update" | "lab_service.delete" | "lab_service.deactivate" | "lab_services.seed"
  | "lab_pricing.create" | "lab_pricing.update" | "lab_pricing.delete"
  | "lab.accounting.update"
  | "portal.login" | "portal.login.legacy_blocked" | "portal.confirm" | "portal.intake" | "portal.message"
  | "portal.settings.update"
  | "portal.staff_grant.update"
  | "portal.account.activate_issued" | "portal.account.activate_delivery_failed" | "portal.account.activated"
  | "portal.account.reset_issued" | "portal.account.in_person_reset_issued" | "portal.account.reset_delivery_failed" | "portal.account.password_reset"
  | "portal.account.password_changed" | "portal.account.locked" | "portal.account.unlocked"
  | "portal.account.disabled" | "portal.account.enabled" | "portal.account.sessions_revoked" | "portal.account.patient_merged"
  | "portal.admin_preview.start" | "portal.admin_preview.exit"
  | "portal.announcement.create" | "portal.announcement.update" | "portal.announcement.delete" | "portal.announcement.reorder"
  | "intake.staff"
  | "display.delay_notice"
  | "display.announcement.create" | "display.announcement.update" | "display.announcement.delete"
  | "display.announcement.reorder" | "display.announcement.migrate"
  | "ai.settings.update" | "ai.test" | "ai.suggest" | "ai.chat"
  | "ai.provider.save" | "ai.provider.delete" | "ai.providers.reorder" | "ai.provider.test"
  | "ai.confirmation.execute"
  | "ai.memory.clear" | "ai.learning.save" | "ai.learning.delete" | "ai.learning.export_training" | "ai.server_agent.settings_update" | "ai.knowledge.add" | "ai.knowledge.delete" | "ai.owner_profile.update"
  | "diagnosis.create" | "ortho.book_next"
  /* (CASE-1) حالة تقويمٍ سابقة (قبل النظام)، وشدّةٌ سُجّلت (من التبويب أو داخل توقيع الزيارة). */
  | "ortho.baseline" | "ortho.adjustment" | "ortho.plan_link" | "ortho.billing_decision" | "ortho.responsible_doctor"
  | "ortho.workspace_update" | "ortho.access_denied" | "ortho.presentation_export"
  | "ortho.case_create" | "visit.create"
  | "ortho.strategy_revision" | "ortho.assessment.append"
  | "service_material.set" | "service_material.remove" | "recall.contact" | "plan.installment_reminder"
  | "appointment.create" | "appointment.update" | "lab_order.create"
  /* تجاوز منع السعة — فعلٌ مستقلّ يُستخرج وحده: «كم مرّة تجاوزنا الشهر الماضي
     ومن فعل ولماذا» سؤالُ إدارةٍ لا يُجاب عليه إن اختلط التجاوز بالحجز العادي. */
  | "appointment.capacity_override" | "appointment.reschedule" | "planned_visit.rebook"
  /* (المرحلة ٤ب) إدارة كتالوج خدمات المواعيد وحجب الأطباء — أفعالٌ مستقلّة،
     فتُستخرج وحدها ولا تختلط بتغييرات الإعدادات ولا بحجز المواعيد. */
  | "appointment_service.create" | "appointment_service.update"
  | "appointment_service.activate" | "appointment_service.deactivate"
  | "provider_block.create" | "provider_block.cancel"
  | "waiting_list.add" | "waiting_list.offer" | "waiting_list.resolve"
  | "waiting_list.contact" | "waiting_list.update_preferences"
  | "waiting_list.priority_change" | "waiting_list.book"
  | "patient.delete" | "appointment.delete" | "visit.delete" | "expense.delete"
  | "expense.void"
  /* (P0-2) سداد الموردين: سعر صرف يخالف الإعدادات، ودفعة مقدمة فوق الرصيد، وتسجيل التزام. */
  | "expense.rate_override" | "expense.prepayment" | "payable.create"
  // ── من مستودع الوكيل الآخر: بوابة التسعير، نسب الإهلاك، الوصفات، النسخة الكاملة ──
  | "services.price_batch" | "services.provisional"
  | "material_rate.set" | "material_rate.clear"
  | "prescription.create" | "prescription.void" | "radiology.create"
  | "referral.create" | "referral.complete" | "referral.cancel"
  /* (REF-1) خطوات الإحالة الداخلية. */
  | "referral.accept" | "referral.decline" | "referral.schedule" | "referral.return"
  /* (REF-2) خطوات النظام: الوصول، والتقدّم بالتوقيع، وعودة الإحالة لانتظار الحجز. */
  | "referral.arrive" | "referral.progress" | "referral.unschedule"
  /* (CASE-MODEL-1) الحالات التخصصية وقائمة المشاكل وترتيب بنود الخطة واعتمادياتها. */
  | "case.create" | "case.status" | "case.responsibility_change" | "problem.create" | "problem.status"
  | "plan.item_case" | "plan.dependency_add" | "plan.dependency_remove" | "plan.dependency_override"
  | "plan.item_add" | "plan.item_update" | "plan.item_remove"
  /* (PAT-4) العائلات والضامن — معلومةٌ لا مال. */
  /* (ENDO-2) علاج العصب: فتح النوبة، حفظ سجل زيارة، ملحق، تغيير الحالة، قرار التاج. */
  | "endo.open" | "endo.visit_save" | "endo.addendum" | "endo.status" | "endo.crown"
  | "family.create" | "family.link" | "family.unlink" | "family.guarantor" | "family.rename"
  | "backup.full_download" | "backup.complete" | "backup.device_restore"
  /* إعادة الضبط: مسح البيانات التجريبية كلها — فعلٌ لا يتكرر إلا بقرار المالك. */
  | "system.reset"
  | "hr.staff.create" | "hr.staff.update" | "hr.staff.link_user" | "hr.staff.unlink_user"
  | "task.create" | "task.update" | "task.status" | "task.assign" | "task.visibility"
  | "task.comment" | "task.checklist" | "task.link" | "task.unlink"
  | "hr.contract.create" | "hr.contract.update" | "hr.contract.approve" | "hr.contract.terminate" | "hr.contract.addendum" | "hr.contract.trash" | "hr.contract.restore"
  | "hr.schedule.create" | "hr.schedule.update"
  | "hr.attendance.record" | "hr.attendance.correct" | "hr.attendance.overtime"
  | "hr.leave.request" | "hr.leave.decision" | "hr.leave.balance_adjust"
  | "hr.payroll.period.create" | "hr.payroll.calculate" | "hr.payroll.approve"
  | "hr.payroll.disburse" | "hr.payroll.close" | "hr.settings.update"
  | "owner_identity.enroll" | "owner_identity.enroll_rejected"
  | "patient_numbering.activation_blocked"
  | "owner_identity.clinician_link" | "owner_identity.clinician_unlink" | "user.protected_owner.denied"
  | "ortho.adjustment.draft_create" | "ortho.diagnosis.approve" | "ortho.plan.approve"
  | "ortho.ceph.approve" | "ortho.consent.update" | "ortho.privacy.update" | "ortho.ai.local_assist";

export const AUDIT_LABEL: Record<AuditAction, string> = {
  "owner_identity.enroll": "ربط هوية المالك بالحساب الحالي",
  "owner_identity.enroll_rejected": "رفض محاولة ربط هوية المالك",
  "patient_numbering.activation_blocked": "إبقاء تفعيل ترقيم المرضى مقفلًا لعدم استيفاء الشروط",
  "owner_identity.clinician_link": "ربط حساب المالك المحمي بملفه كطبيب",
  "owner_identity.clinician_unlink": "فك ربط حساب المالك المحمي عن ملفه كطبيب",
  "user.protected_owner.denied": "رفض محاولة غير مصرح بها على حساب المالك أو صلاحياته الحصرية",
  "ortho.adjustment.draft_create": "إنشاء مسودة جلسة شدّة تقويم",
  "ortho.diagnosis.approve": "اعتماد تشخيص تقويم الأسنان",
  "ortho.plan.approve": "اعتماد خطة علاج تقويم الأسنان",
  "ortho.ceph.approve": "اعتماد قياسات السيفالو السريرية",
  "ortho.consent.update": "تحديث موافقة استخدام صور التقويم",
  "ortho.privacy.update": "تحديث قواعد أو تفويضات خصوصية التقويم",
  "ortho.ai.local_assist": "استخدام مساعد التقويم المحلي الحتمي",
  "hr.staff.create": "إنشاء ملف موظف",
  "hr.staff.update": "تعديل ملف موظف",
  "hr.staff.link_user": "ربط ملف موظف بحساب دخول",
  "hr.staff.unlink_user": "فكّ ربط ملف موظف بحسابه",
  "task.create": "إنشاء مهمة",
  "task.update": "تعديل مهمة",
  "task.status": "تغيير حالة مهمة",
  "task.assign": "إسناد مهمة",
  "task.visibility": "تحويل مهمة خاصة إلى مشتركة",
  "task.comment": "تعليق على مهمة",
  "task.checklist": "بند في قائمة تحقق مهمة",
  "task.link": "ربط مهمة بسجل",
  "task.unlink": "فكّ ربط مهمة عن سجل",
  "hr.contract.create": "إنشاء مسودة عقد",
  "hr.contract.update": "تعديل عقد",
  "hr.contract.approve": "اعتماد عقد",
  "hr.contract.terminate": "إنهاء عقد",
  "hr.contract.trash": "نقل مسودة عقد إلى سلة المالك",
  "hr.contract.restore": "استعادة مسودة عقد من سلة المالك",
  "hr.contract.addendum": "إصدار ملحق عقد",
  "hr.schedule.create": "إنشاء جدول دوام",
  "hr.schedule.update": "تعديل جدول دوام",
  "hr.attendance.record": "تسجيل حضور وانصراف",
  "hr.attendance.correct": "تصحيح سجل حضور",
  "hr.attendance.overtime": "اعتماد ساعات إضافية",
  "hr.leave.request": "تقديم طلب إجازة",
  "hr.leave.decision": "قرار بشأن طلب إجازة",
  "hr.leave.balance_adjust": "تعديل رصيد إجازات",
  "hr.payroll.period.create": "إنشاء فترة مسير رواتب",
  "hr.payroll.calculate": "احتساب مسير رواتب",
  "hr.payroll.approve": "اعتماد مسير رواتب",
  "hr.payroll.disburse": "صرف مستحقات مسير",
  "hr.payroll.close": "إقفال فترة مسير رواتب",
  "hr.settings.update": "تحديث سياسات الموارد البشرية",
  "invoice.create": "إنشاء فاتورة",
  "invoice.advance_allocate": "تخصيص مقدم لفاتورة",
  "invoice.archive": "أرشفة فاتورة مسدّدة",
  "invoice.restore": "استرجاع فاتورة من الأرشيف",
  "invoice.service_add": "إضافة خدمة بفاتورة مستقلة",
  "accounting.trial_balance.check": "فحص توازن ميزان المراجعة",
  "accounting.trial_balance.imbalance": "رصد اختلال في ميزان المراجعة",
  "insurance.company.create": "إضافة شركة تأمين",
  "insurance.company.update": "تعديل إعدادات شركة تأمين",
  "insurance.approval.create": "تسجيل موافقة تأمين",
  "insurance.approval.void": "إبطال موافقة تأمين",
  "insurance.payment.create": "تحصيل مطالبة شركة تأمين",
  "insurance.payment.refund": "رد تحصيل شركة تأمين",
  "invoice.cancel": "إلغاء فاتورة",
  "invoice.correct": "تصحيح فاتورة",
  "invoice.status": "تغيير حالة فاتورة يدويًّا",
  "payment.recover_installment": "استعادة تحصيل قسط معكوس على فاتورته الأصلية",
  "payment.attempt_retire": "إلغاء محاولة تحصيل ثبت أنها لم تُحفظ",
  "debt_repayment.create": "توزيع سداد دين قائم",
  "debt_repayment.revise": "مراجعة جدول سداد دين قائم",
  "debt_repayment.cancel": "إلغاء جدول سداد دون إلغاء الدين",
  "debt_repayment.collect": "تحصيل دفعة على دين مجدول",
  "payment.create": "سند قبض",
  "payment.refund": "استرداد",
  "collection.assign": "تكليف استقبال بتحصيل مريض",
  "collection.revoke": "إلغاء تكليف التحصيل",
  "payment.correct": "تصحيح سند قبض",
  "payment.idempotent_replay": "إعادة طلب مالي بمفتاح الإعادة",
  "expense.create": "سند صرف",
  "shift.open": "فتح وردية",
  "shift.close": "إغلاق وردية وجرد",
  "patient.create": "إضافة مريض",
  "patient.update": "تعديل بيانات مريض",
  "patient.merge": "دمج ملف مريض مكرر",
  "system.reset": "إعادة ضبط — مسح البيانات التجريبية",
  "patient.import": "استيراد مرضى من ملف",
  "reminder.auto": "جولة التذكير الآلي بواتساب",
  "messaging.channel.update": "تعديل إعدادات قناة مراسلة",
  "messaging.send": "إرسال رسالة عبر قناة خارجية",
  "patient.medical_history": "تحديث التاريخ الطبي للمريض",
  "patient.vitals": "تسجيل علامات حيوية",
  "patient.photo": "تغيير صورة المريض",
  "patient.contact_consent": "تسجيل موافقة تواصل للمريض",
  "legacy.import": "استيراد معالجات ودفعات النظام القديم",
  "visit.price_override": "سعر إجراء يخالف الدليل",
  "party.create": "إضافة جهة (طبيب/مورد/مختبر)",
  "party.update": "تعديل بيانات جهة",
  "service.create": "إضافة خدمة إلى الدليل",
  "service.update": "تعديل خدمة أو سعرها",
  "service.prices.batch": "تسعير الدليل دفعةً واحدة",
  "service.prices.provisional": "إكمال أسعار تقديرية للدليل",
  "plan.create": "إنشاء خطة علاج",
  "plan.create_v2": "إنشاء خطة علاج (رحلة موحَّدة)",
  "party_opening.create": "إدخال دَين سابق لمختبر/مورد (رصيد افتتاحي)",
  "party_opening.adjust": "تصحيح دَين سابق لمختبر/مورد",
  "party_advance.create": "إدخال رصيد مقدَّم سابق لدى مختبر/مورد",
  "party_advance.void": "إلغاء رصيد مقدَّم سابق لدى مختبر/مورد",
  "plan.price_override": "سعر بند خطة يخالف الدليل",
  "plan.installment": "تحصيل قسط",
  "plan.status": "تغيير حالة خطة",
  "plan.agreement_reconciliation": "تسوية أصل الاتفاق غير المفوتر مع حفظ مصادره",
  "plan.agreement_reconciliation_refused": "رفض محاولة تسوية الاتفاق دون إضافة دين",
  "plan.financial_approval": "اعتماد أصل الالتزام المالي",
  "plan.agreement_delta_amendment": "إضافة فرق ترقية علاج مؤرخ مع حفظ الأصل",
  "plan.approved_collection": "تحصيل من أصل اتفاق معتمد",
  "plan.consent": "موافقة على خطة علاج",
  "plan.proposal_contact": "متابعة عرض علاج مع المريض",
  "opening_balance.set": "إثبات رصيد افتتاحي",
  "opening_balance.clear": "حذف رصيد افتتاحي",
  "legacy_balance_arrangement.create": "ترتيب تحصيل رصيد سابق",
  "legacy_balance_arrangement.cancel": "إلغاء ترتيب تحصيل رصيد سابق",
  "legacy_document.create": "تسجيل اتفاق تاريخي متعدد البنود",
  "legacy_document.correct": "تصحيح اتفاق تاريخي متعدد البنود",
  "legacy_treatment.create": "تسجيل علاج بدأ قبل النظام (اتفاق تاريخي)",
  "legacy_treatment.void": "إبطال اتفاق علاج بدأ قبل النظام",
  "fx.revalue": "إعادة تقييم عملة",
  "journal.manual": "قيد يدوي",
  "settings.update": "تغيير إعداد",
  "clinic_settings.update": "تغيير إعداد مركزي",
  "clinic_settings.reset": "إعادة إعداد إلى الافتراضي",
  "clinic_settings.secret.replace": "استبدال سرّ إعداد",
  "clinic_settings.secret.remove": "إزالة سرّ إعداد",
  "user.create": "إنشاء مستخدم",
  "user.update": "تعديل مستخدم",
  "user.disable": "تعطيل مستخدم",
  "doctor.permissions.update": "تعديل صلاحيات الطبيب",
  "user.finance-permissions.update": "تعديل صلاحيات مالية لمستخدم",
  "user.role-permissions.update": "تعديل صلاحيات دور لمستخدم",
  "user.full-backup-permission.update": "منح أو سحب تنزيل النسخة الاحتياطية الكاملة",
  "user.module-visibility.update": "تعديل إظهار وإخفاء الوحدات لمستخدم",
  "doctor.commission.update": "تعديل نسبة/طريقة احتساب الطبيب",
  "commission.case_override.set": "تعيين نسبة عمولة خاصة بحالة",
  "commission.case_override.void": "إلغاء نسبة عمولة خاصة بحالة",
  "backup.download": "تنزيل نسخة احتياطية",
  "export.download": "تصدير بيانات",
  "document.reprint": "إعادة طباعة مستند",
  "chart.record": "تثبيت حالة سن",
  "perio.record": "حفظ قياسات اللثة",
  "visit.sign": "توقيع زيارة",
  "visit.addendum": "ملحق على زيارة",
  "visit.draft_notes_update": "تحديث توثيق مسودة الزيارة",
  "visit.call": "نداء مريض إلى كرسي",
  "visit.call_again": "إعادة النداء",
  "visit.seat": "إجلاس مريض على الكرسي",
  "visit.return_to_waiting": "إعادة مريض إلى الانتظار",
  "visit.finish": "إنهاء تشغيل الزيارة",
  "visit.clear": "إقرار جاهزية المريض للكرسي",
  "visit.clearance_bypass": "إدخال طوارئ قبل إقرار الجاهزية",
  "visit.payment_deferred": "تأجيل الدفع عند الشبّاك",
  "visit.reception_handoff_completed": "إنهاء متابعة الاستقبال للزيارة — دون إثبات سداد",
  "document.upload": "رفع مستند",
  "document.appearance.save": "حفظ مظهر صورة على المستند نفسه",
  "document.classify": "ربط وتصنيف مستند للتقويم",
  "expense.attachment": "إرفاق إيصال بسند صرف",
  "document.upload.rejected_signature": "رفع مرفوض — بصمة المحتوى لا تطابق النوع",
  "document.remove": "إخفاء مستند",
  "document.restore": "استعادة مستند أو صورة من سلة المحذوفات",
  "document.permanent_purge_pending": "تعليق حذف نهائي لمستند بانتظار إزالة الملف من القرص",
  "document.permanent_purge": "حذف نهائي آمن لمستند أو صورة من سلة المالك",
  "document.permanent_purge_failed": "تعذّر الحذف النهائي الآمن لمستند من سلة المالك",
  "ceph.create": "فتح تحليل سيفالومتري",
  "ceph.update": "تحديث تحليل سيفالومتري",
  "ceph.complete": "اعتماد تحليل سيفالومتري",
  "ceph.discard": "رفض مسودة سيفالومتري",
  "inventory.item": "إدارة بند مخزون",
  "inventory.move": "حركة مخزون",
  "lab.create": "إضافة مختبر جديد",
  "lab.update": "تعديل بيانات مختبر",
  "lab.delete": "حذف/تعطيل مختبر",
  "lab_order.cancel": "إلغاء إرسالية مختبر",
  "lab_order.delete": "حذف أمر مختبر نهائيًا",
  "lab_service.create": "إضافة خدمة مختبر",
  "lab_service.update": "تعديل خدمة مختبر",
  "lab_service.delete": "حذف خدمة مختبر",
  "lab_service.deactivate": "تعطيل خدمة مختبر",
  "lab_services.seed": "بذر دليل خدمات المختبر",
  "lab_pricing.create": "إضافة قاعدة تسعير مختبر",
  "lab_pricing.update": "تعديل قاعدة تسعير مختبر",
  "lab_pricing.delete": "حذف قاعدة تسعير مختبر",
  "lab_order.accounting": "تصحيح الربط المالي لإرسالية المعمل",
  "lab_order.clinical": "تصحيح بيانات إرسالية المعمل",
  "lab_order.shade": "تعديل ألوان إرسالية المعمل",
  "lab.accounting.update": "تعديل الربط المحاسبي لمختبر",
  "portal.login": "دخول مريض إلى البوابة",
  "portal.login.legacy_blocked": "رفض محاولة دخول قديم إلى البوابة بالهاتف ورقم الملف",
  "portal.confirm": "تأكيد حضور موعد (بوابة)",
  "portal.intake": "استمارة صحية من البوابة",
  "intake.staff": "استمارة صحية دوّنها الطاقم",
  "portal.message": "رسالة من بوابة المريض",
  "portal.settings.update": "تحديث إعدادات وسياسات بوابة المريض",
  "portal.staff_grant.update": "تعديل صلاحيات موظف في بوابة المريض",
  "portal.account.activate_issued": "إصدار رابط تفعيل حساب بوابة مريض",
  "portal.account.activate_delivery_failed": "فشل إرسال رابط تفعيل بوابة مريض وإبطاله",
  "portal.account.activated": "إتمام تفعيل حساب بوابة مريض وتعيين كلمة المرور",
  "portal.account.reset_issued": "إصدار رابط استعادة كلمة مرور بوابة مريض",
  "portal.account.in_person_reset_issued": "إصدار رابط استعادة حضوري لبوابة مريض",
  "portal.account.reset_delivery_failed": "فشل إرسال رابط استعادة بوابة مريض وإبطاله",
  "portal.account.password_reset": "تعيين كلمة مرور جديدة لبوابة مريض وإبطال الجلسات",
  "portal.account.password_changed": "تغيير كلمة مرور بوابة المريض من صاحب الحساب وإبطال الجلسات",
  "portal.account.locked": "قفل مؤقت لحساب بوابة مريض بسبب تجاوز محاولات الدخول",
  "portal.account.unlocked": "فكّ القفل المؤقت عن حساب بوابة مريض",
  "portal.account.disabled": "تعطيل حساب بوابة مريض وإبطال جلساته",
  "portal.account.enabled": "إعادة تمكين حساب بوابة مريض",
  "portal.account.sessions_revoked": "إبطال جلسات بوابة مريض",
  "portal.account.patient_merged": "تدوير وإبطال جلسات ورموز حساب البوابة عند دمج ملف مريض مكرر",
  "portal.admin_preview.start": "بدء عرض إداري لبوابة مريض (للقراءة فقط)",
  "portal.admin_preview.exit": "إنهاء العرض الإداري لبوابة مريض",
  "portal.announcement.create": "إضافة إعلان لبوابة المريض",
  "portal.announcement.update": "تعديل إعلان لبوابة المريض",
  "portal.announcement.delete": "حذف إعلان من بوابة المريض",
  "portal.announcement.reorder": "إعادة ترتيب إعلانات بوابة المريض",
  "message.delete": "إخفاء رسالة مرسلة من الطاقم مع الاحتفاظ الآمن بالسجل في التخزين",
  "portal.message.delete": "إخفاء رسالة مرسلة من المريض عبر البوابة مع الاحتفاظ الآمن بالسجل في التخزين",
  "message.retained.inspect": "معاينة سجل رسالة محذوفة محفوظة في العهدة الإدارية",
  "display.delay_notice": "تشغيل/إيقاف رسالة الاعتذار على شاشة الصالة",
  "display.announcement.create": "إضافة إعلان لشاشة الصالة",
  "display.announcement.update": "تعديل إعلان شاشة الصالة",
  "display.announcement.delete": "حذف إعلان شاشة الصالة",
  "display.announcement.reorder": "ترتيب إعلانات شاشة الصالة",
  "display.announcement.migrate": "ترحيل إعلانات الصالة القديمة إلى السجلات",
  "ai.settings.update": "تغيير إعدادات الذكاء الاصطناعي",
  "ai.test": "اختبار اتصال الذكاء الاصطناعي",
  "ai.suggest": "اقتراح من الذكاء الاصطناعي (غير معتمد)",
  "ai.chat": "محادثة مع المساعد الذكي",
  "ai.provider.save": "حفظ مزود ذكاء اصطناعي",
  "ai.provider.delete": "حذف مزود ذكاء اصطناعي",
  "ai.providers.reorder": "إعادة ترتيب أولويات مزودي الذكاء الاصطناعي",
  "ai.provider.test": "اختبار مزود ذكاء اصطناعي",
  "ai.confirmation.execute": "تنفيذ إجراء مؤكد عبر المساعد الذكي",
  "ai.memory.clear": "مسح الذاكرة السياقية للمساعد الذكي",
  "ai.learning.save": "حفظ تفضيل أو مصطلح مخصص للمساعد الذكي",
  "ai.learning.delete": "حذف تفضيل مخصص للمساعد الذكي",
  "ai.learning.export_training": "تصدير تصحيحات معتمدة منزوعة الهوية للتدريب",
  "ai.server_agent.settings_update": "تحديث إعدادات المساعد الذكي المدمج AQLAN AI",
  "ai.knowledge.add": "إضافة مرجع علمي إلى مكتبة RAG المحلية",
  "ai.knowledge.delete": "حذف مرجع علمي من مكتبة RAG المحلية",
  "ai.owner_profile.update": "تحديث أسلوب وتفضيلات المالك للمساعد الذكي",
  "patient.delete": "حذف ملف مريض نهائيًا بكل سجلاته",
  "appointment.delete": "حذف موعد",
  "visit.delete": "حذف زيارة",
  "expense.delete": "حذف سند صرف",
  "expense.void": "إبطال سند صرف بقيد معاكس",
  "expense.rate_override": "سند صرف بسعر صرف يخالف الإعدادات",
  "expense.prepayment": "دفعة مقدمة فوق رصيد مورد/مختبر",
  "payable.create": "تسجيل التزام لجهة (فاتورة مورد/مختبر)",
  "services.price_batch": "تسعير دفعة واحدة",
  "services.provisional": "ملء أسعار تخمينية موسومة",
  "material_rate.set": "تحديد نسبة إهلاك مواد",
  "material_rate.clear": "محو نسبة إهلاك مواد",
  "prescription.create": "إصدار وصفة موثّقة",
  "prescription.void": "إبطال وصفة بسببها",
  "radiology.create": "إصدار طلب أشعة موثّق",
  "referral.create": "إحالة مريض إلى أخصائي",
  "referral.complete": "إغلاق إحالة بنتيجتها",
  "referral.cancel": "إلغاء إحالة بسببها",
  "referral.accept": "قبول إحالة داخلية",
  "referral.decline": "الاعتذار عن إحالة داخلية بسببه",
  "referral.schedule": "حجز موعد إحالة داخلية",
  "referral.return": "اطّلاع المحيل على نتيجة الإحالة",
  "referral.arrive": "وصول مريض الإحالة الداخلية",
  "referral.progress": "بدء علاج الإحالة الداخلية بتوقيع زيارتها",
  "referral.unschedule": "عودة الإحالة لانتظار الحجز (أُلغي موعدها أو لم يحضر)",
  "case.create": "فتح حالة تخصصية",
  "case.status": "تغيير حالة تخصصية",
  "case.responsibility_change": "تغيير الطبيب المسؤول عن الحالة",
  "problem.create": "تسجيل مشكلة في قائمة المشاكل",
  "problem.status": "تغيير حالة مشكلة",
  "endo.open": "فتح نوبة علاج جذور",
  "endo.visit_save": "حفظ سجل زيارة علاج جذور",
  "endo.addendum": "ملحق على سجل علاج جذور موقَّع",
  "endo.status": "تغيير حالة علاج جذور",
  "endo.crown": "قرار التاج بعد علاج الجذور",
  "plan.item_case": "ربط بند خطة بحالة أو تغيير أولويته",
  "plan.item_add": "إضافة بند إلى خطة علاج",
  "plan.item_update": "تعديل بند خطة علاج",
  "plan.item_remove": "حذف بند من خطة علاج",
  "plan.dependency_add": "إضافة اعتماد بين بندين",
  "plan.dependency_remove": "إزالة اعتماد بين بندين",
  "plan.dependency_override": "متابعة بندٍ قبل اكتمال ما يتطلبه (بسبب)",
  "family.create": "إنشاء عائلة",
  "family.link": "ربط مريض بعائلة أو تغيير صلته",
  "family.unlink": "فكّ مريض من عائلته",
  "family.guarantor": "تعيين ضامن العائلة أو تغييره",
  "family.rename": "تعديل اسم العائلة أو ملاحظتها",
  "backup.full_download": "تنزيل نسخة كاملة (بيانات وأشعّة)",
  "backup.complete": "اكتمال بثّ نسخة كاملة",
  "backup.device_restore": "استعادة نسخة من الجهاز إلى هدف معزول",
  "diagnosis.create": "فتح نسخة تشخيص",
  "ortho.book_next": "حجز جلسة التقويم القادمة",
  "ortho.baseline": "تسجيل حالة تقويم سابقة (قبل النظام)",
  "ortho.workspace_update": "حفظ مراجعة سجل حالة التقويم",
  "ortho.access_denied": "رفض الوصول لسجل التقويم",
  "ortho.presentation_export": "تصدير عرض حالة التقويم",
  "ortho.case_create": "فتح حالة تقويم",
  "ortho.strategy_revision": "توثيق مراجعة خطة الحالة التقويمية",
  "ortho.assessment.append": "حفظ مراجعة تقييم وقياسات الحالة التقويمية",
  "visit.create": "فتح زيارة اليوم",
  "service_material.set": "ربط خدمة بمادة استهلاك",
  "service_material.remove": "إزالة ربط خدمة بمادة",
  "recall.contact": "متابعة مريض (موعد فائت أو انقطاع)",
  "plan.installment_reminder": "تنبيه مريض بقسط مستحق",
  "ortho.adjustment": "تسجيل شدّة تقويم",
  "ortho.plan_link": "ربط حالة التقويم باتفاقها المالي",
  "ortho.responsible_doctor": "تعيين الطبيب المسؤول عن حالة التقويم",
  "ortho.billing_decision": "قرار فوترة شدّة خارج العقد",
  "appointment.create": "حجز موعد",
  "appointment.capacity_override": "تجاوز منع السعة",
  "appointment.reschedule": "نقل موعد",
  "planned_visit.rebook": "إعادة حجز جلسة مخطَّطة",
  "appointment_service.create": "إنشاء خدمة موعد",
  "appointment_service.update": "تعديل خدمة موعد",
  "appointment_service.activate": "تفعيل خدمة موعد",
  "appointment_service.deactivate": "تعطيل خدمة موعد",
  "waiting_list.add": "إضافة إلى قائمة الانتظار",
  "waiting_list.contact": "تسجيل محاولة اتصال بمنتظِر",
  "waiting_list.update_preferences": "تعديل تفضيلات انتظار",
  "waiting_list.priority_change": "تغيير أولوية منتظِر",
  "waiting_list.book": "تحويل انتظار إلى موعد",
  "waiting_list.offer": "نداء منتظِر على مكانٍ شاغر",
  "waiting_list.resolve": "إغلاق انتظار",
  "provider_block.create": "حجب وقت طبيب",
  "provider_block.cancel": "إلغاء حجب طبيب",
  "appointment.update": "تعديل حالة موعد",
  "lab_order.create": "إنشاء أمر معمل",
};

/**
 * الأفعال التي تستحق **انتباهًا** عند المراجعة.
 *
 * ليست «مشبوهة» — هي التي يُسأل عنها أولًا حين يُراجَع شهر. وتمييزها في الشاشة يوفّر
 * على المالك قراءة ألف سطر ليصل إلى العشرة التي تهمّه.
 */
export const SENSITIVE_ACTIONS: AuditAction[] = [
  "hr.contract.trash", "hr.contract.restore",
  "appointment.capacity_override",
  "appointment_service.create", "appointment_service.update",
  "appointment_service.activate", "appointment_service.deactivate",
  "system.reset",
  "patient.import", "legacy.import",
  "invoice.cancel", "invoice.correct", "invoice.status", "plan.status",
  "party_opening.create", "party_opening.adjust", "party_advance.create", "party_advance.void", "payment.refund", "payment.correct", "expense.void", "expense.rate_override", "expense.prepayment", "opening_balance.set", "opening_balance.clear",
  "legacy_treatment.create", "legacy_treatment.void",
  "journal.manual", "fx.revalue", "settings.update", "user.create", "user.update",
  "clinic_settings.update", "clinic_settings.reset",
  "clinic_settings.secret.replace", "clinic_settings.secret.remove",
  "user.disable", "doctor.permissions.update", "user.finance-permissions.update", "user.role-permissions.update", "user.module-visibility.update", "user.full-backup-permission.update", "doctor.commission.update",
  "commission.case_override.set", "commission.case_override.void",
  "backup.download", "export.download", "document.reprint",
  "document.restore", "document.permanent_purge_pending", "document.permanent_purge", "document.permanent_purge_failed",
  "visit.addendum", "visit.clearance_bypass", "ai.settings.update", "ai.provider.save", "ai.provider.delete",
  "owner_identity.enroll", "owner_identity.enroll_rejected", "patient_numbering.activation_blocked",
  "owner_identity.clinician_link", "owner_identity.clinician_unlink", "user.protected_owner.denied",
  "ortho.privacy.update", "ortho.diagnosis.approve", "ortho.plan.approve", "ortho.ceph.approve", "ortho.consent.update",
  "portal.settings.update", "portal.staff_grant.update", "portal.account.in_person_reset_issued", "portal.account.disabled", "portal.account.locked",
  "portal.admin_preview.start",
];

export function isSensitive(action: AuditAction): boolean {
  return SENSITIVE_ACTIONS.includes(action);
}

export interface AuditEntry {
  id: number;
  action: AuditAction;
  /** نوع الكيان ورقمه: `invoice/42` — فيُعرف على ماذا وقع الفعل. */
  entity: string | null;
  entityId: string | null;
  /** وصفٌ عربي جاهز للقراءة: السجل يُقرأ في لحظة توتّر لا في وقت فراغ. */
  summary: string;
  /** ما تغيّر — بلا أسرار ولا بيانات حسّاسة. */
  details: Record<string, unknown> | null;
  actor: string;
  actorRole: string | null;
  createdAt: string;
  /** (P3-5) عنوان الجهاز — خلف وسيطٍ موثوق وحده؛ null لما قبله أو بلا وسيط. */
  sourceIp?: string | null;
  /** (P3-5) المتصفح/الجهاز كما أعلن نفسه. */
  userAgent?: string | null;
}

/**
 * ينظّف التفاصيل قبل الحفظ.
 *
 * السجل يُقرأ ويُصدَّر ويُطبع، فما يدخله يخرج منه. وكلمة سرّ أو رمز جلسة يتسرّب إلى
 * سطر تدقيق يبقى فيه إلى الأبد — والسجل نفسه لا يُحذف منه شيء، فلا سبيل لسحبه.
 */
const SECRET_KEYS = /pass|secret|token|hash|كلمة|سر|رمز/i;

export function sanitizeDetails(
  input: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!input) return null;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SECRET_KEYS.test(key)) continue;
    if (value === undefined) continue;
    if (typeof value === "string" && value.length > 300) {
      clean[key] = `${value.slice(0, 300)}…`;
      continue;
    }
    clean[key] = value;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/** وصفٌ مختصر لسطر التدقيق — يُبنى مرة ويُخزَّن، فلا يتغيّر معناه بتغيّر الكود. */
export function describeAudit(
  action: AuditAction,
  entityLabel?: string | null,
): string {
  const base = AUDIT_LABEL[action];
  return entityLabel ? `${base} — ${entityLabel}` : base;
}

