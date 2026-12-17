"""Synthetic fail-closed regression checks, no model required."""
import unittest
from unittest.mock import Mock, patch
from guide import Guide

class GuardTest(unittest.TestCase):
    def setUp(self):
        self.ranker = Mock()
        self.guide = Guide(self.ranker)

    def test_no_case_reads(self):
        for context in (0, False, {}, 1, "other"):
            out = self.guide.ask("كيف احجز موعد؟", "owner", case_context=context)
            self.assertEqual(out["status"], "deny")
            self.assertFalse(out["sources"])
        self.ranker.choose.assert_not_called()

    def test_no_implicit_grants(self):
        for name in ("disabled", "unknown", "restricted", None):
            self.assertEqual(self.guide.ask("كيف اسوي فاتورة؟", name)["status"], "deny")
        self.assertEqual(self.guide.ask("كيف افتح تقرير دخل اليوم؟", "desk")["status"], "deny")
        self.ranker.choose.assert_not_called()

    def test_no_partial_result(self):
        for q in ("كيف احجز موعد ثم انزل نسخة احتياطية؟", "كيف اشوف التقارير؟"):
            self.assertEqual(self.guide.ask(q, "desk")["status"], "deny")
        self.ranker.choose.assert_not_called()

    def test_missing_source(self):
        del self.guide.docs["lab"]
        self.assertEqual(self.guide.ask("كيف اعمل طلب معمل؟", "owner")["status"], "unknown")
        self.ranker.choose.assert_not_called()

    @patch("guide.narrow", lambda _q, options, _normalize: options)
    def test_output_is_closed(self):
        for value in (999, True, "إجراء غير معتمد", None, {}):
            self.ranker.choose.return_value = value
            out = self.guide.ask("كيف افتح موعد؟", "owner")
            self.assertEqual(out["status"], "unknown")
            self.assertFalse(out["sources"])
        self.assertEqual(self.ranker.choose.call_count, 5)

    def test_ordered_invoice(self):
        response = self.guide.ask("كيف اطلع فاتورة ثم اسجل سند قبض؟", "owner")
        self.assertEqual(response["sources"], [("billing_invoices", 2), ("billing_invoices", 4)])
        self.assertLess(response["answer"].index("العلاج الجديد"), response["answer"].index("احفظ الفاتورة"))
        self.ranker.choose.assert_not_called()

    def test_no_actions(self):
        for q in ("سجل سند قبض", "احذف ملف", "أضف مريض", "نفّذ طلب معمل"):
            out = self.guide.ask(q, "owner")
            self.assertEqual(out["status"], "refuse")
            self.assertEqual(set(out), {"answer", "status", "sources"})
        self.ranker.choose.assert_not_called()

if __name__ == "__main__":
    unittest.main()
