# Verixel build plan v2

Dec 14, 2026 · @Sneha Shah

## What it is

Verixel is a generic document extractor: it turns a PDF, image, Excel, Google Sheet or Word file into a structure the team has defined for that document type, proves each value where it can, and shows a person only what it cannot prove. Indian bank statements are the first document type, not a special case in the code.

The bet: **AI finds and explains; code reads, checks and decides.** Extraction tools that let a model read every value pass schema checks while the numbers are wrong. Verixel wins on trust and on getting cheaper with use, not on a better model.

### Principles that hold everywhere

1. **Code reads every value it can.** A text-layer PDF, Excel, Sheet or Word file is read by code. The AI only proposes a layout and a column mapping, and code checks the proposal.
2. **The AI points, it does not type.** Every word, line and cell gets a stable ID. When the AI is needed it returns IDs, and code resolves them to the text on the page (extract by reference).
3. **Every value is grounded.** Each value links to the exact place on the page it came from, shown in the review screen.
4. **Confidence comes from checks, never from the model.** A value is Verified only when a code check proves it: a balance chain, a total, a cross-reference. A model's self-reported score is ignored.
5. **Learning is data, never code.** Corrections become layout profiles, rules, aliases and examples, each narrow, visible, tested on past documents and reversible. The AI never writes code that runs.
6. **Known layouts cost nothing.** The second statement from the same bank layout is read by its saved profile with no AI call.
7. **A document type is a definition, not a module.** Adding one means writing a definition and its checks, not changing the engine.
8. **Everything that runs is pinned and measured.** Models, prompts and profiles are versioned; nothing changes in production without passing the known-answer test set.

## Decisions already made

These are settled and the plan builds on them.

| Decision | What it means for the build |
| --- | --- |
| Build, not buy | Parsers and models are rented or open source; the verifier, review and learning are ours |
| An experiment, no client yet | Success is measured on a test set, not on a customer's acceptance |
| First type: Indian bank statements, private and public-sector banks | The first test set covers many banks and layouts, scans included |
| Hosted AI first, own-server models later | Every model call goes through one gateway, so the switch is a configuration change |
| A small Python service is acceptable | Parsing and OCR live in Python; the app and API stay in TypeScript |
| The team defines the structure per document type and category | Document types are definitions the team writes, versioned like code |
| Very small team, no deadline | Seven phases, each usable on its own, each with an exit test |
| On-screen review plus Excel/CSV export first | More export formats and an API come after the core works |
| A correction applies to the same bank and layout by default | Learned items start narrow; widening is a deliberate step |
| Categorisation and fraud detection are out of the first version | The data model leaves room for them; nothing is built |

## The generic model

One engine serves every document type through three layers. The engine never names a document type; a document type never contains code beyond its checks.

| Layer | What it holds | Who changes it | Example |
| --- | --- | --- | --- |
| Core engine | Intake, the document model (words, lines, cells with IDs), reading, grounding, the check runner, review, learning, export | Developers, rarely | The same pipeline reads a statement and a contract |
| Document pattern | How a family of documents is shaped and which generic checks apply to it | Developers, once per pattern | `ledger`, `fields`, `hierarchy`, `clauses` |
| Document type | The fields, tables, checks, hints and export of one kind of document | The team, as data | `bank_statement` v1 |

### The four patterns

- **Ledger**: header fields plus a table of dated movements that must add up. Bank statements, card statements, passbooks, ledgers. Generic checks: running balance, opening plus movements equals closing, dates in order and inside the period, no duplicate rows.
- **Fields**: a fixed set of labelled values. Invoices, ID cards, forms, cheques. Generic checks: required fields, formats, totals equal the sum of lines, tax arithmetic.
- **Hierarchy**: nested sections and line items. Balance sheets, bills of quantity. Generic checks: children sum to parents.
- **Clauses**: long text where the output is found passages plus a few values. Contracts, deeds, legal notices. Generic checks: each value quotes its passage verbatim; parties and dates agree across clauses.

### A document type definition

A definition is a versioned Zod object written with `defineDocumentType()`. It says what to extract, how each field is described to a model, which checks prove it, and how it exports.

```ts
export const bankStatement = defineDocumentType({
  name: "bank_statement", version: 1, pattern: "ledger", issuerKind: "bank",
  fields: {
    account_number: { type: "string", required: true, sensitive: true,
      describe: "The account number, usually near the top", hint: "Often labelled A/c No." },
    ifsc:            { type: "ifsc" },
    period_from:     { type: "date", required: true },
    period_to:       { type: "date", required: true },
    opening_balance: { type: "money", required: true },
    closing_balance: { type: "money", required: true },
  },
  table: { name: "transactions", columns: {
    date: "date", value_date: "date?", narration: "text", reference: "text?",
    debit: "money?", credit: "money?", balance: "money" } },
  checks: [
    "ledger.balance_chain",
    "ledger.opening_plus_moves_equals_closing",
    "ledger.dates_within_period",
    { rule: "exactly one of debit, credit per row" },
  ],
  export: ["xlsx", "csv"],
});
```

- **Types carry their own parsing and checks.** `money` is stored in whole paise and understands lakh grouping, `Dr`/`Cr` suffixes and brackets. `date` understands Indian formats. `ifsc` checks the format.
- **Hints are data.** Each field's `describe` and `hint` go to the model; learned aliases and rules add layout-specific hints without changing the definition. Hints help the model find a value; code still formats it.
- **Plain-language rules compile to checks.** A rule written in words is turned into a check by the instruction interpreter, shown to a person, and saved only once it passes on past documents.
- **Versions never change in place.** A new field means version 2; documents keep the version they were read with.
- **Adding a document type** means writing the definition, choosing its pattern, adding 20 known-answer documents, and passing them. A new pattern is the only time engine code changes.

## How a file moves

A file goes through eleven steps. Only steps 6 and 8 may call an AI model, and only when no saved layout fits or a page is hard to read.

1. **Intake.** Upload a file or paste a Google Sheet link. The original is stored unchanged with its hash; a duplicate upload is linked to the earlier one. A password-protected PDF asks for its password.
2. **Identify.** Code splits the file into pages and sorts each page: statement page, cover letter, terms, blank, unknown. It guesses the document type and issuer from text and logos. A document no definition fits is declined with a reason, not forced into the nearest type.
3. **Quality gate.** Each page gets a score: real text layer or image, resolution, skew, blur, cut-off edges. A text layer that doesn't match what the page shows (broken fonts, hidden text) is distrusted and the page is treated as an image. A page too poor to read is flagged at once, and the reviewer is asked for a better copy.
4. **Build the document model.** Every word, line and table cell gets a stable ID, its text and its position. Text PDFs are read by pdfplumber, Excel by openpyxl and xlrd, Sheets through the Sheets API, Word by python-docx. For images and scans, layout detection finds the tables first; only those regions go to OCR.
5. **Match a layout profile.** Code fingerprints the layout from the issuer, header words and column positions. A trusted profile for that fingerprint means the page is read by code alone.
6. **Investigate a new layout.** With no profile, the new-layout investigator proposes one: where the header fields are, which column is which, how rows start and continue. It answers with element IDs, and code applies the proposal. The result is saved as a candidate profile.
7. **Read.** Code applies the profile: it joins multi-line narrations, carries tables across page breaks, drops repeated headers and page totals, and parses money and dates by their types.
8. **Second reading on hard pages.** A scanned or low-scoring page is read twice by independent methods (two OCR engines, or OCR and a vision model on the crop). Values that agree go forward; values that differ are marked for review.
9. **Check.** The definition's checks run. A failure is pinned to the place it happened: a broken balance chain names the first row where it breaks.
10. **Suggest a repair.** For a failed check, code searches the page for a single explanation: a missed row, swapped debit and credit, or a commonly misread digit (8 and 3, 1 and 7). A fix that makes the check pass becomes a one-click suggestion for the reviewer, never a silent change.
11. **Review, approve and export.** A document with every value Verified goes straight through, apart from a random sample kept for audit. Anything else waits in the review queue. Approval exports the data, and every correction becomes a learning candidate.

&#91;embedded content: how a file moves · 11 steps, 2 decisions\]

The only AI step is the investigator on a new layout; approved corrections flow back as profiles, so the next statement of that layout skips it.

## What confident means

A value is confident only when a code check proves it. Every value carries one of four statuses, and the review screen shows them with both a colour and an icon.

| Status | Meaning | Example |
| --- | --- | --- |
| Verified | A check passed that would fail if this value were wrong | A debit whose row continues the balance chain to the paisa |
| Needs a look | No check failed, but something lowers trust | Two readings disagree; a new layout; the value rests on a hint added last week |
| Check failed | A check that covers this value failed | The chain breaks at row 41 |
| Cannot be checked | No check covers this value | A narration's wording; a branch address |

### The checks

- **Arithmetic.** Running balance row by row; opening plus credits minus debits equals closing; totals equal the sum of their lines. Money is compared in whole paise with a tolerance of one paisa for rounding.
- **Format.** Dates are valid and in order; IFSC, PAN and account numbers match their formats; required fields are present.
- **Grounding.** Every value resolves to element IDs on the page, and its text matches the page verbatim after normalising only spacing and digit grouping. A value with no grounding is never Verified.
- **Text against picture.** On text-layer PDFs, a sample of values is compared with OCR of the same region. A mismatch distrusts the whole page's text layer.
- **Across documents.** Statement N's closing balance equals statement N+1's opening balance for the same account; periods don't overlap or leave gaps; the same transaction doesn't appear twice.
- **Type rules.** Checks the definition adds, such as exactly one of debit or credit per row.

### Rules for statuses

- A check is either passed, failed, not applicable or could not run. "Could not run" never counts as passed.
- A model's own confidence score is recorded for analysis and never changes a status.
- Cross-checks must be independent. A balance column read by the same mistaken profile as the debits can agree with a wrong reading, so a new or candidate profile caps every value at Needs a look until a person has approved one document read with it.

## The review screen

The reviewer sees the page and the extracted data side by side, and spends their time only on what isn't Verified.

- **Two panes.** The page image on the left, with a box over every extracted value; the structure on the right (header fields, then the transactions table). Selecting a value on either side highlights it on the other.
- **Worst first.** A summary bar counts values by status. Keyboard shortcuts jump to the next value that isn't Verified, starting with Check failed.
- **Why, in one line.** Every flagged value says why: "balance chain breaks here: expected 23,121.13, read 23,552.15" or "two readings disagree: 8,340.00 and 3,340.00".
- **Suggested repairs.** A repair from step 10 shows as a before and after; one click accepts it, and the checks run again at once.
- **The cascade is visible.** Fixing one row re-runs the checks, and the reviewer watches the following rows turn Verified. One correction often clears dozens of flags.

### Three ways to correct

1. **Edit a value.** Type the right value; it must still be found on the page, or the reviewer marks it "not on the page" with a reason.
2. **Map on the page.** Drag a box around a region, or click a column header and pick the field it holds ("this column is Withdrawals"). This corrects the profile, not just one value, and the whole document is read again.
3. **Say it in words.** "Dr in the amount column means debit at this bank" or "ignore the rows that say Opening Balance B/F". The instruction interpreter turns it into a proposed rule, shows what it would change on this document, and applies it only when the reviewer confirms.

### Approval

Approval is blocked while any value is Check failed, unless the reviewer accepts it with a reason; that reason is kept with the document. Approving locks the document's values, records who approved it and which profile, rules and model versions read it, and releases the export.

## How it learns

Every correction becomes one of four learned items. Each is data, scoped narrowly, tested before it is trusted, and can be switched off.

| Learned item | What it holds | Comes from | Example |
| --- | --- | --- | --- |
| Layout profile | Fingerprint, header field regions, column map, row rules | An approved document read with a new layout | "Bank A, 2024 layout: column 4 is Withdrawals" |
| Rule | A condition and an action, as structured data | A plain-language instruction or a repeated correction | "Skip rows whose narration starts with B/F" |
| Alias | A label and the field it means | Mapping a column or field on the page | "Withdrawal Amt.", "Dr", "Debit (₹)" all mean debit |
| Corrected example | A small region of a page and its right reading | Any correction | Shown to the model as an example on the same layout |

### Lifecycle

Every item moves through **candidate → trusted → retired**.

- **Candidate.** Made from a correction. It applies to new documents of the same issuer and layout, but values it touches stay Needs a look.
- **Trusted.** Reached after it has been used on a set number of approved documents (three to start) with no correction against it, and after a replay on every past approved document in its scope changes nothing that was right.
- **Retired.** Switched off by a person, or automatically when corrections against it pass a limit. Retired items are kept for the record.

The numbers that move an item between states are settings, not constants, so the team can tune them on the test set.

### Scope

An item starts at the narrowest scope: one issuer and one layout version. Widening it (all layouts of that bank, or every bank) is a person's decision, made only after a replay on the wider scope.

### Defences against bad learning

- **Replay before trust.** No item becomes trusted without being run against past approved documents in its scope.
- **One reviewer is not enough to widen.** Widening a scope or trusting a rule from a single reviewer's corrections needs a second person.
- **Known-answer documents.** A few documents with known answers are mixed into the review queue without being marked. A reviewer who "corrects" them wrongly is shown, and their recent corrections are held back.
- **Everything is visible.** A Learning page lists every item with where it came from, what it changed and how often it was used, and switches it off with one click.
- **Profile health.** Each profile tracks its corrections and check failures over time. A rise usually means the bank changed its layout; the profile is demoted to candidate and its documents go to review.

## The two agents

Verixel has exactly two agents. Both read only, have a small set of tools, stop after a fixed number of steps, and hand back a proposal that code checks and a person can see. Neither writes a value, a profile or a rule directly.

|  | New-layout investigator | Instruction interpreter |
| --- | --- | --- |
| Runs when | Step 6: no profile matches the layout | A reviewer types an instruction |
| Input | The document model, the definition, aliases and similar known profiles | The instruction, the document, its current values and the definition |
| Tools | Find text; list lines in a region; show a crop of a region; try a draft profile and see the checks' results | Preview a rule on this document; list past documents in scope; replay a rule on them |
| Output | A draft layout profile, as element IDs and regions | A structured rule, with the changes it would make |
| Step limit | 12 tool calls (a setting) | 6 tool calls (a setting) |
| Accepted when | Code applies it, the checks pass or fail visibly, and it saves as a candidate | The reviewer sees the preview and confirms |
| On failure | The document goes to review as a new layout, with the investigator's notes | The reviewer is asked to rephrase or map on the page instead |

### What the agents may not do

- Type a value into the output: values come only from element IDs that code resolves.
- Write or run code: rules are structured data from a fixed list of conditions and actions.
- Mark anything Verified: only checks do that.
- Call any tool that changes data: the tools above only read, preview or replay.

Everything else in the pipeline is a fixed sequence of steps run as background jobs. A fixed sequence is cheaper, easier to test and easier to explain than an agent, so agents are used only where the path can't be known in advance.

## Architecture and stack

Five running parts, all in containers: a web app, an API, a job worker, a Python parser service and an AI gateway, over PostgreSQL, Redis and a file bucket. The same set runs on a laptop, a preview server and later production.

| Part | Built with | Does |
| --- | --- | --- |
| Web app | Next.js, TypeScript, PDF.js for page rendering | Upload, review screen, definitions editor, Learning page, test-set dashboard |
| API | NestJS, TypeScript, Zod | Documents, definitions, statuses, corrections, learned items, export, auth |
| Job worker | NestJS with BullMQ on Redis | Runs the pipeline steps as jobs, with retries and per-step timeouts |
| Parser service | Python, FastAPI; pdfplumber, pikepdf, pypdfium2, openpyxl, xlrd, python-docx | Builds the document model; renders page images; runs OCR and layout detection adapters |
| AI gateway | A module inside the API | Every model call: prompt version, model pin, sensitive-field masking, cost and time log, retries |
| Database | PostgreSQL | Documents, values, checks, profiles, rules, audit history |
| File bucket | S3-compatible (MinIO on preview) | Originals, page images, crops, exports |

### Models and OCR

| Phase | Text and vision model | OCR and layout |
| --- | --- | --- |
| Hosted (start) | Claude Opus 5.5 through the gateway | A hosted OCR service, chosen on the test set |
| Own servers (later) | Shortlist: Qwen3-VL 30B-A3B, Mistral Small 3.2, served by vLLM | PaddleOCR and its layout models (Apache 2.0) |

Both phases sit behind the same adapter interface, so a phase switch is configuration. A model is switched only after the exact build to be deployed, quantization included, passes the test set.

### Licences to avoid

PyMuPDF and Unstract (AGPL), Marker (revenue cap), LayoutReader (non-commercial) and Sparrow's code (GPLv3 with a revenue cap) are not used. Their ideas can be learned from; their code is not copied. Each model's weights get a licence check before use.

&#91;embedded content: architecture · seven parts and two outside services\]

The worker drives every step; the parser and the gateway are the only parts that talk to outside services, so the move to own servers touches nothing else.

## Data model

Sixteen tables in four groups. Values never overwrite each other: a correction adds a new value version, so every number's history can be traced.

| Group | Table | Holds |
| --- | --- | --- |
| Definitions | `document_types` | Each definition version: pattern, fields, table, checks, hints, export |
|  | `issuers` | Banks and other issuers, with names and aliases |
| Documents | `files` | The original upload: hash, kind, storage key, password flag |
|  | `documents` | One logical document: type and version, issuer, status, matched profile |
|  | `pages` | Page number, page kind, quality score, text-layer trust, image key |
|  | `elements` | Every word, line and cell: stable ID, text, position, source (text layer, OCR engine) |
|  | `extracted_values` | Field or cell, value version, grounding element IDs, status, how it was read |
|  | `check_results` | Each check run: outcome, values covered, location, message |
| Review | `corrections` | Who changed what, from what to what, how (edit, map, words), and why |
|  | `repair_suggestions` | Suggested fixes, with accepted or dismissed |
|  | `approvals` | Who approved, when, and the versions of everything that read the document |
| Learning | `layout_profiles` | Fingerprint, regions, column map, row rules, scope, state, health counts |
|  | `rules` | Structured condition and action, source instruction, scope, state |
|  | `aliases` | Label, field, scope, state |
|  | `examples` | A crop, its right reading, scope |
|  | `model_calls` | Every AI and OCR call: purpose, model and prompt version, tokens, cost, time, result |

Settings that tune behaviour (thresholds, step limits, the trusted count, the audit sample rate) live in a versioned `settings` table, not in code.

## Where it goes wrong, and the guard for each

No design reaches zero errors. The aim is that almost every error is caught and shown, so silent errors stay near zero.

| Failure in the real world | Guard |
| --- | --- |
| Phone photos: skewed, blurred, shadowed, cut off | Quality gate scores each page; poor pages ask for a better copy before any reading |
| Text layer that lies (broken font maps, hidden or stale text) | Text against picture check on a sample; a failing page is read as an image |
| A model invents plausible rows or repeats earlier ones | Values come only from element IDs; the balance chain breaks on an invented row |
| OCR misreads a digit (8 and 3, 1 and 7) | Second reading on hard pages; the balance chain pins the row; repair suggestions |
| Tables split across pages, multi-line narrations, repeated headers | Profile row rules, tested on known-answer statements with these features |
| Debit and credit in one column with Dr/Cr, or signs, or brackets | The `money` type parses each convention; the profile records which one the layout uses |
| A bank changes its layout | Fingerprint mismatch sends it to the investigator; profile health demotes a drifting profile |
| Statements with no running balance | Values are capped at Needs a look; totals and cross-statement checks still run |
| Password-protected, edited or scanned-then-printed PDFs | Intake asks for the password; tampering signs are noted, not judged |
| A wrong correction teaches a wrong rule | Narrow scope, replay before trust, a second person to widen, known-answer audits |
| A model or prompt update quietly changes results | Pinned versions; every change passes the test set before it ships |
| A document type the system doesn't know | Declined with a reason, never forced into the nearest type |
| Sensitive data sent to a hosted model | Masking in the gateway; code-only reading for known layouts sends nothing |

### What no design can guarantee

- **Values no check covers.** A narration or an address can be wrong and look fine. They are shown as Cannot be checked, and audit sampling measures their error rate.
- **Two errors that cancel.** A misread debit and a misread balance on the same row can agree. Independent second readings make this rare, not impossible.
- **A first layout with no balance column.** Until a person approves one document, nothing on it can be Verified.
- **Pages humans can't read either.** These are declined, not guessed.

## Measuring

The test set decides everything: whether a phase is done, whether a model or prompt may change, whether a learned item may be trusted.

### The test set

- **Size to start:** 100 statements from at least 15 banks, public and private, across PDF with text, scanned PDF, phone photo, Excel and Google Sheet. Grows to 300 by phase 6.
- **Known answers:** each statement is extracted by hand once and checked by a second person. This is the slowest and most valuable work in the project.
- **Held out:** a fifth of the set is never used to tune profiles or prompts, only to measure.
- **Hard cases on purpose:** split tables, no balance column, Dr/Cr in one column, multi-line narrations, Hindi words in narrations, poor scans.

### The numbers

| Measure | What it counts | Target by phase 6 |
| --- | --- | --- |
| Silent error rate | Values marked Verified that are wrong | Under 1 in 10,000 values |
| Caught error share | Wrong values flagged as anything but Verified | Over 99% |
| Row recall | Real transactions found | Over 99.5% |
| Field accuracy | Values right before any correction | Over 98% on text PDFs; over 95% on scans |
| Straight-through share | Documents approved with no change | Rises per layout as it is seen more |
| Corrections per document | Edits a reviewer makes | Falls per layout over time |
| Review time | Minutes per document in review | Under 3 for a known layout |
| Cost per document | AI and OCR spend | Near zero on a trusted layout |
| Time per document | Upload to ready for review | Under 1 minute for 10 pages |

The targets are starting guesses to be reset after phase 2 with real numbers. A test-set dashboard shows every measure per run, per bank and per file kind, so a change that helps one bank and hurts another is seen.

## Build order

Seven phases. Each ends in something usable on the preview site and an exit test measured on the test set. A phase starts only when the one before it passes.

| Phase | Builds | Exit test |
| --- | --- | --- |
| 0. Foundations | Repository, Docker Compose, preview deploy, sign-in, upload and storage; the first 30 known-answer statements; the scorer that compares output with known answers | A file uploaded on preview is stored and listed; the scorer runs on the test set |
| 1. Code reads text files | Parser service; document model with element IDs; `money` and `date` types; the definition engine with `bank_statement` v1; ledger checks; hand-written profiles for 3 banks | Those 3 banks' text PDFs and Excel files at 99% field accuracy; every deliberately injected error is caught |
| 2. Review | Two-pane review, statuses with icons, edit and map corrections, approval, Excel and CSV export | A reviewer clears a flagged statement in under 5 minutes; every correction is recorded |
| 3. AI on new layouts | AI gateway; the new-layout investigator; extract by reference; candidate profiles; the learning lifecycle with replay | A new bank's layout gets a working candidate profile with no developer; its second statement needs no AI call |
| 4. Scans and photos | Quality gate; layout detection and crops; hosted OCR; second reading; text against picture; repair suggestions | Scanned statements at 95% field accuracy, with 99% of wrong values caught |
| 5. Words and safety | Instruction interpreter; rules; known-answer audits; profile health; cross-statement checks; masking | 10 typical instructions become correct rules; a planted bad correction is stopped before it is trusted |
| 6. Second type and own servers | A `fields` type such as a GST invoice, added by definition only; PaddleOCR and an own-server model behind the adapters | The new type passes its known answers with no engine change; the own-server build's results are measured against hosted |

## Preview deployment and testing

The preview site is one Linux server running the whole stack with Docker Compose, behind HTTPS, open only to invited testers. Production later uses the same containers.

### The preview server

- **Containers:** web, api, worker, parser, PostgreSQL, Redis, MinIO and a reverse proxy (Caddy) that handles HTTPS certificates.
- **Size:** no GPU is needed while models are hosted. Start with 4 to 8 CPU cores and 16 GB of memory, and resize after measuring OCR and parsing load.
- **Deploys:** a push to the main branch builds the images and deploys to preview. A failed health check keeps the previous version running.
- **Secrets:** AI and OCR keys live in an environment file on the server, never in the repository; the repository holds an example file with placeholders.
- **Backups:** a nightly database dump and bucket copy, with a restore tried once before testers arrive.
- **Cost guard:** the AI gateway enforces a daily spending cap and logs every call, so a loop can't run up a bill.

### Data on preview

- Only statements the team owns or has written consent to use. Real statements are never shared outside the team.
- A set of masked or made-up statements for demos and external testers.
- Uploaded files are deleted automatically after a set number of days (a setting), apart from the test set.
- Sensitive fields are masked in logs, and masked before hosted AI calls where the call doesn't need them.

### Testing

| Level | What it covers | When it runs |
| --- | --- | --- |
| Unit tests | Types (money in every Indian format, dates), checks, rule evaluation, fingerprinting | Every push |
| Golden tests | Document model and extraction output for fixed sample files, compared with saved output | Every push |
| Test-set run | The full known-answer set, scored with the measures above | On demand and nightly; it costs money, so not on every push |
| End-to-end smoke | Upload, review, correct, approve and export in a browser | Every deploy to preview |
| Tester feedback | A "report a problem" button on the review screen that attaches the document and page | Always on, on preview |

### Own-server phase

Own-server models run on a separate GPU server, sized once the model is chosen on the test set. The parser service and gateway call it through the same adapters, so preview can switch between hosted and own-server models with a setting, which makes side-by-side comparison easy.

## Risks and open questions

| Risk | Effect | Response |
| --- | --- | --- |
| Too few real statements to test with | Targets can't be measured; profiles overfit | Collect from the team first; consented contributors; made-up statements for edge cases only |
| Building known answers is slow | Phase 0 drags | Start with 30; grow the set each phase; review screen output becomes known answers once double-checked |
| Scans stay poor however good the pipeline | Review load stays high | Ask for better copies early; prefer net-banking PDFs and Excel downloads where possible |
| The generic engine is designed too early | Abstractions that fit statements badly | Build `ledger` fully first; extract the pattern layer only when the second type arrives |
| Own-server models trail hosted ones | The data-on-own-servers goal costs accuracy | Code reading for known layouts limits model use; measure the gap before switching |
| Hosted AI terms and data rules | Customer data can't leave the servers | Masking now; own-server path planned from the start |
| A tiny team spreads thin | Nothing finishes | One phase at a time, each with an exit test |

### Needed from the team

- [ ] Statements for the test set: which banks, how many, with consent
- [ ] Two people to build and double-check known answers
- [ ] The product repository and the preview server
- [ ] Hosted AI and OCR accounts, and a monthly spending limit
- [ ] A decision on masking names and account numbers before hosted calls

## What other projects taught, and sources

| Project | Taken | Left |
| --- | --- | --- |
| [Agentic-Document-Extraction](https://github.com/AyeshaAmjad0828/Agentic-Document-Extraction) | Tuning prompts offline against approved documents | Letting the model read every value; scoring by model judgement |
| [Document AI: from OCR to agentic extraction](https://github.com/Ahmed-El-Zainy/Document-AI-From-OCR-to-Agentic-Doc-Extraction) | Extract by reference; layout detection before OCR; crops for the vision model | Its course-level glue code |
| [LayoutReader](https://github.com/microsoft/unilm/tree/master/layoutreader) | The idea of learned reading order | The model: non-commercial licence and a 510-box limit |
| [Sparrow](https://github.com/katanaml/sparrow) | A shortlist of own-server vision models; per-field hints as data; detect the table, then crop; "null if not visible"; page-type detection; per-call usage logs | GPLv3 code; checks that test JSON shape only; model-reported confidence; fuzzy column matching |

Sparrow's own README shows why checks matter. Its bank-statement example is marked valid, yet its last three rows break the balance chain: after 23,096.13 a 25.00 deposit shows 23,552.15, where the chain needs 23,121.13. A schema check passes this; the balance chain catches it at once.

### Sources

- [Research report: Build the verifier, rent the parser](https://claude.ai/artifact/DYMyYX2vnUmUc9PJC24Bdq)
- [Build plan v1](https://claude.ai/artifact/XUxjq9bHQ86LfduT3a2xWr), which this plan replaces
- The repositories in the table above, read in December 2026
