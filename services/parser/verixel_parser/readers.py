"""Readers: code reads every value it can. No model is called here."""
from __future__ import annotations

import hashlib
import io
import os
import re
from datetime import date, datetime

import pypdfium2 as pdfium
from PIL import Image, ImageOps

from .model import DocumentModel, Element, Page
from .ocr import OCR_DPI, engine_name, ocr_words, recognize, second_read, second_reader_status
from .quality import image_quality, page_type

LINE_TOLERANCE = 3.0  # points: words whose tops differ by less are on one line


class PasswordRequired(Exception):
    pass


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sniff_kind(data: bytes, filename: str = "") -> str:
    name = filename.lower()
    if data[:5] == b"%PDF-":
        return "pdf"
    if data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        return "xls"
    if data[:4] == b"PK\x03\x04":
        if name.endswith(".docx"):
            return "docx"
        return "docx" if b"word/" in data[:4000] else "xlsx"
    if data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image"
    raise ValueError("unsupported file type")


# ── PDF ─────────────────────────────────────────────────────────────────────


def _group_lines(words: list[dict]) -> list[list[dict]]:
    lines: list[list[dict]] = []
    for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
        if lines and abs(lines[-1][0]["top"] - w["top"]) < LINE_TOLERANCE:
            lines[-1].append(w)
        else:
            lines.append([w])
    return [sorted(line, key=lambda w: w["x0"]) for line in lines]


def _text_layer_trust(page, words: list[dict]) -> tuple[str, list[str]]:
    if not page.chars:
        return "none", ["no text layer: read as an image"]
    notes: list[str] = []
    cid = sum(1 for c in page.chars if c.get("text", "").startswith("(cid:"))
    if cid / max(len(page.chars), 1) > 0.05:
        notes.append("broken font map: unmapped glyphs")
    invisible = sum(1 for c in page.chars if c.get("non_stroking_color") in ((1,), (1, 1, 1), [1], [1, 1, 1]))
    if invisible / max(len(page.chars), 1) > 0.2:
        notes.append("much of the text is white: possibly hidden text")
    return ("distrusted" if notes else "trusted"), notes


# Text against picture (4.5): numbers in the text layer are compared with OCR of the same place on
# the rendered page. A text layer can lie (stale text under a picture, edited numbers, broken font
# maps); the picture is what the bank printed.
TEXT_CHECK_LIMIT = int(os.environ.get("TEXT_CHECK_LIMIT", "80"))  # number words checked per page; 0 = off
TEXT_CHECK_MIN_SCORE = 0.9  # an OCR reading below this cannot accuse the text layer
_DIGITS = re.compile(r"\d")


# Letters a picture cannot tell from digits: an identifier such as a GSTIN may hold the letter O
# right after digits, which OCR reads as a zero. Both sides are mapped before comparing, so such a
# reading never accuses a text layer that is right.
_CONFUSABLE = str.maketrans({"O": "0", "o": "0", "I": "1", "l": "1", "|": "1"})


def _digits(text: str) -> str:
    return "".join(_DIGITS.findall(text.translate(_CONFUSABLE)))


def _check_text_against_picture(page: Page, img, scale: float) -> list[dict] | None:
    """Mismatches between the text layer's numbers and OCR of the picture; None when not checked."""
    words = [e for e in page.elements if e.kind == "word" and len(_digits(e.text)) >= 2]
    if not words or TEXT_CHECK_LIMIT <= 0 or engine_name() == "off":
        return None
    if len(words) > TEXT_CHECK_LIMIT:  # spread the sample over the page
        step = len(words) / TEXT_CHECK_LIMIT
        words = [words[int(i * step)] for i in range(TEXT_CHECK_LIMIT)]
    mismatches: list[dict] = []
    for w in words:
        pad = 3
        box = (max(0, int(w.x0 * scale) - pad), max(0, int(w.y0 * scale) - pad),
               min(img.width, int(w.x1 * scale) + pad), min(img.height, int(w.y1 * scale) + pad))
        if box[2] - box[0] < 4 or box[3] - box[1] < 4:
            continue
        seen = recognize(img.crop(box))
        if seen is None:
            return None
        text, score = seen
        if score >= TEXT_CHECK_MIN_SCORE and _digits(text) != _digits(w.text):
            mismatches.append({"id": w.id, "text": w.text, "seen": text, "score": round(score, 3)})
    page.text_check = {"checked": len(words), "mismatches": mismatches}
    return mismatches


def read_pdf(data: bytes, password: str | None = None, as_picture: bool = False) -> DocumentModel:
    import pdfplumber
    import pikepdf

    try:
        pikepdf.open(io.BytesIO(data), password=password or "").close()
    except pikepdf.PasswordError as e:
        raise PasswordRequired() from e

    pages: list[Page] = []
    with pdfplumber.open(io.BytesIO(data), password=password or "") as pdf:
        for n, p in enumerate(pdf.pages, start=1):
            words = p.extract_words(keep_blank_chars=False, use_text_flow=False, extra_attrs=["size"])
            trust, notes = _text_layer_trust(p, words)
            if as_picture:  # read as if scanned: the text layer is ignored and the picture OCR'd (test sets)
                words, trust, notes = [], "none", ["text layer ignored: read as a picture"]
            page = Page(number=n, width=float(p.width), height=float(p.height), text_layer=trust, text_layer_notes=notes)
            _add_words(page, n, words, "text_layer")
            if trust == "none":
                _picture_page(page, data, n, password, p)
            else:
                if trust == "trusted":
                    _verify_text_layer(page, data, n, password)
                if page.text_layer != "ocr":
                    _classify(page)
            pages.append(page)
    return DocumentModel(kind="pdf", sha256=sha256(data), pages=pages)


def _verify_text_layer(page: Page, data: bytes, n: int, password: str | None) -> None:
    """Text against picture; a page whose text layer disagrees with its picture is read from the picture."""
    if TEXT_CHECK_LIMIT <= 0 or engine_name() == "off":
        return
    pdf = pdfium.PdfDocument(data, password=password or None)
    try:
        img = pdf[n - 1].render(scale=OCR_DPI / 72).to_pil()
    finally:
        pdf.close()
    bad = _check_text_against_picture(page, img, OCR_DPI / 72)
    if not bad:
        return
    shown = "; ".join(f"text says {m['text']}, page shows {m['seen']}" for m in bad[:3])
    more = f" and {len(bad) - 3} more" if len(bad) > 3 else ""
    page.text_layer_notes.append(f"text layer does not match the page picture ({shown}{more}): read from the picture instead")
    page.elements = []
    _read_picture(page, n, img, OCR_DPI, 72 / OCR_DPI)
    if page.text_layer != "ocr":  # the picture could not be read either: nothing on this page is trusted
        page.text_layer = "distrusted"


def _add_words(page: Page, n: int, words: list[dict], source: str) -> None:
    """Words (in page units) become word and line elements with stable IDs, in reading order."""
    wi = 0
    for li, line in enumerate(_group_lines(words), start=1):
        child_ids = []
        for w in line:
            wi += 1
            wid = f"p{n}-w{wi:04d}"
            child_ids.append(wid)
            page.elements.append(Element(id=wid, kind="word", text=w["text"], x0=w["x0"], y0=w["top"],
                                         x1=w["x1"], y1=w["bottom"], source=source,
                                         second_text=w.get("second_text"), second_score=w.get("second_score")))
        page.elements.append(Element(
            id=f"p{n}-l{li:03d}", kind="line", text=" ".join(w["text"] for w in line),
            x0=min(w["x0"] for w in line), y0=min(w["top"] for w in line),
            x1=max(w["x1"] for w in line), y1=max(w["bottom"] for w in line),
            children=child_ids, source=source))


def _second_reading(page: Page, img, words: list[dict]) -> None:
    """Read every OCR word again from its own crop with the second model (words are in picture pixels)."""
    status = second_reader_status()
    if status != "ready":
        if status != "off":
            page.text_layer_notes.append(f"second reading not set up: {status}")
        return
    differ = 0
    for w in words:
        pad = 3
        box = (max(0, int(w["x0"]) - pad), max(0, int(w["top"]) - pad),
               min(img.width, int(w["x1"]) + pad), min(img.height, int(w["bottom"]) + pad))
        if box[2] - box[0] < 4 or box[3] - box[1] < 4:
            continue
        got = second_read(img.crop(box))
        if got is None:
            return
        w["second_text"], w["second_score"] = got[0], round(got[1], 3)
        if got[0].replace(" ", "") != w["text"].replace(" ", ""):
            differ += 1
    page.text_layer_notes.append(f"second reading: {len(words)} words, {differ} read differently")


def _classify(page: Page) -> None:
    """Page type from the page's lines (or sheet rows)."""
    lines = [e.text for e in page.elements if e.kind == "line"]
    if not lines:
        rows: dict[int, list[str]] = {}
        for e in page.elements:
            if e.kind == "cell" and e.row is not None:
                rows.setdefault(e.row, []).append(e.text)
        lines = [" ".join(r) for _, r in sorted(rows.items())]
    page.page_type, page.page_type_reason = page_type(lines)


def _picture_page(page: Page, data: bytes, n: int, password: str | None, plumber_page) -> None:
    """A PDF page with no text layer is a picture: render it, score it, and note the scan's resolution."""
    import pypdfium2 as pdfium

    dpi = None
    images = [i for i in plumber_page.images if i.get("srcsize") and (i["x1"] - i["x0"]) > 0]
    if images:
        big = max(images, key=lambda i: (i["x1"] - i["x0"]) * (i["bottom"] - i["top"]))
        dpi = big["srcsize"][0] / ((big["x1"] - big["x0"]) / 72)
    pdf = pdfium.PdfDocument(data, password=password or None)
    try:
        img = pdf[n - 1].render(scale=OCR_DPI / 72).to_pil()
    finally:
        pdf.close()
    # Rendered pixels back to PDF points.
    _read_picture(page, n, img, dpi, 72 / OCR_DPI)


def _read_picture(page: Page, n: int, img, dpi: float | None, to_page: float) -> None:
    """Quality gate, then OCR. A blank or too-poor page is not read; nothing is guessed from it."""
    page.quality = image_quality(img, dpi)
    if page.quality["blank"]:
        page.page_type, page.page_type_reason = "blank", "a picture with nothing on it"
        return
    page.page_type, page.page_type_reason = "unknown", "a picture: OCR is needed to read it"
    if page.quality["too_poor"]:
        page.text_layer_notes.append("too poor to read: " + "; ".join(page.quality["issues"]))
        return
    # Straighten a slightly skewed page first, so each printed line stays one line.
    skew = page.quality.get("skew") or 0.0
    if abs(skew) >= 0.3:
        img = img.rotate(-skew, resample=Image.Resampling.BICUBIC, expand=False, fillcolor="white")
        page.text_layer_notes.append(f"straightened by {skew} degrees before OCR")
    words = ocr_words(img)
    if words is None:
        page.text_layer_notes.append("OCR is switched off")
        return
    _second_reading(page, img, words)
    scaled = [{**w, "x0": w["x0"] * to_page, "x1": w["x1"] * to_page,
               "top": w["top"] * to_page, "bottom": w["bottom"] * to_page} for w in words]
    page.text_layer = "ocr"
    _add_words(page, n, scaled, f"ocr:{engine_name()}")
    low = [w for w in words if w["score"] < 0.8]
    if low:
        page.text_layer_notes.append(f"{len(low)} word(s) read with low OCR confidence")
    _classify(page)


# ── Spreadsheets ────────────────────────────────────────────────────────────


def _cell_text(v) -> str:
    """Cells keep their text as the sheet shows it; typed parsing happens in the TS types."""
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.date().isoformat() if v.time() == datetime.min.time() else v.isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float):
        return f"{v:.2f}" if v != int(v) or abs(v) < 1e15 else repr(v)
    return str(v).strip()


def read_xlsx(data: bytes) -> DocumentModel:
    import openpyxl

    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    pages = []
    for si, ws in enumerate(wb.worksheets, start=1):
        page = Page(number=si, name=ws.title, text_layer="trusted")
        for r, row in enumerate(ws.iter_rows(values_only=True), start=1):
            for c, v in enumerate(row, start=1):
                text = _cell_text(v)
                if text:
                    page.elements.append(Element(id=f"s{si}-r{r}-c{c}", kind="cell", text=text, row=r, col=c, source="sheet"))
        pages.append(page)
    for pg in pages:
        _classify(pg)
    return DocumentModel(kind="xlsx", sha256=sha256(data), pages=pages)


def read_xls(data: bytes) -> DocumentModel:
    import xlrd

    book = xlrd.open_workbook(file_contents=data)
    pages = []
    for si in range(book.nsheets):
        sh = book.sheet_by_index(si)
        page = Page(number=si + 1, name=sh.name, text_layer="trusted")
        for r in range(sh.nrows):
            for c in range(sh.ncols):
                cell = sh.cell(r, c)
                v = cell.value
                if cell.ctype == xlrd.XL_CELL_DATE:
                    v = xlrd.xldate.xldate_as_datetime(v, book.datemode)
                text = _cell_text(v)
                if text:
                    page.elements.append(Element(id=f"s{si + 1}-r{r + 1}-c{c + 1}", kind="cell", text=text,
                                                 row=r + 1, col=c + 1, source="sheet"))
        pages.append(page)
    for pg in pages:
        _classify(pg)
    return DocumentModel(kind="xls", sha256=sha256(data), pages=pages)


# ── Word ────────────────────────────────────────────────────────────────────


def read_docx(data: bytes) -> DocumentModel:
    import docx

    d = docx.Document(io.BytesIO(data))
    page = Page(number=1, text_layer="trusted")
    for i, para in enumerate((p for p in d.paragraphs if p.text.strip()), start=1):
        page.elements.append(Element(id=f"d1-l{i:03d}", kind="line", text=para.text.strip(), source="docx"))
    for ti, table in enumerate(d.tables, start=1):
        for r, row in enumerate(table.rows, start=1):
            for c, cell in enumerate(row.cells, start=1):
                if cell.text.strip():
                    page.elements.append(Element(id=f"d1-t{ti}-r{r}-c{c}", kind="cell", text=cell.text.strip(),
                                                 row=r, col=c, source="docx"))
    _classify(page)
    return DocumentModel(kind="docx", sha256=sha256(data), pages=[page])


def build_document_model(data: bytes, filename: str = "", password: str | None = None, as_picture: bool = False) -> DocumentModel:
    kind = sniff_kind(data, filename)
    if kind == "pdf":
        return read_pdf(data, password, as_picture)
    if kind == "xlsx":
        return read_xlsx(data)
    if kind == "xls":
        return read_xls(data)
    if kind == "docx":
        return read_docx(data)
    return read_image(data)


def read_image(data: bytes) -> DocumentModel:
    """A photo or scan: scored for quality now; OCR (layout detection, then regions) comes next."""
    img = Image.open(io.BytesIO(data))
    img.load()
    img = ImageOps.exif_transpose(img)
    # Page units are points with the picture's width taken as A4's (595 pt), as for a PDF page.
    to_page = 595.0 / img.width
    page = Page(number=1, width=595.0, height=img.height * to_page, text_layer="none")
    dpi = img.info.get("dpi", (None,))[0]
    # Phone photos often claim 72 dpi whatever their size; trust only a plausible scanner value.
    _read_picture(page, 1, img, float(dpi) if dpi and dpi >= 100 else None, to_page)
    return DocumentModel(kind="image", sha256=sha256(data), pages=[page])
