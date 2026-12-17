"""Source-pinned, read-only billing guide for the isolated Mini experiment."""
import hashlib
import re
from pathlib import Path

# Exact Git blobs at the frozen Staging reference; no application import.
BLOBS = {
    "app/patients/[id]/page.tsx": "5cbd0a3fabd1e8d3dd6139a41e33180b201c960e",
    "components/PatientLedger.tsx": "da188aa55f9b64f4dbebf9780eb9df735827b8ef",
    "components/TreatmentEntryChoice.tsx": "8b8d8596f0461810045dd33fe29f9d46f6d119d8",
    "app/finance/page.tsx": "a203ca047ff8765fe3c020225e9bba0a8df23d99",
    "components/finance/FinanceKpis.tsx": "f0af7b18c98ee44d33191d5dcf73aed5e586d21d",
    "components/finance/QuickCollectModal.tsx": "83c05ab2cfc8278c2403032dff1f06d34c9f33de",
    "components/CollectPaymentModal.tsx": "45e2e3b4f0af8294d1916dce6ad66799e534a3e9",
}

STEPS = [
    "افتح ملف المريض المصرّح لك به وانتقل إلى «الحساب».",
    "من الحساب اختر «فاتورة / اتفاق علاج» ثم «العلاج الجديد»، إذا كانت العملية متاحة لك ولا يوجد طلب سابق غير محسوم.",
    "في نموذج «فاتورة واتفاق علاج جديد»، راجع العملة والخدمات والأسنان والطبيب المكلّف بالبند والأسعار والخصم المصرّح به؛ ثم راجع المعاينة قبل «احفظ الفاتورة». حفظ الفاتورة لا يعني التحصيل.",
    "إذا كان التحصيل مصرحاً ومتاحاً في شاشة المالية، افتح «سند قبض سريع»، اختر المريض المصرّح به، ثم حدّد هدف التسوية والمبلغ والعملة وطريقة الدفع في «تحصيل دفعة». السعودي والدولار يحتاجان هدف تسوية بنفس العملة. نفّذ التسجيل من الواجهة فقط.",
    "قبل تسجيل الدفعة، تحقّق من حالة الوردية وتوفر التحصيل؛ لا تبدأ تحصيلاً إذا كانت الحالة غير متاحة. حفظ الفاتورة وحده ليس سند قبض.",
]


def git_blob(data):
    data = data.replace(b"\r\n", b"\n")
    return hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()


def matches_sources(root, expected=BLOBS):
    try:
        return all(git_blob((root / path).read_bytes()) == digest for path, digest in expected.items())
    except OSError:
        return False


def verified_billing(root=None):
    root = Path(__file__).resolve().parents[2] if root is None else Path(root)
    if not matches_sources(root):
        return None
    return {"name": "الحساب والتحصيل — PatientLedger / TreatmentEntryChoice / FinanceKpis / CollectPaymentModal (2052e174)",
            "steps": list(STEPS)}


# Explicit procedure phrases only. Unsupported modifiers never inherit a
# generic invoice response. Input has already passed the Guide role/scope gate.
_PREFIX = r"(?:(?:كيف|وين|فين|من وين|من فين|اين|ايش) )?"
_INVOICE = r"(?:ال)?فاتوره"
_RECEIPT = r"(?:ال)?سند (?:ال)?قبض"
_RULES = (
    (5, r"ايش المطلوب قبل حفظ سند قبض(?: في الصندوق)?"),
    (3, _PREFIX + r"(?:احدد|اختار) (?:ال)?طبيب(?: المعالج)? (?:في |ب)" + _INVOICE),
    (2, _PREFIX + r"(?:اطلع|اعمل|اسوي|افتح|اضيف) " + _INVOICE + r"(?: (?:ال)?جديده)?"),
    (4, _PREFIX + r"(?:اسجل|اعمل|اسوي|اطلع|افتح) " + _RECEIPT + r"(?: جديد)?"),
)


def billing_focus(normalized):
    matches = [number for number, pattern in _RULES if re.fullmatch(pattern, normalized)]
    return matches[0] if len(matches) == 1 else None
