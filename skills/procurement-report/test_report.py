import csv
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from openpyxl import load_workbook
from pptx import Presentation

from report import generate


FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "procurement"
INPUT = FIXTURES / "orders-input.xlsx"
POLICY = FIXTURES / "policy.json"


class ProcurementReportTest(unittest.TestCase):
    def test_authorized_inputs_produce_editable_xlsx_and_pptx(self):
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
                original_report = sheet_path.read_bytes()
                with self.assertRaises(FileExistsError):
                    generate(INPUT, authorized, POLICY, output)
                self.assertEqual(sheet_path.read_bytes(), original_report)

        self.assertEqual(hashlib.sha256(INPUT.read_bytes()).digest(), source_digest)


if __name__ == "__main__":
    unittest.main()
