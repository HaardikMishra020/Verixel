import io
import random

from PIL import Image, ImageDraw, ImageFilter

from verixel_parser.quality import image_quality, page_type
from verixel_parser.readers import build_document_model


def page(dpi=200, ink=0, shift=0, seed=1) -> Image.Image:
    """An A4 page of word-like blocks in rows, the way a printed statement looks."""
    w, h = round(8.27 * dpi), round(11.69 * dpi)
    img = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(img)
    rnd = random.Random(seed)
    s = dpi / 200
    y = int(150 * s)
    while y < h - 150 * s:
        x = int(120 * s) + shift
        while x < w - 120 * s + shift:
            ww = int(rnd.randint(30, 140) * s)
            d.rectangle([x, y, x + ww, y + int(18 * s)], fill=ink)
            x += ww + int(25 * s)
        y += int(42 * s)
    return img


def test_a_clean_page_passes():
    q = image_quality(page())
    assert q["issues"] == [] and not q["too_poor"] and q["score"] == 1.0
    assert abs(q["skew"]) <= 0.5


def test_each_problem_is_named():
    assert any("blurred" in i for i in image_quality(page().filter(ImageFilter.GaussianBlur(6)))["issues"])
    assert any("low resolution" in i for i in image_quality(page(dpi=90))["issues"])
    assert any("faint" in i for i in image_quality(page(ink=215))["issues"])
    skewed = image_quality(page().rotate(6, expand=False, fillcolor=255))
    assert any("skewed" in i for i in skewed["issues"]) and 5 <= abs(skewed["skew"]) <= 7
    assert any("right edge" in i for i in image_quality(page(shift=300))["issues"])


def test_a_blank_page_is_blank_not_poor():
    q = image_quality(Image.new("L", (1654, 2339), 250))
    assert q["blank"] and not q["too_poor"]


def test_page_types():
    rows = ["01/04/2024 ATM WDL 2,652.93 7,347.07", "03/04/2024 UPI 4,305.67 3,041.40"]
    assert page_type(rows)[0] == "statement"
    assert page_type(["17/04/2024 POS 3,065.32 17,735.16", "Closing Balance 17,735.16"])[0] == "statement"
    assert page_type(["2024-04-01 NEFT 1,000.00 9,000.00"])[0] == "statement"
    assert page_type(["01 Apr 2024 NEFT 1,000.00 9,000.00"])[0] == "statement"
    assert page_type([])[0] == "blank"
    assert page_type(["Terms and Conditions", "Please note that the bank shall not be liable for any loss"])[0] == "terms"
    assert page_type(["Example Bank Ltd", "Statement of Account", "Customer: A Person"])[0] == "cover"


def _bytes(img: Image.Image, fmt: str, **kw) -> bytes:
    buf = io.BytesIO()
    img.save(buf, fmt, **kw)
    return buf.getvalue()


def test_a_scanned_pdf_page_is_scored_with_its_scan_resolution():
    m = build_document_model(_bytes(page(dpi=100).convert("RGB"), "PDF", resolution=100), "scan.pdf")
    p = m.pages[0]
    assert p.text_layer == "none" and p.page_type == "unknown"
    assert 95 <= p.quality["dpi"] <= 105 and p.quality["too_poor"]
    assert any("too poor to read" in n for n in p.text_layer_notes)


def test_a_photo_is_scored():
    m = build_document_model(_bytes(page(dpi=220), "PNG"), "photo.png")
    assert m.kind == "image" and m.pages[0].quality["issues"] == []
    blank = build_document_model(_bytes(Image.new("L", (1700, 2400), 255), "PNG"), "blank.png")
    assert blank.pages[0].page_type == "blank"
