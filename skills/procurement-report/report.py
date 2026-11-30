"""Generate procurement risk artifacts from synthetic, authorized POC inputs."""

from argparse import ArgumentParser
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
import hashlib
import json
import re
import shutil

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Inches, Pt

from docx_writer import write_docx
from pdf_writer import write_pdf


ORDER_ID = re.compile(r"GWORK-P\d{3}", re.ASCII)
SOURCE_COLUMNS = ("order_id", "supplier", "owner_scope", "promised_date", "open_quantity")
REPORT_COLUMNS = ("订单", "供应商", "承诺日期", "逾期天数", "未收数量", "风险")
INK = "192B49"
HEADER = "234573"
FONT = "PingFang SC"
ARTIFACTS = (
    ("采购交付风险明细.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ("采购交付风险简报.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    ("采购交付风险报告.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("采购交付风险报告.pdf", "application/pdf"),
)


@dataclass(frozen=True)
class Policy:
    id: str
    as_of: date
    high_risk_days: int


@dataclass(frozen=True)
class Risk:
    id: str
    supplier: str
    promised_date: date
    days: int
    quantity: int
    level: str

    def row(self):
        return (self.id, self.supplier, self.promised_date.isoformat(),
                self.days, self.quantity, self.level)


def iso_date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(value)


def read_policy(path):
    value = json.loads(path.read_text(encoding="utf-8"))
    if (not re.fullmatch(r"GWORK-POLICY-\d{3}", value["id"], flags=re.ASCII)
            or type(value["highRiskDays"]) is not int or value["highRiskDays"] < 1):
        raise ValueError("Unexpected procurement policy")
    return Policy(value["id"], iso_date(value["asOf"]), value["highRiskDays"])


def read_authorized_orders(path):
    orders = json.loads(path.read_text(encoding="utf-8"))
    authorized = {}
    for order in orders:
        order_id = order["id"]
        if not ORDER_ID.fullmatch(order_id) or order_id in authorized:
            raise ValueError("Invalid or duplicate authorized order ID")
        quantity = order["openQuantity"]
        if type(quantity) is not int or quantity < 0:
            raise ValueError(f"Invalid open quantity for {order_id}")
        authorized[order_id] = (iso_date(order["promisedDate"]), quantity)
    return authorized


def calculate_risks(input_path, authorized, policy):
    workbook = load_workbook(input_path, read_only=True, data_only=False, keep_links=False)
    risks = []
    matched = set()
    try:
        rows = workbook["Orders"].iter_rows()
        if tuple(cell.value for cell in next(rows)) != SOURCE_COLUMNS:
            raise ValueError("Unexpected columns in Orders")
        for cells in rows:
            if all(cell.value is None for cell in cells):
                continue
            order_id, supplier, _, promised, _ = (cell.value for cell in cells)
            if order_id not in authorized:
                continue
            if order_id in matched or any(cell.data_type in {"e", "f"} for cell in cells):
                raise ValueError(f"Duplicate order or unsupported source cell for {order_id}")
            if not isinstance(supplier, str) or not 1 <= len(supplier.strip()) <= 80:
                raise ValueError(f"Invalid supplier for {order_id}")
            promised_date, quantity = authorized[order_id]
            if iso_date(promised) != promised_date:
                raise ValueError(f"Promised date differs between the workbook and MCP for {order_id}")
            matched.add(order_id)
            days = (policy.as_of - promised_date).days
            if days > 0 and quantity > 0:
                level = "高风险" if days >= policy.high_risk_days else "待跟进"
                risks.append(Risk(order_id, supplier, promised_date, days, quantity, level))
    finally:
        workbook.close()
    if matched != authorized.keys():
        raise ValueError("Workbook does not contain all authorized MCP orders")
    return sorted(risks, key=lambda risk: (-risk.days, risk.id))


def write_workbook(path, risks, policy):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "逾期风险"
    sheet.append(("采购交付风险明细",))
    sheet.append((f"统计日期 {policy.as_of.isoformat()} · 制度 {policy.id}",))
    sheet.append(("逾期订单数", len(risks), "未收数量合计", sum(r.quantity for r in risks)))
    sheet.append(REPORT_COLUMNS)
    for risk in risks:
        sheet.append(risk.row())
        sheet.cell(sheet.max_row, 2).data_type = "s"
    sheet.merge_cells("A1:F1")
    sheet.merge_cells("A2:F2")
    sheet["A1"].font = Font(name=FONT, size=17, color=INK, bold=True)
    for coord in ("B3", "D3"):
        sheet[coord].alignment = Alignment(horizontal="center")
        sheet[coord].font = Font(name=FONT, color=INK, bold=True)
    sheet.row_dimensions[1].height = 28
    sheet.row_dimensions[4].height = 22
    for cell in sheet[4]:
        cell.font = Font(name=FONT, color="FFFFFF", bold=True)
        cell.fill = PatternFill("solid", fgColor=HEADER)
    for row in sheet.iter_rows(min_row=5, max_row=sheet.max_row):
        for cell in row:
            if cell.row % 2 == 1:
                cell.fill = PatternFill("solid", fgColor="F0F4FA")
        for cell in row[3:5]:
            cell.alignment = Alignment(horizontal="center")
    for letter, width in zip("ABCDEF", (22, 24, 23, 14, 14, 14)):
        sheet.column_dimensions[letter].width = width
    sheet.freeze_panes = "A5"
    sheet.auto_filter.ref = f"A4:F{sheet.max_row}"
    sheet.sheet_view.showGridLines = False
    sheet.print_options.horizontalCentered = True
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 1
    workbook.save(path)


def slide_text(slide, text, x, y, width, height, size, bold=False):
    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(width), Inches(height))
    box.text = text
    font = box.text_frame.paragraphs[0].font
    font.name = FONT
    font.size = Pt(size)
    font.bold = bold
    font.color.rgb = RGBColor.from_string(INK)


def write_deck(path, risks, policy):
    presentation = Presentation()
    presentation.slide_width = Inches(13.333)
    presentation.slide_height = Inches(7.5)
    deck_rows = 7
    pages = [risks[i:i + deck_rows] for i in range(0, len(risks), deck_rows)] or [[]]
    for page, rows in enumerate(pages, start=1):
        slide = presentation.slides.add_slide(presentation.slide_layouts[6])
        slide_text(slide, "采购交付风险简报", 0.65, 0.45, 12, 0.75, 35, bold=True)
        slide_text(slide, f"统计日期 {policy.as_of.isoformat()} · {policy.id}", 0.7, 1.35, 12, 0.42, 16)
        slide_text(
            slide, f"{len(risks)} 条订单已逾期，未收合计 {sum(r.quantity for r in risks)}",
            0.7, 1.88, 12, 0.6, 24, bold=True,
        )
        if rows:
            table = slide.shapes.add_table(
                len(rows) + 1, len(REPORT_COLUMNS),
                Inches(0.7), Inches(2.78), Inches(11.9), Inches(0.48 * (len(rows) + 1)),
            ).table
            for index, width in enumerate((2.0, 3.2, 2.2, 1.5, 1.5, 1.5)):
                table.columns[index].width = Inches(width)
            for r, row in enumerate([REPORT_COLUMNS, *(risk.row() for risk in rows)]):
                for c, value in enumerate(row):
                    cell = table.cell(r, c)
                    cell.text = str(value)
                    cell.fill.solid()
                    cell.fill.fore_color.rgb = RGBColor.from_string(HEADER if r == 0 else ("F0F4FA" if r % 2 else "FFFFFF"))
                    font = cell.text_frame.paragraphs[0].font
                    font.name = FONT
                    font.size = Pt(15)
                    font.bold = r == 0
                    font.color.rgb = RGBColor.from_string("FFFFFF" if r == 0 else INK)
        if len(pages) > 1:
            slide_text(slide, f"{page} / {len(pages)}", 11.6, 7.02, 1.0, 0.4, 12)
    presentation.save(path)


def write_manifest(output, policy, version):
    artifacts = []
    for name, media_type in ARTIFACTS:
        path = output / name
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"Missing or empty generated artifact: {name}")
        artifacts.append({
            "name": name,
            "version": version,
            "mediaType": media_type,
            "sizeBytes": path.stat().st_size,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        })
    manifest = {
        "schemaVersion": 1,
        "artifactVersion": version,
        "policyId": policy.id,
        "asOf": policy.as_of.isoformat(),
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "artifacts": artifacts,
    }
    with (output / "artifacts.json").open("x", encoding="utf-8") as stream:
        json.dump(manifest, stream, ensure_ascii=False, indent=2)
        stream.write("\n")


def generate(input_path, authorized_path, policy_path, output, version=1):
    if type(version) is not int or version < 1:
        raise ValueError("Artifact version must be a positive integer")
    policy = read_policy(policy_path)
    authorized = read_authorized_orders(authorized_path)
    risks = calculate_risks(input_path, authorized, policy)
    output.mkdir(parents=True, exist_ok=False)
    try:
        write_workbook(output / "采购交付风险明细.xlsx", risks, policy)
        write_deck(output / "采购交付风险简报.pptx", risks, policy)
        write_docx(output / "采购交付风险报告.docx", risks, policy)
        write_pdf(output / "采购交付风险报告.pdf", risks, policy)
        write_manifest(output, policy, version)
    except BaseException:
        shutil.rmtree(output)
        raise


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--authorized", type=Path, required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--version", type=int, default=1)
    args = parser.parse_args()
    generate(args.input, args.authorized, args.policy, args.out, args.version)
