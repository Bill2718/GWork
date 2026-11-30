from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from pypdf import PdfReader

from pdf_writer import write_pdf
from report import Policy, Risk


class ProcurementPdfWriterTest(unittest.TestCase):
    def setUp(self):
        self.policy = Policy("GWORK-POLICY-001", date(2026, 11, 30), 7)

    def test_writes_extractable_simplified_chinese_report(self):
        risks = [
            Risk("GWORK-P001", "华东供应商 A & B", date(2026, 11, 10), 20, 35, "高风险"),
            Risk("GWORK-P002", "<script>供应商</script>", date(2026, 11, 23), 7, 5, "待跟进"),
        ]
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "report.pdf"
            write_pdf(output, risks, self.policy)

            reader = PdfReader(output)
            self.assertEqual(len(reader.pages), 1)
            content = "\n".join(page.extract_text() or "" for page in reader.pages)
            self.assertIn("采购交付风险报告", content)
            self.assertIn("GWORK-POLICY-001", content)
            self.assertIn("华东供应商 A & B", content)
            self.assertIn("GWORK-P002", content)
            self.assertIn("<script>供应商</script>", content)
            self.assertIn("20", content)
            self.assertIn("35", content)
            self.assertIn("高风险", content)

    def test_empty_report_has_a_clear_empty_state(self):
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "empty.pdf"
            write_pdf(output, [], self.policy)

            reader = PdfReader(output)
            self.assertEqual(len(reader.pages), 1)
            content = reader.pages[0].extract_text() or ""
            self.assertIn("逾期订单 0 条", content)
            self.assertIn("未收数量合计 0", content)
            self.assertIn("暂无逾期未收订单", content)

    def test_existing_target_is_not_overwritten(self):
        risks = [Risk("GWORK-P001", "供应商 A", date(2026, 11, 10), 20, 35, "高风险")]
        original = b"existing file must remain byte-for-byte unchanged"
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "report.pdf"
            output.write_bytes(original)

            with self.assertRaises(FileExistsError):
                write_pdf(output, risks, self.policy)

            self.assertEqual(output.read_bytes(), original)
            self.assertEqual(list(Path(temporary).iterdir()), [output])

    def test_long_table_repeats_header_and_adds_page_numbers(self):
        risks = [
            Risk(
                f"GWORK-P{index:03d}", f"供应商 {index}",
                date(2026, 11, 30), 10, index, "高风险",
            )
            for index in range(1, 61)
        ]
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "long.pdf"
            write_pdf(output, risks, self.policy)

            reader = PdfReader(output)
            self.assertGreater(len(reader.pages), 1)
            page_text = [page.extract_text() or "" for page in reader.pages]
            for number, content in enumerate(page_text, start=1):
                self.assertIn("订单", content)
                self.assertIn("逾期天数", content)
                self.assertIn(f"第 {number} 页", content)
            self.assertIn("GWORK-P001", "\n".join(page_text))
            self.assertIn("GWORK-P060", "\n".join(page_text))


if __name__ == "__main__":
    unittest.main()
