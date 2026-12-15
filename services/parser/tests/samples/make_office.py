"""Write the office samples from a synthetic statement's known answer (run once; the files are
committed): statement.xlsx (label and value in neighbouring cells, then the table) and
statement.docx (header lines as paragraphs, the transactions as a Word table) and statement.xls
(old Excel, with the dates as real Excel dates). --xls-only writes just the .xls.

    python tests/samples/make_office.py ../../testset/known-answers/synthetic-1-6.json
"""
import json
import sys
from pathlib import Path

import datetime

import docx
import openpyxl
import xlwt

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
# Old Excel (.xls): the dates as real Excel dates, as banks' exports often have them.
book = xlwt.Workbook()
sh = book.add_sheet("Statement")
date_style = xlwt.easyxf(num_format_str="DD/MM/YYYY")
out = [["Synthetic Bank Ltd"], *[[label, value] for label, value in header], [], columns]
for i, row in enumerate(out):
    for c, v in enumerate(row):
        sh.write(i, c, v)
for j, (r, row) in enumerate(zip(known["rows"], rows), start=len(out)):
    sh.write(j, 0, datetime.date.fromisoformat(r["date"]), date_style)
    for c, v in enumerate(row[1:], start=1):
        sh.write(j, c, v)
sh.write(j + 2, 0, "Closing Balance")
sh.write(j + 2, 1, money(f["closing_balance"]))
if "--xls-only" not in sys.argv:
    wb.save(HERE / "statement.xlsx")
    d.save(HERE / "statement.docx")
book.save(str(HERE / "statement.xls"))
print("wrote the samples")
