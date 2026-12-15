# Verixel development phases

Source: [build-plan-v2.md](build-plan-v2.md). This file breaks the seven phases of that plan into
milestones a very small team can finish one at a time. A phase starts only when the one before it
passes its exit test. Each milestone ends in something that runs.

Status key: ✅ done · 🟡 in progress · ⬜ not started

## Repository map

| Path | Part | Language |
| --- | --- | --- |
| `packages/core` | Types (`money`, `date`, `ifsc`), `defineDocumentType()`, check runner, ledger checks, statuses, scorer | TypeScript |
| `apps/api` | NestJS API: files, documents, definitions, corrections, export, auth, AI gateway (phase 3) | TypeScript |
| `apps/worker` | BullMQ job worker: runs the eleven pipeline steps | TypeScript |
| `apps/web` | Next.js web app: upload, review screen, Learning page, test-set dashboard | TypeScript |
| `services/parser` | FastAPI parser: document model with stable element IDs, page images, OCR adapters | Python |
| `db/migrations` | PostgreSQL schema (the sixteen tables plus `settings`) | SQL |
| `testset` | Known-answer statements and their files (files are git-ignored) | JSON |

---

## Phase 0 — Foundations 🟡

Goal: a file uploaded on preview is stored and listed; the scorer runs on the test set.

| # | Milestone | Status |
| --- | --- | --- |
| 0.1 | Monorepo: pnpm workspace, TypeScript base config, lint, Vitest, Python service with pytest | ✅ |
| 0.2 | Docker Compose: web, api, worker, parser, PostgreSQL, Redis, S3-compatible bucket (SeaweedFS; MinIO no longer ships free images), Caddy | ✅ |
| 0.3 | Database schema: all sixteen tables and `settings` as the first migration | ✅ |
| 0.4 | Upload and storage: original stored unchanged with its SHA-256 hash; duplicate uploads linked; list endpoint | ✅ (API) |
| 0.5 | Web upload and file list page | ✅ (basic) |
| 0.6 | Known-answer format and the scorer (field accuracy, row recall, silent error rate, caught error share) | ✅ |
| 0.7 | Sign-in for invited testers: one-time invite links (`pnpm --filter @verixel/api invite`), httpOnly sessions, every API route guarded | ✅ |
| 0.8 | Preview server: Linux host, HTTPS via Caddy, push-to-main deploy with health check rollback, nightly backup | 🟡 built, needs server: CI builds and pushes the images and runs `deploy/deploy.sh` over SSH, which starts the previous images again if the health checks fail; only Caddy is reachable (`deploy/compose.preview.yml`); `deploy/backup.sh` (database dump and bucket copy, 14 days) and `deploy/restore.sh --check` tried on the local stack (50 documents, 12,121 values restored). Setup in `deploy/README.md`; the deploy job is skipped until `PREVIEW_HOST` is set |
| 0.9 | First 30 known-answer statements, each checked by a second person | ⬜ needs team |

**Exit test:** upload on preview → file appears in the list with its hash; `pnpm score` runs over
`testset/` and prints the measures.

## Phase 1 — Code reads text files 🟡 (engine done; needs real statements)

Goal: three banks' text PDFs and Excel files at 99% field accuracy; every injected error caught.

| # | Milestone | Status |
| --- | --- | --- |
| 1.1 | `money` type: whole paise, lakh and international grouping, `Dr`/`Cr`, brackets, signs, ₹/Rs/INR | ✅ |
| 1.2 | `date` type: Indian day-first formats, month names, two-digit years | ✅ |
| 1.3 | `ifsc` type and format checks | ✅ |
| 1.4 | `defineDocumentType()` with Zod validation; `bank_statement` v1 definition | ✅ |
| 1.5 | Check runner with the four outcomes; value statuses (Verified, Needs a look, Check failed, Cannot be checked) | ✅ |
| 1.6 | Ledger checks: balance chain, opening + moves = closing, dates in order and inside period, no duplicate rows, exactly one of debit/credit | ✅ |
| 1.7 | Parser service: document model for text PDFs (pdfplumber) and Excel (openpyxl/xlrd) with stable IDs for words, lines, cells | ✅ PDF, xlsx, docx and Google Sheets shared by link (fetched as their .xlsx export; only `docs.google.com/spreadsheets` links, a private sheet is refused with what to do). The synthetic statement as Excel and as Word reads exactly as the PDF does (0 wrong values, same statuses; golden tests). The same statement as old Excel (.xls, dates stored as real Excel dates) reads the same too. Private Sheets need Google credentials from the team |
| 1.8 | Layout profile format (data): identify text, header field labels, column map, row rules (`profiles/*.json`) | ✅ |
| 1.9 | Profile reader: join multi-line narrations, carry tables over page breaks, drop repeated headers and page totals; PDFs and sheets; separate, signed or typed amount columns | ✅ |
| 1.10 | Fingerprinting and profile matching (trusted beats candidate) | ✅ |
| 1.11 | Hand-written profiles for 3 banks | ⬜ needs statements |
| 1.12 | Grounding check: every value resolves to element IDs and matches the page verbatim | ✅ |
| 1.13 | Worker pipeline for text files, end to end: upload → queue → parser → match → read → check → stored values (`pnpm smoke`) | ✅ (identify and quality gate are basic) |
| 1.14 | Error-injection test: misread digits, swapped columns, lost and repeated rows injected into the page; every one caught, no silent errors (74 cases) | ✅ |

**Test-set runner:** `pnpm synth` writes made-up statements; `pnpm testset:run` reads every test-set file through the
parser and the code reader; `pnpm score` prints the measures.

**Finding from 1.14:** the plan's one-paisa tolerance let a misread last digit (5 for 6) pass silently.
Arithmetic checks are now exact by default (`checks.money_tolerance_paise` = 0, migration 002).

**Exit test:** the 3 banks' text PDFs and Excel files score ≥ 99% field accuracy; 100% of injected
errors are flagged as anything but Verified.

## Phase 2 — Review 🟡

Started before Phase 1's exit test, which is waiting on real statements; everything here is tested on
made-up statements.

Goal: a reviewer clears a flagged statement in under 5 minutes; every correction is recorded.

| # | Milestone |
| --- | --- |
| 2.1 | Page rendering with PDF.js; boxes over every grounded value ✅ (sheets: cell grid) |
| 2.2 | Two-pane review: page left, header fields and transactions right, linked selection ✅ |
| 2.3 | Status summary bar, colour + icon per status, worst-first keyboard navigation (j/k, e, Esc) ✅ |
| 2.4 | One-line "why" message per flagged value ✅ |
| 2.5 | Edit a value (must be found on the page, or "not on the page" with a reason) ✅ |
| 2.6 | Map on the page: pick header labels off the page, assign them to columns and fields, preview what the mapping reads and which checks fail → saved as a new **candidate** layout (never edits one in place) → re-read. Each read is numbered; earlier reads are kept ✅ |
| 2.7 | Checks re-run on every change; cascade visible ("5 values changed status · 5 now Verified") ✅ |
| 2.8 | Approval: blocked on Check failed unless accepted with reason; locks values; records versions ✅ |
| 2.9 | Excel and CSV export (released on approval) ✅ |
| 2.10 | Value versions and the `corrections` audit trail ✅ |
| 2.11 | "Report a problem" button (note + page + selected value; admin list at `GET /problems`) ✅; end-to-end smoke test (API level, `pnpm smoke`) ✅; browser level (Playwright, `pnpm smoke:browser`: sign in by invite, upload, review, a correction that is refused until marked "not on the page" with a reason, approve, CSV export) ✅, run in CI against the whole stack in Docker |

## Phase 3 — AI on new layouts 🟡 (built and tested with scripted models; first real-model run pending)

Goal: a new bank's layout gets a working candidate profile with no developer; its second statement
needs no AI call.

| # | Milestone |
| --- | --- |
| 3.1 | AI gateway (`packages/ai`): providers Claude (Anthropic) and Groq (`AI_PROVIDER`), model pins (`ai.model`, Claude Opus 5.5; `ai.groq_model`), prices (`ai.prices`), prompt versions, masking of account numbers and e-mails, cost/time log in `model_calls`, SDK retries, daily spend cap, server-side refusal fallback. Off unless `AI_PROVIDER=anthropic` ✅ |
| 3.2 | Extract by reference: the model answers with word and line IDs only; code resolves them to labels, so it never types a value ✅ |
| 3.3 | New-layout investigator (find text, list lines, try a draft and see the checks, submit; 12-call limit) → candidate profile, then the document is read with it. The crop tool waits for page images (Phase 4) ✅ |
| 3.4 | Candidate profiles; new/candidate profile caps values at Needs a look ✅ |
| 3.5 | Learning lifecycle: trusted after 3 approved documents by 2 different people since it became a candidate; corrections demote a trusted profile and retire a candidate; thresholds in `settings` ✅ |
| 3.6 | Replay on every past approved document before trust; any difference keeps it a candidate ✅ |
| 3.7 | Aliases (every saved layout's labels; follow the layout's state; pre-fill the map on a new layout and hint the investigator) and corrected examples (kept from every correction with their page region; trusted when someone else approves). Examples are shown to model reading in Phase 4 ✅ |
| 3.8 | Learning page: every layout, where it came from, documents, approvals, corrections, why it is in its state, AI spend, switch off/on, replay ✅ |

## Phase 4 — Scans and photos 🟡 (all steps built; to measure on real scans, which only the team can supply)

Goal: scanned statements at 95% field accuracy, with 99% of wrong values caught.

| # | Milestone |
| --- | --- |
| 4.1 | Quality gate (parser, Pillow): resolution, sharpness, contrast, skew, cut-off edges on picture pages; a page too poor to read is declined with what is wrong and a request for a better copy ✅ (thresholds to tune on real scans) |
| 4.2 | Page identification: statement / cover / terms / blank / unknown; terms and blank pages are not read; a document with no statement page and no fitting layout is declined ✅ |
| 4.3 | OCR of picture pages: RapidOCR (PaddleOCR's PP-OCR models on ONNX Runtime, CPU, free, nothing leaves the server) behind an adapter (`OCR_ENGINE`, `off` to skip). Words become the same word/line elements as a text layer, so profiles read scans unchanged. A single OCR reading is never Verified (flag `single_reading`). Scanned copies of the test set (200 dpi, 150 dpi JPEG, photo-like): 100% of 2,055 values, 0 silent errors 🟡 (whole-page OCR, not table crops; real scans not measured yet) |
| 4.4 | Second reading: every OCR word is read again from its own crop by a different model (PP-OCRv5 English, `OCR_SECOND_ENGINE`); code compares them per value. Agreeing values go forward to the checks and can be Verified; differing ones are Needs a look with both readings ("two readings disagree: 8,340.00 and 3,340.00"); empty cells and words read once stay Needs a look. The model is fetched at build time (`python -m verixel_parser.fetch_models`, SHA-256 checked), never at run time. Scanned test set: 1,145 values agree, 1 differs (a narration read "APRIL" and "APRII", sent to review), 0 silent errors; 30-35% of values on a scan are now Verified, the rest are empty cells or values no check covers ✅ |
| 4.5 | Text against picture: up to 80 numbers per text-layer page are compared with OCR of the same place on the rendered page; a confident mismatch replaces the page's text with OCR of the picture and says why ("text says 7,735.42, page shows 1,735.42"). No false alarms on 3,912 numbers from honest PDFs ✅ |
| 4.6 | Repair suggestions: missed row, swapped debit/credit, misread digit (8/3, 1/7, 0/8, 5/6, 6/8), only when one explanation fixes a failed check and breaks nothing; before/after with one-click accept or dismiss ✅ |

## Phase 5 — Words and safety 🟡 (all steps built; the interpreter's first real-model run and the 10-instruction goal wait for AI to be switched on)

Goal: 10 typical instructions become correct rules; a planted bad correction is stopped before it is
trusted.

| # | Milestone |
| --- | --- |
| 5.1 | Rule format: fixed list of conditions (equals, contains, starts/ends with, empty, not empty; all/any/not; the field "line" is the printed line) and actions (drop the row, move, swap or clear a value, join a narration line to the row above), as data. No action types a value. Rules apply after the layout reads the rows, in scope (bank, layout version or every layout). In review: "Add a rule" builds one, previews what it changes here and the checks before and after, and replays it over approved documents. It is refused if it changes nothing, makes this document's checks worse or changes an approved value that was right. A saved rule is a candidate; values it touches stay Needs a look ✅ |
| 5.2 | Instruction interpreter agent (6-call limit, `agents.interpreter_step_limit`): shows rows, previews a draft on this document with replay, proposes. Code checks the draft (fixed list, known columns, every matched text is on the page, nothing harmed). The draft fills the form; a person previews and saves it. Only when AI is on ✅ (scripted-model tests; first real-model run pending) |
| 5.3 | Known-answer audits: an admin puts an unmarked copy of an approved document in the review queue; its approved values are the answers. A correction away from an answer, or approving a wrong value, is recorded on the Learning page and holds the reviewer back: their corrections of the last `audit.holdback_days` (14) are marked held, examples and recent rules they produced go back to candidate, and new corrections teach nothing until an admin clears the hold. Audit copies never count for learning, replays, profile health or checks across statements ✅ |
| 5.4 | Rule lifecycle: trusted after `learning.rule_trusted_after_approved_docs` (3) approved documents it changed since it became a candidate, no correction against it, a clean replay and a second person (approver ≠ author). Widening to every layout needs a second person and a clean replay, and makes it a candidate again. Corrections on values it touched retire a candidate or demote a trusted rule. Rules on the Learning page: state and why, scope, author, approvals, documents, corrections, approve, widen, switch off/on ✅ |
| 5.5 | Profile health: every read is recorded as read (`profile_reads`). When `profile_health.max_failing_share` (0.4) of the last `profile_health.window_docs` (10) documents since the last state change had a failed check (at least `profile_health.min_docs`, 5), a trusted profile is demoted to candidate and its documents in review are read again. Health is shown on the Learning page ✅ |
| 5.6 | Checks across statements of the same account (ledger pattern): the statement before must close where this one opens and the one after must open where it closes (a broken link fails the balance); gaps and overlaps between periods, and each transaction also on an overlapping statement, need a look (new outcome "attention"). Run on every read and every re-check ✅ |
| 5.7 | Masking: the AI gateway masks everything it sends (digit runs, e-mails and, when known, the values of fields marked `sensitive: true`, such as the holder's name), and log lines that can carry page text are masked. The investigator runs before fields are read, so it masks only digit runs and e-mails; whether to mask names before hosted calls is the team's decision ✅ |

## Phase 6 — Second type and own servers 🟡 (6.1–6.4 built; PaddleOCR compared on the test set; the own-model run waits for a vLLM server; 6.5 waits for real statements)

Goal: a new `fields` type passes its known answers with no engine change; own-server results
measured against hosted.

| # | Milestone |
| --- | --- |
| 6.1 | Pattern layer (`packages/core/src/patterns/`): a pattern brings its checks, how a table row's cells become values (ledger: the three debit/credit styles) and checks against other documents; the reader, the check runner and cross-document checks ask the pattern instead of assuming a ledger. Profiles name their row-start column (a date, a serial number or any text) and the column wrapped lines join (`continuationColumn`). The `fields` pattern has no code of its own: its arithmetic is structured rules in the definition (`row_product`, `column_sum_equals_field`, `fields_sum_equals`), which prove values. New value type `gstin` with its check character (`fields.checksums` proves a GSTIN whose check character agrees and fails one that does not). The scorer aligns rows on any type's number and date columns ✅ |
| 6.2 | GST invoice (`definitions/gst-invoice.ts`): a definition only: fields, an items table, three arithmetic rules. 20 synthetic known-answer invoices from an invented seller (2 to 21 items, intra- and inter-state, wrapped descriptions, two-page invoices) with a hand-written profile. The pipeline reads with whichever type the matched profile belongs to and records it on the document (`document_type_id`); review, corrections, rules and audits take the document's own type. Test set: the 20 invoices score 100% through the real parser, statements unchanged, 0 silent errors. Two engine fixes the invoices found: OCR reading the letter O in a GSTIN as zero no longer makes the text-against-picture check distrust a correct text layer, and header labels match when OCR confuses l/1/I or O/0 ("Sl" read as "S1") ✅ |
| 6.3 | Own-server adapters: `OCR_ENGINE=paddleocr` (PaddleOCR on our machines; lines cut into words) beside RapidOCR, chosen per file by the worker's `ocr.engine` setting; `AI_PROVIDER=own_server` sends the investigator and interpreter to any OpenAI-compatible server such as vLLM (`OWN_MODEL_URL`, model in `ai.own_model`). PaddleOCR 3.8 installed and run on this machine (oneDNN off: it fails in Paddle 3.3 here, `PADDLE_ONEDNN=1` turns it on). The vLLM path is still tested only with a stand-in: no server yet 🟡 |
| 6.4 | Comparison on the test set: `testset:run --run NAME [--ocr ENGINE] [--as-picture]` writes a named run (`--as-picture` reads every PDF as a scan, so OCR reads it all); `pnpm compare A B` puts two runs side by side, deciding on silent errors first, then accuracy. First comparison, text layer against RapidOCR reading every page as a picture: all 23 documents present read with 0 wrong values and 0 silent errors either way. Switching is by setting (`ocr.engine`, `AI_PROVIDER`) 🟡 (hosted against own-server waits for 6.3's servers) | First real comparison, the 23 test documents read as pictures: RapidOCR 99.13% field accuracy, PaddleOCR 99.08%, both 0 silent errors, row recall 99.07% each; PaddleOCR about 45–60 s a page on a laptop CPU against 4 s. RapidOCR stays the default. The run found a silent error: OCR missed the seller's "GSTIN" label, so the "first" and "last" GSTIN were the same one and the buyer's GSTIN was Verified as the seller's. Fixed: header fields read from the same place on the page are flagged and never Verified. It also found the worker's parser call giving up after 5 minutes (Node's fetch); it now waits `PARSER_TIMEOUT_MS`, 30 minutes by default. `--only ID` reruns single documents.
| 6.5 | Test set grown to 300 statements ⬜ (needs real statements from the team) |

---

## Running the service (not a phase of its own)

| Item | Status |
| --- | --- |
| Upload retention: files older than `retention.upload_days` (30; 0 keeps everything) lose their original and page text, checked every six hours by the worker; values, review history and test-set files are kept, and so is any file with a document not yet finished. A stored original shared by duplicate uploads goes only when no live upload needs it. The review screen says when an original was deleted; replays and audits skip such documents | ✅ |
| Golden tests on every push: the parser's document model of two fixed sample files (`services/parser/tests/golden`) and core's extraction from those models (values, statuses, every check outcome) are compared with saved output | ✅ |
| Compose fixes found while writing the deploy: the worker container had no bucket settings (it could not have read an original), and the web image sent `/api` to itself instead of the API | ✅ |

## Needed from the team (blocks milestones marked "needs …")

- Statements for the test set: which banks, how many, with consent (0.9, 1.11)
- Two people to build and double-check known answers (0.9)
- The preview server (0.8)
- Hosted AI and OCR accounts and a monthly spending limit (phase 3, 4)
- A decision on masking names and account numbers before hosted calls (3.1)
