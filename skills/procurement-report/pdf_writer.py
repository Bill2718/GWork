"""Create an editable, paginated Chinese PDF procurement risk report."""

from html import escape
import os
from pathlib import Path
import tempfile

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


FONT = "STSong-Light"
INK = colors.HexColor("#192B49")
HEADER = colors.HexColor("#234573")
PALE = colors.HexColor("#F0F4FA")
MUTED = colors.HexColor("#5A687B")
REPORT_COLUMNS = ("订单", "供应商", "承诺日期", "逾期天数", "未收数量", "风险")


def _register_cjk_font():
    try:
        pdfmetrics.getFont(FONT)
    except KeyError:
        pdfmetrics.registerFont(UnicodeCIDFont(FONT))


def _paragraph(value, style):
    # ReportLab Paragraph parses a small XML dialect, so escape all report data.
    return Paragraph(escape(str(value)), style)


def _footer(policy, page_width, right_margin):
    def draw(canvas, document):
        canvas.saveState()
        canvas.setStrokeColor(colors.HexColor("#D8DFE8"))
        canvas.setLineWidth(0.5)
        canvas.line(document.leftMargin, 13 * mm, page_width - right_margin, 13 * mm)
        canvas.setFont(FONT, 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(document.leftMargin, 8 * mm, f"合成采购 POC | {policy.as_of.isoformat()}")
        canvas.drawRightString(page_width - right_margin, 8 * mm, f"第 {document.page} 页")
        canvas.restoreState()
    return draw


def write_pdf(path: Path, risks, policy):
    """Atomically write a Chinese procurement-risk PDF without overwriting.

    ``STSong-Light`` is a reader-provided Adobe CID font and is not embedded.
    Readers without Simplified Chinese CID font support may substitute glyphs.
    """
    target = Path(path)
    if target.exists():
        raise FileExistsError(target)
    _register_cjk_font()

    page_width, _ = landscape(A4)
    left_margin = right_margin = 16 * mm
    styles = {
        "title": ParagraphStyle(
            "GWorkTitle", fontName=FONT, fontSize=23, leading=29,
            textColor=INK, alignment=TA_LEFT, spaceAfter=5 * mm,
        ),
        "meta": ParagraphStyle(
            "GWorkMeta", fontName=FONT, fontSize=9, leading=13,
            textColor=MUTED, spaceAfter=3 * mm,
        ),
        "summary": ParagraphStyle(
            "GWorkSummary", fontName=FONT, fontSize=12, leading=18,
            textColor=INK, spaceAfter=4 * mm,
        ),
        "cell": ParagraphStyle(
            "GWorkCell", fontName=FONT, fontSize=8.5, leading=11,
            textColor=INK, alignment=TA_LEFT, wordWrap="CJK",
        ),
        "numeric": ParagraphStyle(
            "GWorkNumeric", fontName=FONT, fontSize=8.5, leading=11,
            textColor=INK, alignment=TA_CENTER, wordWrap="CJK",
        ),
        "heading": ParagraphStyle(
            "GWorkHeading", fontName=FONT, fontSize=8.5, leading=11,
            textColor=colors.white, alignment=TA_CENTER, wordWrap="CJK",
        ),
    }

    risks = list(risks)
    story = [
        _paragraph("采购交付风险报告", styles["title"]),
        _paragraph(
            f"统计日期：{policy.as_of.isoformat()}　制度：{policy.id}　"
            f"高风险阈值：{policy.high_risk_days} 天",
            styles["meta"],
        ),
        _paragraph(
            f"逾期订单 {len(risks)} 条　|　未收数量合计 {sum(r.quantity for r in risks)}",
            styles["summary"],
        ),
    ]

    if not risks:
        story.append(_paragraph("暂无逾期未收订单", styles["cell"]))
    else:
        rows = [[_paragraph(label, styles["heading"]) for label in REPORT_COLUMNS]]
        for risk in risks:
            values = (
                risk.id, risk.supplier, risk.promised_date.isoformat(),
                risk.days, risk.quantity, risk.level,
            )
            rows.append([
                _paragraph(value, styles["numeric"] if index in (3, 4) else styles["cell"])
                for index, value in enumerate(values)
            ])
        table = Table(
            rows, colWidths=(40 * mm, 66 * mm, 35 * mm, 32 * mm, 32 * mm, 39 * mm),
            repeatRows=1, hAlign="LEFT",
        )
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), HEADER),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, PALE]),
            ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#D8DFE8")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]))
        story.extend([Spacer(1, 2 * mm), table])

    file_descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{target.name}.", suffix=".tmp", dir=target.parent,
    )
    os.close(file_descriptor)
    temporary = Path(temporary_name)
    try:
        document = SimpleDocTemplate(
            str(temporary), pagesize=landscape(A4),
            leftMargin=left_margin, rightMargin=right_margin,
            topMargin=16 * mm, bottomMargin=19 * mm,
            title="采购交付风险报告", author="GWork",
            subject=f"统计日期 {policy.as_of.isoformat()} · 制度 {policy.id}",
        )
        draw_footer = _footer(policy, page_width, right_margin)
        document.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer)
        with temporary.open("rb") as document_file:
            os.fsync(document_file.fileno())
        # Same-directory link atomically publishes and fails if target now exists.
        os.link(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
