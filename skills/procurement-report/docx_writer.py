"""Create an editable Word report from already-authorized procurement risks."""

import os
from pathlib import Path
import tempfile

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


INK = "192B49"
HEADER = "234573"
PALE = "F0F4FA"
WHITE = "FFFFFF"
FONT = "PingFang SC"
REPORT_COLUMNS = ("订单", "供应商", "承诺日期", "逾期天数", "未收数量", "风险")
COLUMN_WIDTHS = (1.25, 2.45, 1.55, 1.35, 1.35, 1.45)


def _set_run_font(run, size=10, *, bold=False, color=INK):
    run.font.name = FONT
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    properties = run._element.get_or_add_rPr()
    fonts = properties.rFonts
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        properties.insert(0, fonts)
    for name in ("ascii", "hAnsi", "eastAsia", "cs"):
        fonts.set(qn(f"w:{name}"), FONT)
    fonts.set(qn("w:hint"), "eastAsia")
    language = properties.find(qn("w:lang"))
    if language is None:
        language = OxmlElement("w:lang")
        properties.append(language)
    language.set(qn("w:val"), "en-US")
    language.set(qn("w:eastAsia"), "zh-CN")


def _shade(cell, fill):
    properties = cell._tc.get_or_add_tcPr()
    shading = properties.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        properties.append(shading)
    shading.set(qn("w:fill"), fill)
    shading.set(qn("w:val"), "clear")


def _repeat_as_header(row):
    properties = row._tr.get_or_add_trPr()
    header = OxmlElement("w:tblHeader")
    header.set(qn("w:val"), "true")
    properties.append(header)


def _keep_row_together(row):
    properties = row._tr.get_or_add_trPr()
    properties.append(OxmlElement("w:cantSplit"))


def _set_cell_text(cell, text, *, bold=False, color=INK, size=9, align=WD_ALIGN_PARAGRAPH.LEFT):
    cell.text = ""
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    paragraph = cell.paragraphs[0]
    paragraph.alignment = align
    paragraph.paragraph_format.space_after = Pt(0)
    run = paragraph.add_run(str(text))
    _set_run_font(run, size, bold=bold, color=color)


def _add_page_number(paragraph):
    paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = paragraph.add_run("第 ")
    _set_run_font(run, 8, color="65748B")
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    paragraph._p.append(field)
    run = paragraph.add_run(" 页")
    _set_run_font(run, 8, color="65748B")


def _build_document(risks, policy):
    document = Document()
    section = document.sections[0]
    section.orientation = WD_ORIENT.LANDSCAPE
    section.page_width = Inches(11.69)
    section.page_height = Inches(8.27)
    section.top_margin = Inches(0.58)
    section.bottom_margin = Inches(0.58)
    section.left_margin = Inches(0.62)
    section.right_margin = Inches(0.62)
    section.header_distance = Inches(0.28)
    section.footer_distance = Inches(0.28)

    normal = document.styles["Normal"]
    normal.font.name = FONT
    normal.font.size = Pt(10)
    normal.font.color.rgb = RGBColor.from_string(INK)
    normal_properties = normal._element.get_or_add_rPr()
    normal_fonts = normal_properties.rFonts
    if normal_fonts is None:
        normal_fonts = OxmlElement("w:rFonts")
        normal_properties.insert(0, normal_fonts)
    normal_fonts.set(qn("w:ascii"), FONT)
    normal_fonts.set(qn("w:hAnsi"), FONT)
    normal_fonts.set(qn("w:eastAsia"), FONT)
    title_style = document.styles["Title"]
    title_style.font.name = FONT
    title_style.font.color.rgb = RGBColor.from_string(INK)
    title_style.font.underline = False
    title_style_properties = title_style._element.get_or_add_pPr()
    title_border = title_style_properties.find(qn("w:pBdr"))
    if title_border is not None:
        title_style_properties.remove(title_border)
    title_style_fonts = title_style._element.get_or_add_rPr().rFonts
    if title_style_fonts is None:
        title_style_fonts = OxmlElement("w:rFonts")
        title_style._element.get_or_add_rPr().insert(0, title_style_fonts)
    for name in ("ascii", "hAnsi", "eastAsia", "cs"):
        title_style_fonts.set(qn(f"w:{name}"), FONT)

    title = document.add_paragraph(style="Title")
    title.paragraph_format.space_after = Pt(4)
    _set_run_font(title.add_run("采购交付风险报告"), 22, bold=True)

    subtitle = document.add_paragraph()
    subtitle.paragraph_format.space_after = Pt(12)
    _set_run_font(
        subtitle.add_run(f"统计日期 {policy.as_of.isoformat()}  ·  制度 {policy.id}"),
        10,
        color="65748B",
    )

    summary = document.add_table(rows=1, cols=4)
    summary.autofit = False
    summary.columns[0].width = Inches(1.65)
    summary.columns[1].width = Inches(2.0)
    summary.columns[2].width = Inches(1.8)
    summary.columns[3].width = Inches(2.0)
    summary_values = (
        ("逾期订单数", len(risks)),
        ("未收数量合计", sum(risk.quantity for risk in risks)),
    )
    cells = summary.rows[0].cells
    for index, (label, value) in enumerate(summary_values):
        for offset, content in enumerate((label, value)):
            cell = cells[index * 2 + offset]
            _shade(cell, PALE if offset == 0 else "FFFFFF")
            _set_cell_text(
                cell,
                content,
                bold=offset == 1,
                size=10 if offset == 0 else 14,
                align=WD_ALIGN_PARAGRAPH.CENTER,
            )
    document.add_paragraph().paragraph_format.space_after = Pt(2)

    table = document.add_table(rows=1, cols=len(REPORT_COLUMNS))
    table.autofit = False
    table.style = "Table Grid"
    header_row = table.rows[0]
    _repeat_as_header(header_row)
    _keep_row_together(header_row)
    for index, heading in enumerate(REPORT_COLUMNS):
        header_row.cells[index].width = Inches(COLUMN_WIDTHS[index])
        _shade(header_row.cells[index], HEADER)
        _set_cell_text(
            header_row.cells[index],
            heading,
            bold=True,
            color=WHITE,
            align=WD_ALIGN_PARAGRAPH.CENTER,
        )

    for row_index, risk in enumerate(risks):
        row = table.add_row()
        _keep_row_together(row)
        for index, value in enumerate(risk.row()):
            cell = row.cells[index]
            cell.width = Inches(COLUMN_WIDTHS[index])
            if row_index % 2 == 0:
                _shade(cell, PALE)
            _set_cell_text(
                cell,
                value,
                color="9B3D20" if index == 5 and risk.level == "高风险" else INK,
                bold=index == 5,
                align=WD_ALIGN_PARAGRAPH.LEFT if index in (0, 1, 5) else WD_ALIGN_PARAGRAPH.CENTER,
            )

    note = document.add_paragraph()
    note.paragraph_format.space_before = Pt(10)
    note.paragraph_format.space_after = Pt(0)
    _set_run_font(
        note.add_run("数据范围：仅列出已授权只读订单中存在未收数量且已逾期的项目。"),
        8,
        color="65748B",
    )

    footer = section.footer.paragraphs[0]
    _add_page_number(footer)
    document.core_properties.title = "采购交付风险报告"
    document.core_properties.subject = f"统计日期 {policy.as_of.isoformat()}；制度 {policy.id}"
    document.core_properties.author = "GWork POC"
    return document


def write_docx(path, risks, policy):
    """Write an editable DOCX without replacing an existing artifact."""
    path = Path(path)
    if not path.parent.is_dir():
        raise FileNotFoundError(path.parent)
    document = _build_document(risks, policy)
    file_descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{path.stem}.", suffix=path.suffix or ".docx", dir=path.parent,
    )
    os.close(file_descriptor)
    temporary_path = Path(temporary_name)
    try:
        document.save(temporary_path)
        os.link(temporary_path, path)
    finally:
        temporary_path.unlink(missing_ok=True)
    return path
