"""OCR adapters (Phase 4.3). An engine turns a page picture into words with boxes; the readers group
them into lines exactly as they do for a text layer, so everything downstream reads OCR pages the
same way.

Engines:
  rapidocr  PaddleOCR's PP-OCR models on ONNX Runtime, on the CPU, on this machine (default).
            Free (Apache 2.0); nothing leaves the server.
  off       No OCR: picture pages are scored by the quality gate and declined.

Chosen with OCR_ENGINE. Hosted engines (and a second, independent engine for the second reading)
plug in here behind the same function.
"""

from __future__ import annotations

import logging
import os
from functools import lru_cache

from PIL import Image

# Pages are rendered at this resolution for OCR; word boxes are scaled back to page units.
OCR_DPI = 200
# Words below this recognition score are dropped: they are usually specks, not text.
MIN_WORD_SCORE = 0.5


def engine_name() -> str:
    return os.environ.get("OCR_ENGINE", "rapidocr").strip().lower() or "rapidocr"


@lru_cache(maxsize=1)
def _rapidocr():
    from rapidocr import RapidOCR

    logging.getLogger("RapidOCR").setLevel(logging.WARNING)
    return RapidOCR()


def ocr_words(img: Image.Image) -> list[dict] | None:
    """Words on the picture, in its pixels: {text, x0, top, x1, bottom, score}. None when OCR is off."""
    name = engine_name()
    if name == "off":
        return None
    if name != "rapidocr":
        raise ValueError(f"unknown OCR_ENGINE {name!r}")
    out = _rapidocr()(img.convert("RGB"), return_word_box=True)
    words: list[dict] = []
    for segment in out.word_results or ():
        for item in segment or ():
            # A segment with nothing recognised comes back empty; skip anything not (text, score, box).
            if not isinstance(item, (tuple, list)) or len(item) != 3:
                continue
            text, score, box = item
            text = (text or "").strip()
            if not text or float(score) < MIN_WORD_SCORE:
                continue
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            words.append({"text": text, "x0": float(min(xs)), "top": float(min(ys)),
                          "x1": float(max(xs)), "bottom": float(max(ys)), "score": round(float(score), 3)})
    return words
