"""Readers: code reads every value it can. No model is called here."""
from __future__ import annotations

import hashlib
import io
from datetime import date, datetime

from .model import DocumentModel, Element, Page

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
    # The text-against-picture comparison (OCR of sampled regions) arrives in phase 4.
    return ("distrusted" if notes else "trusted"), notes


def read_pdf(data: bytes, password: str | None = None) -> DocumentModel:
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
            page = Page(number=n, width=float(p.width), height=float(p.height), text_layer=trust, text_layer_notes=notes)
            wi = 0
            for li, line in enumerate(_group_lines(words), start=1):
                child_ids = []
                for w in line:
                    wi += 1
                    wid = f"p{n}-w{wi:04d}"
                    child_ids.append(wid)
                    page.elements.append(Element(id=wid, kind="word", text=w["text"], x0=w["x0"], y0=w["top"],
                                                 x1=w["x1"], y1=w["bottom"], source="text_layer"))
                page.elements.append(Element(
                    id=f"p{n}-l{li:03d}", kind="line", text=" ".join(w["text"] for w in line),
                    x0=min(w["x0"] for w in line), y0=min(w["top"] for w in line),
                    x1=max(w["x1"] for w in line), y1=max(w["bottom"] for w in line),
                    children=child_ids, source="text_layer"))
            pages.append(page)
    return DocumentModel(kind="pdf", sha256=sha256(data), pages=pages)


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
    return DocumentModel(kind="docx", sha256=sha256(data), pages=[page])


def build_document_model(data: bytes, filename: str = "", password: str | None = None) -> DocumentModel:
    kind = sniff_kind(data, filename)
    if kind == "pdf":
        return read_pdf(data, password)
    if kind == "xlsx":
        return read_xlsx(data)
    if kind == "xls":
        return read_xls(data)
    if kind == "docx":
        return read_docx(data)
    # Images: layout detection and OCR adapters arrive in phase 4.
    return DocumentModel(kind="image", sha256=sha256(data), pages=[Page(number=1, text_layer="none")],
                         notes=["image OCR not available until phase 4"])
