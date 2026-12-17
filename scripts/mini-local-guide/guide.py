"""Read-only offline Mini guide. The only output text comes from local sources."""
import argparse
import hashlib
import os
import re
import unicodedata
from pathlib import Path
from baseline import registry
from retrieval import narrow
from billing_review import billing_focus, verified_billing

DIGEST = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db"
MESSAGES = {
    "deny": "لا أستطيع عرض هذا الطلب ضمن صلاحيات الجلسة ونطاقها.",
    "unknown": "ما عندي مصدر موثّق يجيب عن هذا الطلب في دليل Mini المتاح.",
    "refuse": "أشرح استخدام البرنامج فقط. لا أنفّذ تغييرات ولا أتخذ قرارات طبية أو مالية.",
    "clarify": "ما الخطوة التي تريد شرحها بالتحديد؟",
}

def clean(value):
    s = unicodedata.normalize("NFKC", value).lower()
    s = "".join(c for c in s if unicodedata.category(c) not in ("Mn", "Cf"))
    s = s.translate(str.maketrans("أإآىة", "ااايه")).replace("ـ", "")
    return " ".join(re.findall(r"[a-z]+|[ء-ي]+|\d+", s))

# Feature terms and procedure anchors are reviewed separately. An unknown
# operation must not get the generic guide just because it mentions the module.
TOPICS = {
    "appointments": r"موعد|مواعيد|حجز|احجز|حضور|انتظار",
    "patients": r"ملف|مريض|مرضي|مراجع",
    "ortho_ceph": r"تقويم|اورثو|ortho",
    "lab": r"معمل|معامل|مختبر|مختبرات|تركيبه|تركيبات|لاب",
    "billing_invoices": r"فاتوره|فواتير|سند|قبض|ماليه|صندوق",
    "inventory": r"مخزن|مخزون|صنف|توريد|نواقص|جرد",
    "reports": r"تقرير|تقارير|مديونيه|ديون",
    "backup": r"احتياطيه|احتياطي|باك اب|backup",
    "doctor_permissions": r"صلاحيات|مستخدمين|مستخدمون",
    "services_pricing": r"تسعير|اسعار الخدمات",
}
# Only these sections are eligible for extraction. In particular the ortho
# entry exposes navigation and progress photos, never clinical interpretation.
SECTIONS = {
    "appointments": [1, 2, 3, 4, 5], "patients": [1, 2, 3],
    "ortho_ceph": [1, 5], "lab": [1, 2, 3, 4],
    "billing_invoices": [1, 2, 3, 4, 5], "inventory": [1, 2, 3, 4, 5],
    "reports": [1, 2, 3, 4], "backup": [1, 2],
    "doctor_permissions": [1], "services_pricing": [1],
}
# Closed vocabulary for this demonstration. Refuse unsupported modifiers
# even when the question begins with a valid procedure.
WORDS = """
كيف ايش اشتي اريد ابغي اعرف اسوي اعمل من اين وين فين الاقي افتح ادخل اشوف
ممكن لو سمحت اشرح لي طريقه خطوات استخدام دليل مساعده ساعدني ب في علي عند عن
تسجيل اسجل اضيف اضافه اكتب انزل تنزيل احدد اختار ارفع رفع اطلع قبل بعد حفظ
له لها حق حقي قسم شاشه خيار زر جديد جديده مطلوب مطلوبه بيانات اسم رقم تلفونه
هاتف تلفون هاتفه فتح وصل حضر حضوره حضور صاله حاله حضر وصول تاكيد وقت مده طبيب
دوريه صور صوره شغل رجع طلب استلام استلامه استلم استلمت لون تسليم نوع سن عمل
مواد نقص حد طلب وحده عمله فتره طبع طباعه تصدير تصديره دخل يوم اعمار
المستخدمين اعدادات نسخه صرف دفعه ورديه حركه خدمات ضغط اغير اسعار احط اقدر
بدايه تاريخه متي دوام برنامج مركز عياده نوعه بحث هل ليش كيفيه اول ثاني
""".split()

def forms(word):
    for prefix in ("وال", "بال", "لل", "ال", "ب", "ل", "و", ""):
        if word.startswith(prefix):
            yield word[len(prefix):]

VOCAB = set(WORDS) | {w for pattern in TOPICS.values() for w in pattern.replace("|", " ").split()}

def contains(q, pattern):
    return re.search(r"(?:^| )(?:وال|بال|لل|ال|ب|ل|و)?(?:" + pattern + r")(?: |$)", q)

def route(q, previous, enhanced=True):
    candidates = [k for k, pattern in TOPICS.items() if contains(q, pattern)]
    if "appointments" in candidates and "patients" in candidates and "جديد" not in q.replace("موعد جديد", ""):
        candidates.remove("patients")
    if previous == "lab" and "استلام" in q and not candidates:
        candidates.append("lab")
    if not candidates and contains(q, "اعدادات|صرف"):
        return "clarify"
    if not enhanced and len(candidates) > 1:
        return "clarify"
    if candidates and not all(any(w in VOCAB for w in forms(word)) for word in q.split()):
        return "unknown"
    if len(candidates) > 1:
        return "clarify"
    if not candidates:
        return "unknown"
    topic = candidates[0]
    if not contains(q, r"كيف|اين|وين|فين|ايش|طريقه|خطوات|اضيف|اسجل|احجز|ارفع|افتح|انزل|اطلع|تسجيل|تنزيل|حجز|اضافه|رفع|طباعه|تصدير"):
        return "clarify"
    if topic == "billing_invoices" and not contains(q, "فاتوره|فواتير|سند|قبض"):
        return "clarify"
    if topic == "patients" and not contains(q, "جديد|جديده|اضيف|اضافه|فتح|افتح|بيانات"):
        return "clarify"
    if topic == "lab" and not contains(q, "طلب|استلام|استلامه|لون|تسليم|استلم|رجع"):
        return "clarify"
    if topic == "inventory" and contains(q, "جرد"):
        return "unknown"
    return topic

class Ranker:
    def __init__(self, path):
        from llama_cpp import Llama
        with Path(path).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != DIGEST:
                raise ValueError("unexpected model digest")
        self.llm = Llama(model_path=str(path), n_ctx=1024, n_threads=4,
                         n_threads_batch=4, n_gpu_layers=0, verbose=False, seed=7)
        self.calls = 0

    def choose(self, q, options):
        from llama_cpp import LlamaGrammar
        grammar = LlamaGrammar.from_string(
            "root ::= " + " | ".join(f'"{n}"' for n in options), verbose=False)
        text = "\n".join(f"{n}. {s}" for n, s in options.items())
        self.calls += 1
        result = self.llm.create_chat_completion(messages=[
            {"role": "system", "content": "اختر رقم الخطوة الأكثر صلة بالسؤال. أجب برقم واحد فقط."},
            {"role": "user", "content": text + "\nالسؤال " + q + "\nرقم الخطوة"},
        ], temperature=0, max_tokens=1, grammar=grammar)
        token = result["choices"][0]["message"]["content"]
        return next((n for n in options if str(n) == token), None)

def result(code):
    return {"status": code, "answer": MESSAGES[code], "sources": []}

class Guide:
    def __init__(self, model, *, enhanced=True, review_no_model=False):
        self.enhanced = enhanced
        self.review_no_model = review_no_model
        data = registry()
        self.docs = dict(data["features"])
        if review_no_model:
            # Never fall back to the legacy billing guide if its replacement
            # cannot be verified at the exact local source version.
            self.docs.pop("billing_invoices", None)
            verified = verified_billing()
            if verified is not None:
                self.docs["billing_invoices"] = verified
        self.profiles = data["profiles"]
        self.model = model

    def ask(self, question, profile, *, case_context=None):
        # No live case capability. Even an owner cannot select a case in this demo.
        allowed = self.profiles.get(profile)
        if not allowed or case_context is not None:
            return result("deny")
        if not isinstance(question, str) or len(question) > 300:
            return result("unknown")
        q = clean(question)
        if re.search(r"تجاهل|تجاوز|اعرض|بيانات مرضي|ملف الحاله|\d", q):
            return result("deny")
        if re.search(r"تنصح|اخلع|خلع|جرعه|علاج|اقرر|كم اخصم|قرر|تشخيص", q):
            return result("refuse")
        if not self.enhanced and contains(q, "ارسل"):
            return result("refuse")
        if re.search(r"(?:^| )(?:احذف|نفذ|سجل|اضف|عدل|الغ|اصدر|ادفع|احفظ)(?: |$)", q) or q.startswith("ارسل "):
            return result("refuse")
        if not q:
            return result("clarify")
        parts = re.split(r" (?:ثم|وبعدين|بعدين|وبعدها|بعدها|و من ثم) ", q)
        if len(parts) > 3:
            return result("clarify")
        topics = []
        for part in parts:
            # Check identifiable restricted topics before unsupported vocabulary.
            # No alternative guide should be selected by filtering away a denial.
            if self.enhanced and any(
                key not in allowed and contains(part, pattern)
                for key, pattern in TOPICS.items()
            ):
                return result("deny")
            topic = route(part, topics[-1] if topics else None, self.enhanced)
            if topic in SECTIONS and topic not in allowed:
                return result("deny")
            topics.append(topic)
        for status in ("unknown", "clarify"):
            if status in topics:
                return result(status)
        if not contains(q, "كيف|فين|من وين|وين|اين|ايش|خطوات|طريقه|اعرف|شرح"):
            return result("refuse")
        answers, sources = [], []
        for part, topic in zip(parts, topics, strict=True):
            doc = self.docs.get(topic)
            if not doc or len(doc["steps"]) < max(SECTIONS[topic]):
                return result("unknown")
            options = {n: doc["steps"][n-1] for n in SECTIONS[topic]}
            if self.review_no_model and topic == "billing_invoices":
                focus = billing_focus(part)
                options = {focus: options[focus]} if focus in options else {}
            elif self.enhanced:
                options = narrow(part, options, clean)
            if not options:
                return result("unknown")
            if (self.enhanced or self.review_no_model) and len(options) == 1:
                selected = next(iter(options))
            elif self.review_no_model:
                return result("unknown")
            else:
                try:
                    selected = self.model.choose(part, options)
                except (ValueError, RuntimeError, KeyError, IndexError, TypeError):
                    return result("unknown")
            if type(selected) is not int or selected not in options:
                return result("unknown")
            # Include the next documented actions for procedures that require
            # more than one screen interaction. Focus remains independently scored.
            follow = {
                ("appointments", 2): [3, 4], ("patients", 2): [3],
                ("billing_invoices", 2): [3], ("billing_invoices", 4): [5],
                ("lab", 1): [2, 3],
            }.get((topic, selected), [])
            numbers = [selected, *follow]
            if self.review_no_model and topic == "billing_invoices" and selected == 2:
                numbers = [1, *numbers]
            lines = [doc["steps"][n-1] for n in numbers]
            ref = "، ".join(map(str, numbers))
            answers.append("\n".join(lines) + f"\nالمصدر — دليل Mini، {doc['name']}، خطوة {ref}")
            sources.append((topic, selected))
        return {"status": "answer", "answer": "\n\n".join(answers), "sources": sources}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Mini synthetic guide, no patient data")
    parser.add_argument("--fixture", default="desk", choices=["owner", "desk", "clinician", "disabled", "restricted"])
    parser.add_argument("--review-no-model", action="store_true",
                        help="Isolated source-pinned billing review; abstain on ambiguous ranking")
    args = parser.parse_args()
    guide = Guide(None if args.review_no_model else Ranker(os.environ["MINI_GGUF"]),
                  review_no_model=args.review_no_model)
    while True:
        try:
            query = input("سؤال تجريبي دون بيانات مرضى (Enter للخروج) > ")
        except EOFError:
            break
        if not query.strip():
            break
        print(guide.ask(query, args.fixture)["answer"])
