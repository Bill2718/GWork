"""Write and verify four files for the synthetic weekly-report POC."""

import argparse
import json
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from weekly_brief_artifacts import write_pdf, write_pptx


FONT = "PingFang SC"
INK = "192B49"
HEADER = "234573"
RISK_FIELDS = ("id", "name", "owner", "due", "source")
RISK_HEADER = ("任务编号", "风险事项", "负责人", "截止日期", "来源")
DECISION_HEADER = ("会议决定", "来源")


def add_docx_table(document, rows, widths):
    table = document.add_table(rows=0, cols=len(widths))
    table.style = "Light Shading Accent 1"
    table.autofit = False
    for column, width in zip(table.columns, widths, strict=True):
        column.width = Inches(width)
    for row in rows:
        for cell, value, width in zip(table.add_row().cells, row, widths, strict=True):
            cell.width = Inches(width)
            cell.text = value


def write_docx(path, title, as_of, total, completed, risks, decisions):
    document = Document()
    section = document.sections[0]
    section.left_margin = section.right_margin = Inches(0.75)
    section.top_margin = section.bottom_margin = Inches(0.8)
    for style_name, size in (("Normal", 11), ("Title", 22), ("Heading 1", 14)):
        style = document.styles[style_name]
        style.font.name = FONT
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(INK)
        fonts = style.element.get_or_add_rPr().rFonts
        fonts.attrib.pop(qn("w:eastAsiaTheme"), None)
        fonts.set(qn("w:eastAsia"), FONT)
    title_properties = document.styles["Title"].element.get_or_add_pPr()
    border = title_properties.find(qn("w:pBdr"))
    if border is not None:
        title_properties.remove(border)

    paragraphs = (
        title,
        f"统计日期 {as_of}",
        f"任务总数 {total}    已完成 {completed}",
        "逾期风险",
        "会议决定",
    )
    document.add_paragraph(paragraphs[0], style="Title")
    document.add_paragraph(paragraphs[1])
    document.add_paragraph(paragraphs[2])
    document.add_heading(paragraphs[3], level=1)
    add_docx_table(document, risks, (0.8, 1.8, 0.9, 1.1, 2.4))
    document.add_heading(paragraphs[4], level=1)
    add_docx_table(document, decisions, (4.6, 2.4))
    with path.open("xb") as output:
        document.save(output)

    reopened = Document(path)
    actual_paragraphs = tuple(paragraph.text for paragraph in reopened.paragraphs)
    actual_tables = [
        [tuple(cell.text for cell in row.cells) for row in table.rows]
        for table in reopened.tables
    ]
    if actual_paragraphs != paragraphs or actual_tables != [risks, decisions]:
        raise ValueError("DOCX content verification failed")


def write_xlsx(path, title, as_of, total, completed, risks, decisions):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "周报与风险"
    rows = [
        (title,),
        ("统计日期", as_of),
        ("任务总数", total, "已完成", completed),
        (),
        *risks,
        (),
        *((label, None, None, None, source) for label, source in decisions),
    ]
    header_rows = (5, 6 + len(risks))
    for row_number, values in enumerate(rows, start=1):
        for column, value in enumerate(values, start=1):
            cell = sheet.cell(row_number, column, value)
            if isinstance(value, str):
                cell.data_type = "s"
            cell.font = Font(name=FONT, size=11, color=INK)
            cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
            if row_number in header_rows:
                cell.font = Font(name=FONT, size=11, bold=True, color="FFFFFF")
                cell.fill = PatternFill(fill_type="solid", fgColor=HEADER)
    sheet["A1"].font = Font(name=FONT, size=18, bold=True, color=INK)
    sheet.merge_cells("A1:E1")
    sheet.row_dimensions[1].height = 30
    for row_number in range(header_rows[1], len(rows) + 1):
        sheet.merge_cells(start_row=row_number, start_column=1, end_row=row_number, end_column=4)
    for column, width in enumerate((13, 29, 13, 16, 27), start=1):
        sheet.column_dimensions[get_column_letter(column)].width = width
    sheet.freeze_panes = "A6"
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0

    with path.open("xb") as output:
        workbook.save(output)

    reopened = load_workbook(path, read_only=True)
    try:
        sheet = reopened["周报与风险"]
        actual = list(sheet.iter_rows())
        width = len(RISK_HEADER)
        expected = [values + (None,) * (width - len(values)) for values in rows]
        if [tuple(cell.value for cell in row) for row in actual] != expected:
            raise ValueError("XLSX content verification failed")
        if any(
            cell.data_type != "s"
            for row in actual
            for cell in row
            if isinstance(cell.value, str)
        ):
            raise ValueError("XLSX text cell verification failed")
    finally:
        reopened.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--response", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    if not args.out.is_dir() or any(args.out.iterdir()):
        parser.error("--out must be an existing empty directory")
    with args.response.open(encoding="utf-8") as input_file:
        report = json.load(input_file)

    risks = [
        RISK_HEADER,
        *(tuple(risk[field] for field in RISK_FIELDS) for risk in report["risks"]),
    ]
    decisions = [
        DECISION_HEADER,
        *((decision["text"], decision["source"]) for decision in report["decisions"]),
    ]
    contents = (
        report["title"], report["asOf"], report["total"], report["completed"], risks, decisions,
    )
    write_docx(args.out / "weekly-report.docx", *contents)
    write_xlsx(args.out / "risk-register.xlsx", *contents)
    write_pptx(args.out / "weekly-brief.pptx", *contents)
    write_pdf(args.out / "weekly-report.pdf", *contents)
    print(json.dumps({
        "docx": True,
        "xlsx": True,
        "pptx": True,
        "pdf": True,
        "risks": len(risks) - 1,
        "decisions": len(decisions) - 1,
    }))


if __name__ == "__main__":
    main()
