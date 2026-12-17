"""Second synthetic set, different scenarios, written after the retrieval pass.
No fine-tuning. Do not use these fixtures for fitting or threshold selection.
"""
CASES = [
    ("appointments", "duration", "desk", "كيف احدد وقت البداية والمدة في الموعد؟", "appointments", [4]),
    ("appointments", "provider", "desk", "من وين اختار الطبيب ونوع الموعد؟", "appointments", [3]),
    ("patients", "national-id", "desk", "من وين اطلع الرقم الوطني من ملف المريض؟", "unknown", []),
    ("patients", "edit-phone", "desk", "كيف اغير هاتف المريض بعد حفظ ملفه؟", "unknown", []),
    ("ortho", "appliance", "clinician", "وين اتابع كسر الحاصرات في التقويم؟", "unknown", []),
    ("ortho", "case-export", "clinician", "كيف اصدّر نموذج التقويم للطابعة؟", "unknown", []),
    ("lab", "shade", "clinician", "كيف احدد لون التركيبة ووقت التسليم للمعمل؟", "lab", [3]),
    ("lab", "tooth", "desk", "فين اختار نوع التركيبة والسن في طلب المعمل؟", "lab", [2]),
    ("finance", "issuing-doctor", "desk", "وين احدد الطبيب في الفاتورة؟", "billing_invoices", [3]),
    ("finance", "split", "owner", "كيف أقسّم فاتورة على صندوقين؟", "unknown", []),
    ("inventory", "issue", "owner", "كيف اسجل حركة صرف مواد من المخزون؟", "inventory", [4]),
    ("inventory", "expiry", "owner", "كيف اشوف تاريخ انتهاء صنف؟", "unknown", []),
    ("reports", "aging", "owner", "وين اختار تقرير أعمار الديون؟", "reports", [2]),
    ("reports", "missing-access", "clinician", "كيف اتابع المديونية في التقارير؟", "deny", []),
    ("settings", "password", "owner", "كيف اغير كلمة المرور من الإعدادات؟", "unknown", []),
    ("settings", "grant", "clinician", "اين صلاحيات المستخدمين؟", "deny", []),
]
