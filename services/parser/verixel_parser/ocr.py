"""OCR adapters (Phase 4.3). An engine turns a page picture into words with boxes; the readers group
them into lines exactly as they do for a text layer, so everything downstream reads OCR pages the
same way.

Engines:
  rapidocr  PaddleOCR's PP-OCR models on ONNX Runtime, on the CPU, on this machine (default).
            Free (Apache 2.0); nothing leaves the server.
  paddleocr PaddleOCR itself (PaddlePaddle), on this machine's CPU or GPU (6.3). Not installed by
            default: `pip install paddlepaddle paddleocr`; it fetches its models on first use, so
            fetch them when the image is built. Gives lines; words are cut from them by character.
  off       No OCR: picture pages are scored by the quality gate and declined.

Chosen with OCR_ENGINE, or per request (the `ocr_engine` form field, from the worker's `ocr.engine`
setting), so engines can be compared on the test set without restarting anything.

Second reading (4.4): every word OCR found is read again from its own crop by a different
recognition model (OCR_SECOND_ENGINE, default `rapidocr-en-v5`: PP-OCRv5's English model; the first
reading uses PP-OCRv6's multilingual model on whole lines). Code compares the two; only values both
readings agree on can be Verified. The model is never fetched at run time: put it in place with
`python -m verixel_parser.fetch_models` (the Docker image does this when it is built).
"""

from __future__ import annotations

import hashlib
import logging
import os
from contextvars import ContextVar
import urllib.request
from functools import lru_cache
from pathlib import Path

from PIL import Image

# Pages are rendered at this resolution for OCR; word boxes are scaled back to page units.
OCR_DPI = 200
# Words below this recognition score are dropped: they are usually specks, not text.
MIN_WORD_SCORE = 0.5


ENGINES = ("rapidocr", "paddleocr", "off")
_engine_override: ContextVar[str | None] = ContextVar("ocr_engine", default=None)


def engine_name() -> str:
    return _engine_override.get() or os.environ.get("OCR_ENGINE", "rapidocr").strip().lower() or "rapidocr"


def use_engine(name: str | None):
    """Use this engine for the current request; returns a token for `_engine_override.reset`."""
    if name is not None and name not in ENGINES:
        raise ValueError(f"unknown OCR engine {name!r} (one of {', '.join(ENGINES)})")
    return _engine_override.set(name)


def paddle_status() -> str:
    """'ready', or why PaddleOCR cannot run."""
    try:
        import paddleocr  # noqa: F401
    except ImportError:
        return "PaddleOCR is not installed (pip install paddlepaddle paddleocr)"
    return "ready"


@lru_cache(maxsize=1)
def _paddle():
    from paddleocr import PaddleOCR

    logging.getLogger("ppocr").setLevel(logging.WARNING)
    # oneDNN (Intel's CPU speed-up) fails in Paddle 3.3 on some CPUs ("ConvertPirAttribute2RuntimeAttribute
    # not support"): off unless PADDLE_ONEDNN=1.
    return PaddleOCR(use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=False, lang="en",
                     enable_mkldnn=os.environ.get("PADDLE_ONEDNN") == "1")


def _paddle_words(img: Image.Image) -> list[dict]:
    import numpy as np

    words: list[dict] = []
    for res in _paddle().predict(np.array(img.convert("RGB"))):
        for text, score, box in zip(res["rec_texts"], res["rec_scores"], res["rec_boxes"]):
            if float(score) < MIN_WORD_SCORE:
                continue
            words.extend(split_line(str(text), [float(v) for v in box], float(score)))
    return words


def split_line(text: str, box: list[float], score: float) -> list[dict]:
    """A recognised line → words, each given the share of the line's width its characters take."""
    text = text.strip()
    if not text:
        return []
    x0, top, x1, bottom = box
    per_char = (x1 - x0) / max(len(text), 1)
    out, pos = [], 0
    for part in text.split(" "):
        if part:
            out.append({"text": part, "x0": x0 + pos * per_char, "top": top, "x1": x0 + (pos + len(part)) * per_char,
                        "bottom": bottom, "score": round(score, 3)})
        pos += len(part) + 1
    return out


@lru_cache(maxsize=1)
def _rapidocr():
    from rapidocr import RapidOCR

    logging.getLogger("RapidOCR").setLevel(logging.WARNING)
    return RapidOCR()


@lru_cache(maxsize=1)
def _recognizer():
    """A separate engine for recognition-only calls: RapidOCR keeps per-call options on the engine,
    so sharing one with whole-page OCR changes what the next page read returns."""
    from rapidocr import RapidOCR

    return RapidOCR()


def ocr_words(img: Image.Image) -> list[dict] | None:
    """Words on the picture, in its pixels: {text, x0, top, x1, bottom, score}. None when OCR is off."""
    name = engine_name()
    if name == "off":
        return None
    if name == "paddleocr":
        status = paddle_status()
        if status != "ready":
            raise RuntimeError(status)
        return _paddle_words(img)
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


def recognize(img: Image.Image) -> tuple[str, float] | None:
    """Recognition only, on a crop that holds one word or line. None when OCR is off. RapidOCR's
    recogniser whatever the page engine: it is always installed and fast on small crops."""
    if engine_name() == "off":
        return None
    out = _recognizer()(img.convert("RGB"), use_det=False, use_cls=False, use_rec=True)
    txts = getattr(out, "txts", None) or ()
    scores = getattr(out, "scores", None) or ()
    if not txts:
        return "", 0.0
    return str(txts[0]).strip(), float(scores[0]) if scores else 0.0


# ── Second reading ─────────────────────────────────────────────────────────────────────────────

MODELS_DIR = Path(os.environ.get("OCR_MODELS_DIR", Path(__file__).resolve().parent.parent / "models"))
SECOND_MODELS = {
    "rapidocr-en-v5": {
        "file": "en_PP-OCRv5_rec_mobile.onnx",
        "url": "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/en_PP-OCRv5_rec_mobile.onnx",
        "sha256": "c3461add59bb4323ecba96a492ab75e06dda42467c9e3d0c18db5d1d21924be8",
        "params": {"Rec.lang_type": "EN", "Rec.model_type": "MOBILE", "Rec.ocr_version": "PPOCRV5"},
    },
}


def second_engine_name() -> str:
    return os.environ.get("OCR_SECOND_ENGINE", "rapidocr-en-v5").strip().lower() or "off"


def second_reader_status() -> str:
    """'ready', 'off', or why it cannot run."""
    name = second_engine_name()
    if name == "off" or engine_name() == "off":
        return "off"
    spec = SECOND_MODELS.get(name)
    if spec is None:
        return f"unknown OCR_SECOND_ENGINE {name!r}"
    if not (MODELS_DIR / spec["file"]).is_file():
        return f"model {spec['file']} is not in {MODELS_DIR} (run python -m verixel_parser.fetch_models)"
    return "ready"


@lru_cache(maxsize=1)
def _second():
    from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR

    spec = SECOND_MODELS[second_engine_name()]
    p = spec["params"]
    # RapidOCR takes its own enums. An explicit model path: it loads this file and never downloads.
    return RapidOCR(params={
        "Rec.lang_type": LangRec[p["Rec.lang_type"]], "Rec.model_type": ModelType[p["Rec.model_type"]],
        "Rec.ocr_version": OCRVersion[p["Rec.ocr_version"]], "Rec.model_path": str(MODELS_DIR / spec["file"]),
    })


def second_read(img: Image.Image) -> tuple[str, float] | None:
    """The second, independent reading of one word's crop. None when the second reader is not ready."""
    if second_reader_status() != "ready":
        return None
    out = _second()(img.convert("RGB"), use_det=False, use_cls=False, use_rec=True)
    txts = getattr(out, "txts", None) or ()
    scores = getattr(out, "scores", None) or ()
    if not txts:
        return "", 0.0
    return str(txts[0]).strip(), float(scores[0]) if scores else 0.0


def fetch_second_model(name: str | None = None) -> Path:
    """Download the second reading's model and check its SHA-256. Used at build time, not at run time."""
    spec = SECOND_MODELS[name or second_engine_name()]
    target = MODELS_DIR / spec["file"]
    if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == spec["sha256"]:
        return target
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(spec["url"], timeout=120) as r:
        data = r.read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != spec["sha256"]:
        raise RuntimeError(f"{spec['file']}: SHA-256 {digest} does not match the expected {spec['sha256']}")
    target.write_bytes(data)
    return target
