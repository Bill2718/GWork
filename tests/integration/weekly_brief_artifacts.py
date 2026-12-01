"""Write and verify native PowerPoint and PDF versions of the weekly report."""

from html import escape
from itertools import batched

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Inches, Pt
from pypdf import PdfReader
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Paragraph, SimpleDocTemplate


PPTX_FONT = "PingFang SC"
PDF_FONT = "STSong-Light"
INK = "192B49"
BLUE = "234573"
MUTED = "5A687B"
PAGE = "F5F8FC"


def sections(risks, decisions):
    risk_entries = [
        (f"{task_id}  {name}", f"负责人 {owner}  |  截止日期 {due}", f"来源 {source}")
        for task_id, name, owner, due, source in risks[1:]
    ]
    decision_entries = [(text, f"来源 {source}") for text, source in decisions[1:]]
    return (
        ("逾期风险", risk_entries or [("暂无逾期风险",)]),
        ("会议决定", decision_entries or [("暂无会议决定",)]),
    )


def add_slide(presentation):
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = RGBColor.from_string(PAGE)
    return slide


def slide_text(slide, text, x, y, width, height, size, color=INK, bold=False):
    shape = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(width), Inches(height))
    frame = shape.text_frame
    frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
    frame.word_wrap = True
    frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
    frame.text = text
    for paragraph in frame.paragraphs:
        font = paragraph.font
        font.name = PPTX_FONT
        font.size = Pt(size)
        font.bold = bold
        font.color.rgb = RGBColor.from_string(color)
        east_asian_font = OxmlElement("a:ea")
        east_asian_font.set("typeface", PPTX_FONT)
        properties = paragraph._p.get_or_add_pPr().get_or_add_defRPr()
        properties.set("lang", "zh-CN")
        properties.append(east_asian_font)


def write_pptx(path, title, as_of, total, completed, risks, decisions):
    presentation = Presentation()
    presentation.slide_width = Inches(13.333)
    presentation.slide_height = Inches(7.5)
    presentation.core_properties.title = title

    date = f"统计日期 {as_of}"
    metrics = (
        ("任务总数", str(total)),
        ("已完成", str(completed)),
        ("逾期风险", str(len(risks) - 1)),
    )
    cover = add_slide(presentation)
    slide_text(cover, date, 0.85, 1.54, 11.6, 0.42, 17, BLUE)
    slide_text(cover, title, 0.85, 2.04, 11.6, 1.42, 39)
    for index, (label, value) in enumerate(metrics):
        x = 0.85 + 3.9 * index
        slide_text(cover, label, x, 4.42, 3.2, 0.40, 18, MUTED)
        slide_text(cover, value, x, 4.87, 3.2, 0.9, 44, BLUE, bold=True)
    expected = [[date, title, *(value for pair in metrics for value in pair)]]

    for heading, entries in sections(risks, decisions):
        pages = list(batched(entries, 4))
        for page_number, page in enumerate(pages, start=1):
            slide = add_slide(presentation)
            label = heading if len(pages) == 1 else f"{heading}  {page_number}/{len(pages)}"
            slide_text(slide, label, 0.85, 0.68, 11.6, 0.72, 32)
            slide_text(slide, date, 0.85, 1.44, 11.6, 0.35, 14, MUTED)
            expected.append([label, date])
            for index, (name, *details) in enumerate(page):
                y = 2.04 + 1.27 * index
                slide_text(slide, name, 0.85, y, 11.6, 0.60, 22)
                expected[-1].append(name)
                for detail_index, detail in enumerate(details):
                    slide_text(slide, detail, 0.85, y + 0.61 + 0.24 * detail_index, 11.6, 0.23, 12, MUTED)
                    expected[-1].append(detail)

    with path.open("xb") as output:
        presentation.save(output)
    reopened = Presentation(path)
    actual = [[shape.text for shape in slide.shapes if shape.has_text_frame] for slide in reopened.slides]
    if actual != expected:
        raise ValueError("PPTX content verification failed")


def write_pdf(path, title, as_of, total, completed, risks, decisions):
    # The standard Adobe CJK CID font matches the procurement POC PDF.
    pdfmetrics.registerFont(UnicodeCIDFont(PDF_FONT))
    base = ParagraphStyle("WeeklyBase", fontName=PDF_FONT, textColor=HexColor(f"#{INK}"), wordWrap="CJK")
    styles = {
        "title": ParagraphStyle("WeeklyTitle", parent=base, fontSize=25, leading=31, spaceAfter=10),
        "date": ParagraphStyle("WeeklyDate", parent=base, fontSize=11, leading=16, spaceAfter=9),
        "summary": ParagraphStyle(
            "WeeklySummary", parent=base, fontSize=14, leading=22, spaceAfter=24,
        ),
        "heading": ParagraphStyle(
            "WeeklyHeading", parent=base, fontSize=17, leading=23, spaceBefore=12, spaceAfter=12,
            textColor=HexColor(f"#{BLUE}"), keepWithNext=True,
        ),
        "entry": ParagraphStyle("WeeklyEntry", parent=base, fontSize=12, leading=18, keepWithNext=True),
        "detail": ParagraphStyle("WeeklyDetail", parent=base, fontSize=10, leading=15, keepWithNext=True),
        "source": ParagraphStyle(
            "WeeklySource", parent=base, fontSize=10, leading=15, spaceAfter=12,
            textColor=HexColor(f"#{MUTED}"),
        ),
    }
    lines = [
        (title, "title"),
        (f"统计日期 {as_of}", "date"),
        (f"任务总数 {total}  |  已完成 {completed}  |  逾期风险 {len(risks) - 1}", "summary"),
    ]
    for heading, entries in sections(risks, decisions):
        lines.append((heading, "heading"))
        for entry in entries:
            roles = ("source",) if len(entry) == 1 else ("entry", *("detail",) * (len(entry) - 2), "source")
            lines.extend(zip(entry, roles, strict=True))

    story = [Paragraph(escape(value), styles[role]) for value, role in lines]
    with path.open("xb") as output:
        document = SimpleDocTemplate(
            output, pagesize=A4, title=title, author="GWork",
            leftMargin=44, rightMargin=44, topMargin=48, bottomMargin=44,
        )
        document.build(story)

    expected = "".join(value for value, _ in lines)
    actual = "".join(page.extract_text() for page in PdfReader(path).pages)
    if "".join(actual.split()) != "".join(expected.split()):
        raise ValueError("PDF content verification failed")
