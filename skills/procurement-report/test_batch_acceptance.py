import tempfile
import unittest
from pathlib import Path

from batch_acceptance import assert_rendered_content
from reportlab.pdfgen.canvas import Canvas


class BatchAcceptanceTests(unittest.TestCase):
    def make_pdf(self, path, text):
        canvas = Canvas(str(path))
        canvas.drawString(72, 720, text)
        canvas.save()

    def test_rendered_content_requires_every_expected_order_id(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rendered.pdf"
            self.make_pdf(path, "GWORK-P001 GWORK-P002")

            result = assert_rendered_content(path, ["GWORK-P001", "GWORK-P002"])

            self.assertTrue(result["passed"])
            self.assertEqual(result["matchedRiskIds"], 2)

    def test_rendered_content_fails_when_an_order_id_is_missing(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rendered.pdf"
            self.make_pdf(path, "GWORK-P001")

            with self.assertRaisesRegex(AssertionError, "lost 1 expected order IDs"):
                assert_rendered_content(path, ["GWORK-P001", "GWORK-P002"])


if __name__ == "__main__":
    unittest.main()
