"""Quality gate and page identification (Phase 4.1, 4.2), with Pillow only.

Quality applies to pages that are pictures: photos, and PDF pages with no text layer. Each gets
resolution, sharpness, contrast, skew and cut-off edges, and a list of issues. A page with an
issue that makes reading unreliable is marked `too_poor`: the reviewer is asked for a better copy
before anything is read from it.

Page type says what a page is: a statement page (dated rows with amounts), a cover, terms and
conditions, blank, or unknown. Picture pages stay unknown until OCR can read them, unless blank.
"""

from __future__ import annotations

import re

from PIL import Image, ImageFilter, ImageOps, ImageStat

# Thresholds, chosen on generated pages and meant to be tuned on the test set.
MIN_DPI = 150          # below this, small print breaks up
MIN_SHARPNESS = 10.0   # Laplacian standard deviation near ink, on a 1200 px wide grey page
                       # (crisp print 65-90, light blur 15-30, unreadable blur under 8)
MIN_CONTRAST = 80.0    # grey levels between paper and ink (0-255)
MAX_SKEW = 3.0         # degrees; table columns drift past this
EDGE_INK = 0.04        # share of dark pixels in an edge strip that suggests text was cut off
BLANK_INK = 0.002      # share of dark pixels below which a page is blank

A4_SHORT_INCHES = 8.27


def _grey(img: Image.Image, width: int = 1200) -> Image.Image:
    g = ImageOps.exif_transpose(img).convert("L")
    if g.width > width:
        g = g.resize((width, max(1, round(g.height * width / g.width))), Image.Resampling.LANCZOS)
    return g


def _ink(g: Image.Image) -> Image.Image:
    """Dark pixels as 255, paper as 0, using a threshold between the page's light and dark."""
    lo, hi = g.getextrema()
    cut = lo + (hi - lo) * 0.55
    return g.point(lambda v: 255 if v < cut else 0)


def _share(binary: Image.Image) -> float:
    return ImageStat.Stat(binary).mean[0] / 255


def _percentile(hist: list[int], share: float) -> int:
    target, seen = sum(hist) * share, 0
    for level, n in enumerate(hist):
        seen += n
        if seen >= target:
            return level
    return 255


def ink_contrast(g: Image.Image) -> float:
    """Paper level minus ink level. A page is mostly paper, so a spread over all pixels would call
    sharp black print on white faint; the darkest 0.1% of pixels against the median is the ink."""
    hist = g.histogram()
    return float(_percentile(hist, 0.5) - _percentile(hist, 0.001))


def skew_degrees(g: Image.Image) -> float:
    """Skew by projection profiles: text rows line up when the page is straight, so the spread of
    row darkness is largest at the right angle."""
    ink = _ink(g.resize((600, max(1, round(g.height * 600 / g.width)))))

    def spread(angle: float) -> float:
        r = ink.rotate(angle, resample=Image.Resampling.BILINEAR, expand=False, fillcolor=0)
        rows = r.resize((1, r.height), Image.Resampling.BOX)
        return ImageStat.Stat(rows).var[0]

    best = max((a / 2 for a in range(-16, 17)), key=spread)  # -8..8 degrees, half-degree steps
    fine = max((best + a / 10 for a in range(-5, 6)), key=spread)
    return round(-fine, 1)


def image_quality(img: Image.Image, dpi: float | None = None) -> dict:
    """Score a picture page. `dpi` is known for scans inside PDFs; for photos it is estimated from
    the pixel size, assuming an A4 page fills the picture."""
    g = _grey(img)
    if dpi is None:
        dpi = min(img.size) / A4_SHORT_INCHES
    ink = _ink(g)
    ink_share = _share(ink)
    if ink_share < BLANK_INK or g.getextrema()[1] - g.getextrema()[0] < 30:
        return {"blank": True, "dpi": round(dpi), "issues": [], "too_poor": False, "score": None}

    lap = g.filter(ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], scale=1, offset=128))
    # Only around the ink: over the whole page, empty paper dilutes the measure and a crisp page
    # with little on it would read as blurred.
    sharpness = ImageStat.Stat(lap, ink.filter(ImageFilter.MaxFilter(5))).stddev[0]
    contrast = ink_contrast(g)
    skew = skew_degrees(g)
    w, h = ink.size
    strip = max(2, round(min(w, h) * 0.01))
    edges = {
        "top": _share(ink.crop((0, 0, w, strip))), "bottom": _share(ink.crop((0, h - strip, w, h))),
        "left": _share(ink.crop((0, 0, strip, h))), "right": _share(ink.crop((w - strip, 0, w, h))),
    }
    cut = [side for side, share in edges.items() if share > EDGE_INK]

    issues: list[str] = []
    if dpi < MIN_DPI:
        issues.append(f"low resolution: about {round(dpi)} dpi, needs {MIN_DPI}")
    if sharpness < MIN_SHARPNESS:
        issues.append(f"blurred (sharpness {sharpness:.1f}, needs {MIN_SHARPNESS})")
    if contrast < MIN_CONTRAST:
        issues.append(f"faint (contrast {contrast:.1f}, needs {MIN_CONTRAST})")
    if abs(skew) > MAX_SKEW:
        issues.append(f"skewed by {skew} degrees")
    if cut:
        issues.append(f"text runs off the {', '.join(cut)} edge")
    # Each measure as a share of its threshold, capped at 1; the score is the weakest one.
    parts = [min(1.0, dpi / MIN_DPI), min(1.0, sharpness / MIN_SHARPNESS), min(1.0, contrast / MIN_CONTRAST),
             1.0 if abs(skew) <= MAX_SKEW else max(0.0, 1 - (abs(skew) - MAX_SKEW) / 10), 0.5 if cut else 1.0]
    return {
        "blank": False, "dpi": round(dpi), "sharpness": round(sharpness, 1), "contrast": round(contrast, 1),
        "skew": skew, "cut_edges": cut, "ink": round(ink_share, 4),
        "issues": issues, "too_poor": bool(issues), "score": round(min(parts), 2),
    }


DATE = re.compile(r"\b(\d{1,2}[/\-. ](\d{1,2}|[A-Za-z]{3,9})[/\-. ,]+\d{2,4}|\d{4}-\d{2}-\d{2})\b")
AMOUNT = re.compile(r"\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b")
TERMS = re.compile(r"terms (and|&) conditions|grievance|deposit insurance|dicgc|kindly note|please note|disclaimer", re.I)


def page_type(lines: list[str]) -> tuple[str, str]:
    """What a page with text is, from its lines."""
    text = [l.strip() for l in lines if l.strip()]
    if not text:
        return "blank", "no text on the page"
    rows = sum(1 for l in text if DATE.search(l) and AMOUNT.search(l))
    # Even one dated row with an amount counts: a last page may hold a single row. Erring towards
    # "statement" only means the reader looks for a table and finds none.
    if rows >= 1:
        return "statement", f"{rows} line{'s' if rows != 1 else ''} with a date and an amount"
    words = sum(len(l.split()) for l in text)
    if TERMS.search(" ".join(text)) or (len(text) >= 8 and words / len(text) > 11 and rows == 0):
        return "terms", "notices or terms in running text"
    if len(text) <= 25:
        return "cover", "a short page with no transaction rows"
    return "unknown", "text, but neither transaction rows nor terms"
