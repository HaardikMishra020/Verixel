import io

from PIL import Image, ImageDraw

from verixel_parser.readers import build_document_model

LINES = [
    "Statement Period: 01/04/2024 to 30/04/2024",
    "Opening Balance: 10,000.00",
    "Date Narration Withdrawal Deposit Balance",
    "01/04/2024 ATM WDL MG ROAD 1,735.42 8,264.58",
    "03/04/2024 UPI REFUND 14,763.77 23,028.35",
]


def printed_page(dpi=200) -> Image.Image:
    """A scanned A4 page with real printed text."""
    w, h = round(8.27 * dpi), round(11.69 * dpi)
    img = Image.new("RGB", (w, h), "white")
    d = ImageDraw.Draw(img)
    s = dpi / 200
    for i, text in enumerate(LINES):
        d.text((120 * s, (200 + i * 60) * s), text, fill="black", font_size=round(30 * s))
    return img


def scanned_pdf(img: Image.Image, dpi=200) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "PDF", resolution=dpi)
    return buf.getvalue()


def test_a_scanned_page_is_read_by_ocr_into_lines():
    m = build_document_model(scanned_pdf(printed_page()), "scan.pdf")
    p = m.pages[0]
    assert p.text_layer == "ocr"
    lines = [e for e in p.elements if e.kind == "line"]
    words = [e for e in p.elements if e.kind == "word"]
    assert all(e.source == "ocr:rapidocr" for e in lines + words)
    text = "\n".join(e.text for e in lines)
    assert "10,000.00" in text and "1,735.42" in text and "8,264.58" in text
    # Boxes are in page points (A4 is 595 wide), in reading order, each line made of its words.
    assert all(0 <= e.x0 < e.x1 <= 596 for e in words)
    assert [e.y0 for e in lines] == sorted(e.y0 for e in lines)
    assert p.page_type == "statement"


def test_a_photo_is_read_by_ocr():
    buf = io.BytesIO()
    printed_page().save(buf, "PNG")
    m = build_document_model(buf.getvalue(), "photo.png")
    p = m.pages[0]
    assert m.kind == "image" and p.text_layer == "ocr" and p.width == 595.0
    assert any("23,028.35" in e.text for e in p.elements if e.kind == "line")


def test_ocr_can_be_switched_off(monkeypatch):
    monkeypatch.setenv("OCR_ENGINE", "off")
    p = build_document_model(scanned_pdf(printed_page()), "scan.pdf").pages[0]
    assert p.text_layer == "none" and not p.elements
    assert "OCR is switched off" in p.text_layer_notes


def test_each_ocr_word_gets_a_second_reading(monkeypatch):
    from verixel_parser import readers

    seen = []
    monkeypatch.setattr(readers, "second_reader_status", lambda: "ready")
    monkeypatch.setattr(readers, "second_read", lambda crop: (seen.append(crop.size) or ("X", 0.99)))
    p = build_document_model(scanned_pdf(printed_page()), "scan.pdf").pages[0]
    words = [e for e in p.elements if e.kind == "word"]
    assert words and all(w.second_text == "X" and w.second_score == 0.99 for w in words)
    assert len(seen) == len(words)
    assert any(n.startswith(f"second reading: {len(words)} words") for n in p.text_layer_notes)


def test_a_missing_second_model_is_noted_and_nothing_is_fetched(monkeypatch, tmp_path):
    from verixel_parser import ocr

    monkeypatch.setattr(ocr, "MODELS_DIR", tmp_path)
    assert "is not in" in ocr.second_reader_status()
    p = build_document_model(scanned_pdf(printed_page()), "scan.pdf").pages[0]
    assert all(e.second_text is None for e in p.elements)
    assert any(n.startswith("second reading not set up") for n in p.text_layer_notes)
    assert list(tmp_path.iterdir()) == []


def test_the_real_second_model_reads_a_scan_the_same_way():
    import pytest

    from verixel_parser.ocr import second_reader_status

    if second_reader_status() != "ready":
        pytest.skip("second model not fetched (python -m verixel_parser.fetch_models)")
    p = build_document_model(scanned_pdf(printed_page()), "scan.pdf").pages[0]
    amounts = [e for e in p.elements if e.kind == "word" and "," in e.text and "." in e.text]
    # Spaces aside, as core compares them.
    assert amounts and all(e.second_text.replace(" ", "") == e.text.replace(" ", "") for e in amounts)
