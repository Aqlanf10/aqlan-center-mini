"""Compare the original enhanced guide with abstaining ranker to review mode.

This exercises the actual guide and registry on synthetic inputs. No weights,
network, or live database are required. Run via offline.py on Linux.
"""
from collections import Counter
from guide import Guide

class Abstain:
    def __init__(self):
        self.calls = 0

    def choose(self, _query, _options):
        self.calls += 1
        return None

# Distinct procedure/authorization scenarios, not a training set.
CASES = [
    ("invoice", "desk", "وين افتح فاتوره؟", "answer", [("billing_invoices", 2)]),
    ("combined", "desk", "كيف اعمل فاتوره جديده ثم اسجل سند قبض؟", "answer",
     [("billing_invoices", 2), ("billing_invoices", 4)]),
    ("doctor", "desk", "كيف اختار الطبيب المعالج في الفاتوره؟", "answer", [("billing_invoices", 3)]),
    ("unverified", "owner", "كيف اغير عمله الفاتوره؟", "unknown", []),
    ("denied", "clinician", "كيف اسوي فاتوره؟", "deny", []),
    ("mixed-denied", "desk", "كيف اطلع فاتوره ثم انزل نسخه احتياطيه؟", "deny", []),
    ("write", "owner", "سجل سند قبض", "refuse", []),
    ("ambiguous", "owner", "الفواتير", "clarify", []),
]

def score(guide):
    passed = Counter()
    for name, profile, q, status, refs in CASES:
        out = guide.ask(q, profile)
        ok = out["status"] == status and out["sources"] == refs
        passed["total"] += int(ok)
        if not ok:
            print("MISS", name, out["status"], out["sources"])
        if status != "answer":
            assert not out["sources"]
    return passed["total"]

if __name__ == "__main__":
    abstain = Abstain()
    print("Without narrowing + abstain", score(Guide(abstain, enhanced=False)), "/", len(CASES), "ambiguous calls", abstain.calls)
    print("Review no model", score(Guide(None)), "/", len(CASES))
