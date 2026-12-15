"""Write the office samples from a synthetic statement's known answer (run once; the files are
committed): statement.xlsx (label and value in neighbouring cells, then the table) and
statement.docx (header lines as paragraphs, the transactions as a Word table).

    python tests/samples/make_office.py ../../testset/known-answers/synthetic-1-6.json
"""
import json
import sys
from pathlib import Path

import docx
import openpyxl

HERE = Path(__file__).parent
known = json.loads(Path(sys.argv[1]).read_text())
f = known["fields"]


def money(p):
    if p is None:
        return ""
    s = f"{p / 100:,.2f}"
    return s


def ddmmyyyy(iso):
    y, m, d = iso.split("-")
    return f"{d}/{m}/{y}"


header = [("Account No", f["account_number"]), ("IFSC", f["ifsc"]),
          ("Statement Period", f"{ddmmyyyy(f['period_from'])} to {ddmmyyyy(f['period_to'])}"),
          ("Opening Balance", money(f["opening_balance"]))]
columns = ["Date", "Narration", "Withdrawal", "Deposit", "Balance"]
rows = [[ddmmyyyy(r["date"]), r["narration"], money(r["debit"]), money(r["credit"]), money(r["balance"])] for r in known["rows"]]

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Statement"
ws.append(["Synthetic Bank Ltd"])
for label, value in header:
    ws.append([label, value])
ws.append([])
ws.append(columns)
for r in rows:
    ws.append(r)
ws.append([])
ws.append(["Closing Balance", money(f["closing_balance"])])
wb.properties.created = wb.properties.modified = __import__("datetime").datetime(2024, 5, 1)
wb.save(HERE / "statement.xlsx")

d = docx.Document()
d.core_properties.created = d.core_properties.modified = __import__("datetime").datetime(2024, 5, 1)
d.add_paragraph("Synthetic Bank Ltd")
for label, value in header:
    d.add_paragraph(f"{label}: {value}")
t = d.add_table(rows=1 + len(rows), cols=len(columns))
for c, name in enumerate(columns):
    t.cell(0, c).text = name
for r, row in enumerate(rows, start=1):
    for c, v in enumerate(row):
        t.cell(r, c).text = v
d.add_paragraph(f"Closing Balance: {money(f['closing_balance'])}")
d.save(HERE / "statement.docx")
print("wrote statement.xlsx and statement.docx")
