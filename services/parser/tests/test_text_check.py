"""Text against picture (4.5): a text layer that says something other than the page shows is caught."""
import io

import pikepdf
import pypdfium2 as pdfium

from verixel_parser.readers import build_document_model

ROWS = [
    "Opening Balance: 10,000.00",
    "01/04/2024 ATM WDL MG ROAD 1,735.42 8,264.58",
    "03/04/2024 UPI REFUND 14,763.77 23,028.35",
    "05/04/2024 NEFT SALARY 10,359.02 33,387.37",
]


def _text_ops(rows: list[str], invisible: bool) -> bytes:
    ops = ["BT", "/F1 11 Tf"] + (["3 Tr"] if invisible else [])
    for i, row in enumerate(rows):
        x = 50.0
        for word in row.split(" "):
            ops.append(f"1 0 0 1 {x:.2f} {760 - i * 22:.2f} Tm ({word}) Tj")
            x += 7.0 * len(word) + 8
    ops.append("ET")
    return "\n".join(ops).encode()


def _pdf(content: bytes, image: bytes | None = None) -> bytes:
    pdf = pikepdf.new()
    font = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1,
                                                BaseFont=pikepdf.Name.Courier))
    resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=font))
    if image is not None:
        from PIL import Image
        img = Image.open(io.BytesIO(image)).convert("RGB")
        xobj = pikepdf.Stream(pdf, img.tobytes(), Type=pikepdf.Name.XObject, Subtype=pikepdf.Name.Image,
                              Width=img.width, Height=img.height, ColorSpace=pikepdf.Name.DeviceRGB,
                              BitsPerComponent=8)
        resources.XObject = pikepdf.Dictionary(Im0=xobj)
        content = b"q 595 0 0 842 0 0 cm /Im0 Do Q\n" + content
    page = pikepdf.Page(pikepdf.Dictionary(Type=pikepdf.Name.Page, MediaBox=[0, 0, 595, 842],
                                           Resources=resources, Contents=pikepdf.Stream(pdf, content)))
    pdf.pages.append(page)
    out = io.BytesIO()
    pdf.save(out)
    return out.getvalue()


def _picture_of(rows: list[str]) -> bytes:
    """What the bank printed: the rows rendered to a 200 dpi picture."""
    doc = pdfium.PdfDocument(_pdf(_text_ops(rows, invisible=False)))
    img = doc[0].render(scale=200 / 72).to_pil()
    doc.close()
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_an_honest_text_layer_passes():
    m = build_document_model(_pdf(_text_ops(ROWS, invisible=False)), "honest.pdf")
    p = m.pages[0]
    assert p.text_layer == "trusted"
    assert p.text_check["checked"] >= 8 and p.text_check["mismatches"] == []


def test_hidden_text_under_a_matching_picture_passes():
    m = build_document_model(_pdf(_text_ops(ROWS, invisible=True), _picture_of(ROWS)), "scan-with-text.pdf")
    assert m.pages[0].text_layer == "trusted" and m.pages[0].text_check["mismatches"] == []


def test_a_text_layer_that_lies_is_caught_and_the_page_is_read_from_the_picture():
    lying = [r.replace("1,735.42", "7,735.42") for r in ROWS]
    m = build_document_model(_pdf(_text_ops(lying, invisible=True), _picture_of(ROWS)), "edited.pdf")
    p = m.pages[0]
    assert [x["text"] for x in p.text_check["mismatches"]] == ["7,735.42"]
    assert p.text_layer == "ocr"
    assert any("text says 7,735.42, page shows 1,735.42" in n for n in p.text_layer_notes)
    text = " ".join(e.text for e in p.elements if e.kind == "line")
    assert "1,735.42" in text and "7,735.42" not in text


def test_a_letter_o_that_ocr_reads_as_zero_does_not_accuse_the_text_layer():
    # A GSTIN may hold the letter O right after digits; OCR reads it as a zero.
    from verixel_parser.readers import _digits
    assert _digits("27KBDPP9709O1ZM") == _digits("27KBDPP970901ZM")
    assert _digits("1,735.42") != _digits("7,735.42")
