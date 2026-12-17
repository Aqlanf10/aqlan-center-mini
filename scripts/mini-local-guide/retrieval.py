"""Arabic term matching against actual guide steps, with dialect equivalents."""
import re
import math
from collections import Counter

# Normalized lexical concepts, shared across modules. No question strings.
GROUPS = """
حجز احجز يحجز الحجوزات
وصل وصول حضر حضور حضوره الصاله انتظار
ابدأ جديد جديده اضيف اضافه
بيانات اسم الرباعي جنس ميلاد
هاتف تلفونه تلفون رقم
صور صوره ارفع رفع معرض
شاشه قسم القائمه
استلام استلامه استلم رجع المستلم
لون الوان vita
قبض دفعه دفع سداد
وردية صندوق مفتوحه
حفظ قبل
نواقص نقص نفاد
توريد شراء
طباعه طبع
تصدير تصديره
تنزيل انزل
فتره تاريخ الزمنيه
"""
def stem(w):
    return re.sub(r"^(?:وال|بال|لل|ال)", "", w.replace("ة", "ه").replace("أ", "ا"))

SYNONYMS = {stem(w): stem(row.split()[0]) for row in GROUPS.strip().splitlines() for w in row.split()}
STOP = set("كيف طريقه استخدام في الى علي من وين اين ايش فين عن له هل المطلوب ثم ف اذا و اسجل افتح احط".split())

def terms(text):
    tokens = []
    for word in text.split():
        if word in STOP:
            continue
        w = stem(word)
        tokens.append(SYNONYMS.get(w, w))
    return set(tokens)

def narrow(query, options, normalize):
    """Prefer rare matching terms and UI labels. Keep close candidates for Qwen."""
    documents = {i: terms(normalize(s)) for i, s in options.items()}
    labels = {i: terms(normalize(" ".join(re.findall("«([^»]+)»", s))))
              for i, s in options.items()}
    counts = Counter(t for doc in documents.values() for t in doc)
    query_terms = terms(query)
    # Distinguish the action from the enclosing module. A screen name in
    # the question should not dominate the specific field the user requests.
    headings = terms(normalize(" ".join(re.findall("«([^»]+)»", options.get(1, "")))))
    specifics = set("بيانات هاتف نواقص ورديه وصل فتره استلام صور طباعه تصدير".split())
    scores = {}
    for i, doc in documents.items():
        scores[i] = sum((1 + math.log((1+len(options))/(1+counts[t]))) *
                        (1.4 if t in labels[i] else 1) *
                        (2.5 if t in specifics else 1) *
                        (0.45 if t in headings and len(query_terms) > 1 else 1)
                        for t in query_terms & doc)
    top = max(scores.values())
    if not top:
        return {}
    return {i: s for i, s in options.items() if scores[i] >= 0.80*top}
