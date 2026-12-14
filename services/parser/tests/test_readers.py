import io

import openpyxl
from fastapi.testclient import TestClient

from conftest import make_pdf
from verixel_parser.app import app
from verixel_parser.readers import build_document_model

STATEMENT = [
    (40, 60, "Account No: 000012345678"),
    (40, 100, "Date"), (120, 100, "Narration"), (300, 100, "Withdrawal"), (400, 100, "Deposit"), (500, 100, "Balance"),
    (40, 120, "02/04/2024"), (120, 120, "NEFT salary"), (400, 120, "5,000.00"), (500, 120, "15,000.00"),
    (40, 140, "05/04/2024"), (120, 140, "UPI grocer"), (300, 140, "1,250.50"), (500, 140, "13,749.50"),
]


def test_pdf_words_and_lines_get_stable_ids():
    data = make_pdf(STATEMENT)
    m1 = build_document_model(data, "s.pdf")
    m2 = build_document_model(data, "s.pdf")
    assert m1 == m2, "same file must give the same IDs"
    page = m1.pages[0]
    assert page.text_layer == "trusted"
    lines = [e for e in page.elements if e.kind == "line"]
    assert [l.id for l in lines] == ["p1-l001", "p1-l002", "p1-l003", "p1-l004"]
    assert lines[2].text == "02/04/2024 NEFT salary 5,000.00 15,000.00"
    words = {e.id: e for e in page.elements if e.kind == "word"}
    assert all(w in words for w in lines[2].children)
    deposit = next(e for e in page.elements if e.kind == "word" and e.text == "5,000.00")
    assert 395 <= deposit.x0 <= 405


def test_xlsx_cells_get_sheet_row_col_ids():
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Statement"
    ws.append(["Date", "Narration", "Debit", "Credit", "Balance"])
    ws.append(["02/04/2024", "NEFT salary", None, 5000, 15000])
    buf = io.BytesIO()
    wb.save(buf)
    m = build_document_model(buf.getvalue(), "s.xlsx")
    assert m.kind == "xlsx"
    cells = {e.id: e.text for e in m.pages[0].elements}
    assert cells["s1-r1-c1"] == "Date"
    assert cells["s1-r2-c4"] == "5000"
    assert "s1-r2-c3" not in cells  # empty cells carry no element


def test_api_document_model_and_unsupported_type():
    client = TestClient(app)
    assert client.get("/health").json() == {"ok": True}
    r = client.post("/document-model", files={"file": ("s.pdf", make_pdf(STATEMENT), "application/pdf")})
    assert r.status_code == 200
    assert r.json()["pages"][0]["elements"][0]["id"].startswith("p1-")
    r = client.post("/document-model", files={"file": ("x.txt", b"hello", "text/plain")})
    assert r.status_code == 415
