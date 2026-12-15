# Verixel

A generic document extractor: it turns a PDF, image, Excel, Google Sheet or Word file into a structure
the team has defined for that document type, proves each value where it can, and shows a person only
what it cannot prove. Indian bank statements are the first document type; GST invoices the second,
added as a definition only (`packages/core/src/definitions/`).

**AI finds and explains; code reads, checks and decides.**

- Plan: [docs/build-plan-v2.md](docs/build-plan-v2.md)
- Phases and progress: [docs/PHASES.md](docs/PHASES.md)

## Layout

| Path | What |
| --- | --- |
| `packages/core` | `money`/`date`/`ifsc` types, `defineDocumentType()`, layout profiles and the code reader, check runner, ledger checks, statuses, scorer |
| `packages/ai` | AI gateway (model pin, masking, cost log, spend cap), the new-layout investigator and the instruction interpreter |
| `apps/api` | NestJS API: sign-in, files, documents, review, corrections, approval, export, learning |
| `apps/worker` | BullMQ worker for the eleven pipeline steps |
| `apps/web` | Next.js web app |
| `services/parser` | Python FastAPI parser: document model with stable element IDs |
| `db/migrations` | PostgreSQL schema |
| `testset` | Known answers and the scorer's inputs (real statement files are git-ignored) |
| `profiles` | Hand-written layout profiles (data), synced into the database by the worker |
| `scripts` | `e2e-smoke.mjs`: end-to-end smoke test |
| `e2e` | Browser smoke test (Playwright): sign in by invite, upload, review, correct, approve, export |

## Run it

Needs Node 24+, pnpm, Python 3.11+, Docker.

```sh
cp .env.example .env
pnpm install
docker compose up -d postgres redis s3     # infrastructure only
pnpm dev:api                               # http://localhost:4000 (applies migrations)
pnpm dev:web                               # http://localhost:3000
```

Sign in: create a one-time link, then open it in the browser.

```sh
pnpm --filter @verixel/api invite you@example.com "Your Name" admin
```

Or the whole stack in containers: `docker compose up --build`.

AI is off by default: a new layout goes to review for a person to map on the page (labels learned
from earlier layouts are filled in), and rules are built by hand in "Add a rule". To let the
investigator propose layouts and the interpreter turn a reviewer's words into a rule, set
`AI_PROVIDER` in `.env` (for the API and the worker) to one of:

- `anthropic`: Claude. Run `ant auth login`, or set `ANTHROPIC_API_KEY`. Model: the `ai.model` setting.
- `groq`: a model on Groq. Set `GROQ_API_KEY`. Model: the `ai.groq_model` setting (any Groq model with
  tool calling). Add its price to the `ai.prices` setting, e.g. `{"openai/gpt-oss-120b": [0.15, 0.6]}`
  (USD per million input and output tokens); unpriced models count at $10/$50 so the cap errs safe.
- `own_server`: a model on our own servers behind any OpenAI-compatible endpoint, such as vLLM
  (`vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser>`). Set `OWN_MODEL_URL`
  to its base URL up to `/v1` (and `OWN_MODEL_KEY` if it wants one). Model: the `ai.own_model` setting.

Upload PDFs, photos, Excel (.xlsx, .xls) and Word files, or paste the link of a Google Sheet shared as
"anyone with the link can view" (it is fetched as .xlsx; private sheets would need Google credentials).

Photos and scanned PDFs go through the quality gate (resolution, blur, contrast, skew, cut-off
edges): a poor page is declined with what is wrong. Pages that pass are read by RapidOCR, a free OCR
engine that runs on the CPU inside the parser (its models come with `pip install`; set `OCR_ENGINE=off`
to skip it, or `OCR_ENGINE=paddleocr` for PaddleOCR after `pip install paddlepaddle paddleocr`; the
worker's `ocr.engine` setting picks the engine per file). A value read once by OCR stays "Needs a look" until a second reading by a different
model agrees; that model is fetched once with `python -m verixel_parser.fetch_models` (the Docker image
does it at build time). On text PDFs, numbers in the text layer are compared with OCR of the page
picture, and a page whose text disagrees with what it shows is read from the picture instead.

Every call is logged in `model_calls` and stops at the daily cap in the `ai.daily_spend_cap_usd`
setting ($20 by default).

Parser service:

```sh
cd services/parser
python -m venv .venv && .venv/Scripts/pip install -e ".[dev]"   # bin/ on Linux/macOS
.venv/Scripts/uvicorn verixel_parser.app:app --port 8000
```

## Test

```sh
pnpm --filter @verixel/core test     # types, checks, statuses, reader, scorer
pnpm --filter @verixel/ai test       # gateway, investigator and instruction interpreter, with a scripted model (no API calls)
pnpm synth                           # write made-up statements, 20 GST invoices and their profiles
pnpm testset:run                     # read testset/files through the parser + code reader (parser must be running)
pnpm score                           # score testset/outputs against known answers
pnpm testset:run --run ocr --as-picture   # a named run, every PDF read by OCR as if scanned (--ocr ENGINE to pick one)
pnpm compare default ocr             # two runs side by side: silent errors first, then accuracy
pnpm testset:run --run ocr --only ID1,ID2  # rerun some documents of a run
pnpm smoke                           # end to end: API + worker + parser + Postgres/Redis/S3
pnpm smoke:browser                   # a reviewer's path in a real browser, against the running stack
cd services/parser && .venv/Scripts/pytest -q
```

The browser smoke needs Playwright's browser once: `npx playwright install chromium --only-shell`.
It runs against the stack already up at `WEB_URL` (default http://localhost:3000); in CI it starts
the whole stack in Docker first.

Golden tests compare the parser's document model of the sample files and core's extraction from it
with saved output. After a deliberate change, rewrite them:
`GOLDEN_UPDATE=1 pytest tests/test_golden.py` in `services/parser`, then
`pnpm --filter @verixel/core exec vitest run test/golden.test.ts -u`.

## Preview server

`deploy/README.md`: one Linux server, Docker Compose behind Caddy, deployed by CI on every push to
`main` with rollback on a failed health check, nightly backups and a restore check.
