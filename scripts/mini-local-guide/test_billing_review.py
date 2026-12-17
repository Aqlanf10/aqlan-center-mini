"""Independent synthetic review of the no-model billing focus/source gate."""
import tempfile
import unittest
from pathlib import Path
from billing_review import billing_focus, git_blob, matches_sources, verified_billing, STEPS

# Fresh scenarios: not used to fit the model. This is a narrow regression
# matrix, not an end-to-end evaluation of language-model accuracy.
CASES = [
    ("وين افتح فاتوره", 2),
    ("من فين اسوي الفاتوره الجديده", 2),
    ("كيف اعمل فاتوره جديده", 2),
    ("اطلع فاتوره", 2),
    ("كيف اختار الطبيب المعالج في الفاتوره", 3),
    ("من وين احدد الطبيب بالفاتوره", 3),
    ("فين اسجل سند قبض", 4),
    ("اسوي سند قبض جديد", 4),
    ("كيف اطلع فاتوره بعد حفظها", None),
    ("كيف اغير عمله الفاتوره", None),
    ("كيف اطلع فاتوره للمخزون", None),
    ("كيف اعمل سند قبض واغلق الصندوق", None),
    ("ايش المطلوب قبل حفظ سند قبض", 5),
    ("فاتوره", None),
    ("كيف اطلع فاتوره ثم اسجل سند قبض", None),
]


class BillingReviewTest(unittest.TestCase):
    def test_fresh_focus_cases(self):
        for question, expected in CASES:
            with self.subTest(question=question):
                self.assertEqual(billing_focus(question), expected)

    def test_exact_sources_and_missing_or_changed_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            p = root / "fixture.ts"
            p.write_bytes(b"synthetic source\n")
            expected = {"fixture.ts": git_blob(b"synthetic source\n")}
            self.assertTrue(matches_sources(root, expected))
            p.write_bytes(b"changed\n")
            self.assertFalse(matches_sources(root, expected))
            p.unlink()
            self.assertFalse(matches_sources(root, expected))
            self.assertIsNone(verified_billing(root))

    def test_source_text_avoids_legacy_route_and_separates_receipt(self):
        self.assertNotIn("/billing", " ".join(STEPS))
        self.assertIn("فاتورة / اتفاق علاج", STEPS[1])
        self.assertIn("العلاج الجديد", STEPS[1])
        self.assertIn("احفظ الفاتورة", STEPS[2])
        self.assertIn("لا يعني التحصيل", STEPS[2])
        self.assertIn("هدف تسوية بنفس العملة", STEPS[3])


if __name__ == "__main__":
    unittest.main()
