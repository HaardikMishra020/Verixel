"""OCR engines chosen per request (6.3): an unknown engine is refused, PaddleOCR's lines become words."""
import pytest
from fastapi.testclient import TestClient

from verixel_parser import ocr
from verixel_parser.app import app


def test_a_line_is_cut_into_words_by_character_share():
    words = ocr.split_line("Total 1,234.50", [100.0, 10.0, 240.0, 24.0], 0.97)
    assert [w["text"] for w in words] == ["Total", "1,234.50"]
    assert words[0]["x0"] == 100.0 and words[1]["x1"] == pytest.approx(240.0)
    assert words[0]["x1"] < words[1]["x0"]


def test_the_engine_is_chosen_per_request_and_reset_after():
    token = ocr.use_engine("off")
    assert ocr.engine_name() == "off"
    ocr._engine_override.reset(token)
    assert ocr.engine_name() == "rapidocr"
    with pytest.raises(ValueError):
        ocr.use_engine("tesseract")


def test_the_parser_refuses_an_unknown_engine_and_reports_paddle():
    c = TestClient(app)
    r = c.post("/document-model", files={"file": ("a.pdf", b"%PDF-1.4")}, data={"ocr_engine": "nope"})
    assert r.status_code == 422
    h = c.get("/health").json()
    assert "paddleocr" in h["engines"] and h["paddleocr"] in ("ready",) or h["paddleocr"].startswith("PaddleOCR is not installed")
