from datetime import date, timedelta
import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from docx import Document
from docx.oxml.ns import qn

from report import Policy, Risk
from docx_writer import write_docx


def sample_risk(index):
    return Risk(
        id=f"GWORK-P{index:03d}",
        supplier=f"供应商 {index:03d}",
        promised_date=date(2026, 11, 30) - timedelta(days=index + 1),
        days=index + 1,
        quantity=index + 10,
        level="高风险" if index % 2 == 0 else "待跟进",
    )


class DocxWriterTest(unittest.TestCase):
    def setUp(self):
        self.policy = Policy("GWORK-POLICY-001", date(2026, 11, 30), 7)

    def test_writes_editable_summary_and_detail_table(self):
        risks = [sample_risk(1), sample_risk(8)]
        with TemporaryDirectory() as temp:
            path = Path(temp) / "report.docx"
            self.assertEqual(write_docx(path, risks, self.policy), path)

            document = Document(path)
            self.assertIn("采购交付风险报告", document.paragraphs[0].text)
            self.assertIn("统计日期 2026-11-30", document.paragraphs[1].text)
            self.assertIn("GWORK-POLICY-001", document.paragraphs[1].text)
            self.assertIn("数据范围", document.paragraphs[-1].text)
            self.assertEqual(len(document.tables), 2)

            summary = document.tables[0]
            self.assertEqual([cell.text for cell in summary.rows[0].cells], [
                "逾期订单数", "2", "未收数量合计", "29",
            ])
            detail = document.tables[1]
            self.assertEqual([cell.text for cell in detail.rows[0].cells], [
                "订单", "供应商", "承诺日期", "逾期天数", "未收数量", "风险",
            ])
            self.assertEqual([row.cells[0].text for row in detail.rows[1:]], [risk.id for risk in risks])
            self.assertIsNotNone(detail.rows[0]._tr.trPr.find(qn("w:tblHeader")))
            self.assertIn("PAGE", document.sections[0].footer._element.xml)

    def test_empty_risks_produce_valid_report(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "empty.docx"
            write_docx(path, [], self.policy)
            document = Document(path)
            self.assertEqual(document.tables[0].cell(0, 1).text, "0")
            self.assertEqual(document.tables[0].cell(0, 3).text, "0")
            self.assertEqual(len(document.tables[1].rows), 1)

    def test_long_table_repeats_header_and_keeps_rows_unsplit(self):
        risks = [sample_risk(index) for index in range(1, 121)]
        with TemporaryDirectory() as temp:
            path = Path(temp) / "long.docx"
            write_docx(path, risks, self.policy)
            document = Document(path)
            detail = document.tables[1]
            self.assertEqual(len(detail.rows), len(risks) + 1)
            self.assertIsNotNone(detail.rows[0]._tr.trPr.find(qn("w:tblHeader")))
            for row in detail.rows:
                self.assertIsNotNone(row._tr.trPr.find(qn("w:cantSplit")))

    def test_refuses_to_overwrite_existing_report(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "report.docx"
            path.write_bytes(b"preserve existing version")
            original_digest = hashlib.sha256(path.read_bytes()).digest()
            with self.assertRaises(FileExistsError):
                write_docx(path, [sample_risk(1)], self.policy)
            self.assertEqual(hashlib.sha256(path.read_bytes()).digest(), original_digest)

    def test_missing_parent_directory_fails_without_creating_artifact(self):
        with TemporaryDirectory() as temp:
            parent = Path(temp) / "missing"
            path = parent / "report.docx"
            with self.assertRaises(FileNotFoundError):
                write_docx(path, [sample_risk(1)], self.policy)
            self.assertFalse(parent.exists())
            self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()
