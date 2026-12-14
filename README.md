# Verixel

A generic document extractor: it turns a PDF, image, Excel, Google Sheet or Word file into a structure
the team has defined for that document type, proves each value where it can, and shows a person only
what it cannot prove. Indian bank statements are the first document type.

**AI finds and explains; code reads, checks and decides.**

- Plan: [docs/build-plan-v2.md](docs/build-plan-v2.md)
- Phases and progress: [docs/PHASES.md](docs/PHASES.md)

## Layout

| Path | What |
| --- | --- |
| `packages/core` | `money`/`date`/`ifsc` types, `defineDocumentType()`, check runner, ledger checks, statuses, scorer |
| `apps/api` | NestJS API (files today; documents, review, learning, export to come) |
| `apps/worker` | BullMQ worker for the eleven pipeline steps |
| `apps/web` | Next.js web app |
| `services/parser` | Python FastAPI parser: document model with stable element IDs |
| `db/migrations` | PostgreSQL schema |
| `testset` | Known answers and the scorer's inputs (real statement files are git-ignored) |
| `profiles` | Hand-written layout profiles (data), synced into the database by the worker |
| `scripts` | `e2e-smoke.mjs`: end-to-end smoke test |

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

Parser service:

```sh
cd services/parser
python -m venv .venv && .venv/Scripts/pip install -e ".[dev]"   # bin/ on Linux/macOS
.venv/Scripts/uvicorn verixel_parser.app:app --port 8000
```

## Test

```sh
pnpm --filter @verixel/core test     # types, checks, statuses, scorer
pnpm synth                           # write made-up statements and the synthetic profile
pnpm testset:run                     # read testset/files through the parser + code reader (parser must be running)
pnpm score                           # score testset/outputs against known answers
pnpm smoke                           # end to end: API + worker + parser + Postgres/Redis/S3
cd services/parser && .venv/Scripts/pytest -q
```
