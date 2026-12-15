"""The document model: every word, line and cell gets a stable ID, its text and its position.

IDs are deterministic: the same file always yields the same IDs, so a model can point at an
element (extract by reference) and code can resolve it back to the page.

  PDF word   p{page}-w{nnnn}     ordered top-to-bottom, then left-to-right
  PDF line   p{page}-l{nnn}      children = word IDs
  Sheet cell s{sheet}-r{row}-c{col}   1-based, as in the spreadsheet
  Word file  d1-l{nnn} paragraphs, d1-t{t}-r{r}-c{c} table cells
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

ElementKind = Literal["word", "line", "cell"]
# ocr: no text layer; the words come from OCR of the page picture.
TextLayerTrust = Literal["trusted", "distrusted", "none", "unknown", "ocr"]


class Element(BaseModel):
    id: str
    kind: ElementKind
    text: str
    x0: float | None = None
    y0: float | None = None
    x1: float | None = None
    y1: float | None = None
    row: int | None = None
    col: int | None = None
    children: list[str] = Field(default_factory=list)
    source: str  # text_layer, sheet, docx, ocr:<engine>
    # OCR words only: the second, independent reading of the same place (4.4), and its score.
    second_text: str | None = None
    second_score: float | None = None


class Page(BaseModel):
    number: int
    name: str | None = None  # sheet name for spreadsheets
    width: float | None = None
    height: float | None = None
    text_layer: TextLayerTrust = "unknown"
    text_layer_notes: list[str] = Field(default_factory=list)
    # statement, cover, terms, blank or unknown (a picture page OCR has not read yet)
    page_type: str = "unknown"
    page_type_reason: str | None = None
    # For picture pages: resolution, sharpness, contrast, skew, cut edges, issues, too_poor, score.
    quality: dict | None = None
    # Text against picture: {checked, mismatches: [{id, text, seen, score}]} for text-layer pages.
    text_check: dict | None = None
    elements: list[Element] = Field(default_factory=list)


class DocumentModel(BaseModel):
    kind: Literal["pdf", "xlsx", "xls", "docx", "image"]
    sha256: str
    pages: list[Page]
    needs_password: bool = False
    notes: list[str] = Field(default_factory=list)
