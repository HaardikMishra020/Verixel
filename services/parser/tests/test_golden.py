"""Golden tests (build plan, "Testing"): the document model of fixed sample files is compared with
saved output, so a library upgrade or a reader change that moves an ID, a box or a line is seen.
The samples are made-up documents from the synthetic generator (statement and GST invoice), and
the statement as Excel and Word (tests/samples/make_office.py).
The text-against-picture check is off here: it runs OCR, whose output belongs to the OCR tests.

Rewrite the saved output after a deliberate change: GOLDEN_UPDATE=1 pytest tests/test_golden.py
Then run the core golden test, which extracts from these models: pnpm --filter @verixel/core test.
"""
import json
import os
from pathlib import Path

import pytest

from verixel_parser import readers
from verixel_parser.readers import build_document_model

HERE = Path(__file__).parent
SAMPLES = ["statement.pdf", "invoice.pdf", "statement.xlsx", "statement.docx", "statement.xls"]


def _rounded(v):
    """Coordinates to 1/1000 point: the last digits of a float may differ between machines."""
    if isinstance(v, float):
        return round(v, 3)
    if isinstance(v, list):
        return [_rounded(x) for x in v]
    if isinstance(v, dict):
        return {k: _rounded(x) for k, x in v.items()}
    return v


@pytest.mark.parametrize("sample", SAMPLES)
def test_document_model_matches_saved_output(sample, monkeypatch):
    monkeypatch.setattr(readers, "TEXT_CHECK_LIMIT", 0)
    name = sample.replace(".pdf", "")  # the PDFs keep their earlier names
    data = (HERE / "samples" / sample).read_bytes()
    model = build_document_model(data, sample).model_dump(mode="json", exclude_none=True)
    got = json.dumps(_rounded(model), indent=1, sort_keys=True) + "\n"
    path = HERE / "golden" / f"{name}.model.json"
    if os.environ.get("GOLDEN_UPDATE") == "1" or not path.exists():
        path.write_text(got, encoding="utf-8", newline="\n")
    assert got == path.read_text(encoding="utf-8"), f"{path.name} changed; if on purpose, rerun with GOLDEN_UPDATE=1"
