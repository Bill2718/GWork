import csv
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from docx import Document
from openpyxl import load_workbook
from pypdf import PdfReader
from pptx import Presentation

from report import generate


FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "procurement"
INPUT = FIXTURES / "orders-input.xlsx"
POLICY = FIXTURES / "policy.json"


class ProcurementReportTest(unittest.TestCase):
    def test_authorized_inputs_produce_four_editable_artifacts_and_manifest(self):
        expected = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))
        with (FIXTURES / "orders.csv").open(encoding="utf-8") as source:
            sample = list(csv.DictReader(source))
        source_digest = hashlib.sha256(INPUT.read_bytes()).digest()

        with TemporaryDirectory() as temp:
            root = Path(temp)
            for actor in ("A", "B"):
                grants = [
                    {"id": order["order_id"], "promisedDate": order["promised_date"],
                     "openQuantity": int(order["open_quantity"])}
                    for order in sample if order["owner_scope"] == actor
                ]
                authorized = root / f"{actor}.json"
                authorized.write_text(json.dumps(grants), encoding="utf-8")
                output = root / actor
                generate(INPUT, authorized, POLICY, output)
                sheet_path = output / "采购交付风险明细.xlsx"
                workbook = load_workbook(sheet_path, read_only=True, keep_links=False)
                expected_risks = expected[f"actor{actor}"]["overdue"]
                try:
                    rows = list(workbook["逾期风险"].values)
                    self.assertEqual(rows[2][1], len(expected_risks))
                    self.assertEqual(rows[2][3], sum(r["quantity"] for r in expected_risks))
                    self.assertEqual(
                        [(row[0], *row[3:6]) for row in rows[4:]],
                        [(r["id"], r["days"], r["quantity"], r["risk"]) for r in expected_risks],
                    )
                finally:
                    workbook.close()

                presentation = Presentation(output / "采购交付风险简报.pptx")
                table = next(shape.table for shape in presentation.slides[0].shapes if shape.has_table)
                self.assertEqual(
                    [table.cell(row, 0).text for row in range(1, len(table.rows))],
                    [r["id"] for r in expected_risks],
                )

                document = Document(output / "采购交付风险报告.docx")
                self.assertIn("采购交付风险报告", document.paragraphs[0].text)
                self.assertEqual(
                    [row.cells[0].text for row in document.tables[1].rows[1:]],
                    [r["id"] for r in expected_risks],
                )

                pdf = PdfReader(output / "采购交付风险报告.pdf")
                pdf_text = "\n".join(page.extract_text() or "" for page in pdf.pages)
                self.assertIn("采购交付风险报告", pdf_text)
                for risk in expected_risks:
                    self.assertIn(risk["id"], pdf_text)

                manifest_path = output / "artifacts.json"
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                self.assertEqual(manifest["artifactVersion"], 1)
                self.assertEqual(manifest["policyId"], "GWORK-POLICY-001")
                self.assertEqual(len(manifest["artifacts"]), 4)
                original_report = sheet_path.read_bytes()
                original_manifest = manifest_path.read_bytes()
                with self.assertRaises(FileExistsError):
                    generate(INPUT, authorized, POLICY, output)
                self.assertEqual(sheet_path.read_bytes(), original_report)
                self.assertEqual(manifest_path.read_bytes(), original_manifest)

        self.assertEqual(hashlib.sha256(INPUT.read_bytes()).digest(), source_digest)


if __name__ == "__main__":
    unittest.main()
