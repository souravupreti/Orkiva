# Orkiva

**Orkiva** is an AI-powered, multi-tenant workflow automation platform for small businesses. It pairs a visual **React Flow** builder with an Express microservices backend, **PostgreSQL + Prisma 7**, **Redis + BullMQ** background execution, an **AES-256-GCM encrypted credentials vault**, and **Groq / OpenAI / Gemini** LLM integrations.

---

## Architecture

```mermaid
flowchart LR
    Web["apps/web<br/>React 19 + Vite + React Flow<br/>(:5173)"] --> GW["services/api-gateway<br/>Helmet · CORS · Rate Limit · x-request-id<br/>(:3000)"]
    GW -->|/api/auth/*<br/>/api/organizations/*| Auth["services/auth-service<br/>Argon2 · JWT + Refresh Rotation · RBAC<br/>(:3001)"]
    GW -->|/api/workflows/*<br/>/api/executions/*<br/>/api/webhooks/*<br/>/api/credentials/*<br/>/api/nodes| WF["services/workflow-service<br/>CRUD · DAG · Vault · Telemetry · Versions<br/>(:3002)"]
    Auth --> PG[("PostgreSQL 17<br/>orkiva_db (:5433)")]
    WF --> PG
    WF --> Redis[("Redis 7<br/>BullMQ · Schedules · Idempotency<br/>(:6380)")]
    Worker["workflow-worker<br/>start-worker.js"] <--> Redis
    Worker --> PG
    Worker --> LLM["LLM Providers<br/>Groq · OpenAI · Gemini · Mock"]
    Worker --> SMTP["Nodemailer SMTP / Mock"]
    Worker --> HTTP["External HTTP Targets<br/>(SSRF-guarded)"]
```

### Workspaces
- **`apps/web`** — React 19 + Vite 6 + React Router 7 + `@xyflow/react` visual builder & dashboard.
- **`services/api-gateway`** — Central reverse proxy (`:3000`) with Helmet, allowlisted CORS, tiered rate limiting, untrusted header stripping, and `x-request-id` propagation.
- **`services/auth-service`** — Registration/login (Argon2id), short-lived HS256 JWT access tokens + SHA-256 hashed rotating refresh tokens (with family reuse detection and `HttpOnly` cookies), organization CRUD, membership, and RBAC (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).
- **`services/workflow-service`** — Workflow CRUD, immutable versioning & rollback, AI workflow generator, encrypted credential vault, webhook trigger with idempotency keys, BullMQ producer/worker, cron scheduler sync, step-level logs, telemetry, and execution replay.
- **`packages/database`** — Single source of truth for Prisma 7.10.1 schema, migrations, and shared `PrismaPg` client (`@orkiva/database`).
- **`packages/shared-contracts`** — Shared Zod schemas (`workflowSchema`, `conditionGroupSchemaRoot`) and Kahn's DAG cycle detector (`getExecutionOrder`).

---

## Key Features

- **Multi-Tenant RBAC & Auth Hardening:** Strict organization isolation (`x-organization-id`, `404` on cross-org lookups), `OWNER`/`ADMIN`/`MEMBER`/`VIEWER` enforcement, `SELECT ... FOR UPDATE` last-`OWNER` protection, memory-only frontend access tokens bootstrapped from `HttpOnly` refresh cookies.
- **AES-256-GCM Credential Vault:** Encrypts third-party secrets with unique 12-byte IVs and 16-byte auth tags (`keyVersion: 1`). APIs return metadata only; decryption happens strictly server-side during execution.
- **9 Built-In Nodes:**
  - Triggers: `trigger.manual`, `trigger.webhook`, `trigger.schedule` (cron + IANA timezone via BullMQ Job Schedulers with overlap guard)
  - Actions: `action.log`, `action.http_request` (SSRF-guarded), `action.send_email` (`mock` default or vault-backed **Nodemailer SMTP**), `action.llm` (`mock`, `groq`, `openai`, `gemini`)
  - Flow / Logic: `condition.if` (nested `AND`/`OR` rules), `logic.merge` (`wait_all` / `first_completed`)
- **Parallel DAG Execution:** Bounded concurrent scheduler (`maxConcurrency = 5` default) with `Promise.race` dispatch, `Promise.allSettled` sibling draining on failure/cancel, per-node retries/timeouts, conditional branch skip propagation, and race-free DB step tracking (`Map` keyed by `${nodeId}:${attempt}`).
- **AI Workflow Generator (`POST /api/workflows/generate`):** Uses Groq (`qwen/qwen3.8-27b` default), OpenAI, Gemini, or `mock` with a dynamically grounded system prompt from the node registry, strict Zod + DAG + node-config validation, **1 bounded repair retry** (`422` if still invalid), and draft-only preview before saving.
- **Execution Telemetry & Replay:** Aggregates `promptTokens`, `completionTokens`, `totalTokens`, `estimatedCostUsd`, and `llmStepCount` across successful `action.llm` steps; one-click `POST /api/executions/:id/replay` re-enqueues a new execution from the stored trigger payload.
- **Webhook Idempotency Keys:** Optional `Idempotency-Key` / `X-Idempotency-Key` (max `128` chars), SHA-256 hashed and workflow-scoped in Redis (`SET ... NX EX`, default 24h TTL), `409 Conflict` race guard on concurrent `IN_PROGRESS` deliveries, rollback on enqueue failure, `200` with `deduplicated: true` on repeats.
- **Immutable Workflow Versioning & Rollback:** `WorkflowVersion` snapshots created automatically on workflow create (`v1`) and canonical-JSON definition changes (skipping metadata-only edits). `GET /api/workflows/:id/versions` lists versions descending; `POST /api/workflows/:id/versions/:versionId/rollback` restores an old snapshot and appends a new version (`vN+1`).
- **Observability & Health Checks:** Structured JSON logging via **Pino** with secret redaction and `x-request-id` tracing. All 3 backend services expose `/health` (liveness) and `/ready` (dependency checks with timeouts).

---

## Local Setup

### Prerequisites
- **Node.js** 20+ (developed on Node 24)
- **Docker** (for PostgreSQL 17 & Redis 7)

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
Copy `.env.example` to `.env` and fill in required values:
```bash
cp .env.example .env
```
Generate strong local keys:
```bash
# JWT_SECRET (min 32 chars)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# CREDENTIALS_ENCRYPTION_KEY (exact 64-char hex / 32 bytes)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. Start PostgreSQL & Redis
```bash
docker compose up -d
docker compose ps
```
Default local ports:
- PostgreSQL: `127.0.0.1:5433`
- Redis (AOF enabled): `127.0.0.1:6380`

### 4. Apply Prisma Migrations & Generate Client
```bash
npm exec --workspace=@orkiva/database -- prisma migrate deploy
npm exec --workspace=@orkiva/database -- prisma generate
npm run seed:connectors   # Optional: idempotently seed Google Sheets – Get Rows
```

#### Testing the Google Sheets Connector
1. In **Credentials**, save either an OAuth2 token (`{ "accessToken": "<token>" }`) or an API key (`{ "apiKey": "<key>" }`, for read-only link-shared sheets).
2. Use the **`google-sheets-get-rows`** connector (`trigger.schedule` at `0 9 * * *` `Asia/Kolkata` → `action.connector` → `logic.loop` → `action.send_email`).
3. *Note:* Private SharePoint/OneDrive URLs must be exported or migrated to Google Sheets before connecting.

### 5. Run Services (5 terminals)
```bash
npm run dev:auth       # auth-service     -> http://localhost:3001
npm run dev:workflow   # workflow-service -> http://localhost:3002
npm run dev:worker     # BullMQ worker    -> queue: workflow-execution
npm run dev:gateway    # api-gateway      -> http://localhost:3000
npm run dev:web        # apps/web (Vite)  -> http://localhost:5173
```

Open **http://localhost:5173**, register an account, create an organization, add credentials (e.g., Groq or SMTP) under **Credentials**, and build or AI-generate workflows.

---

## Health & Readiness Endpoints

| Service | Liveness | Readiness | Dependencies Checked |
| --- | --- | --- | --- |
| `api-gateway` (`:3000`) | `GET /health` | `GET /ready` | `auth-service /ready`, `workflow-service /ready`, PostgreSQL |
| `auth-service` (`:3001`) | `GET /health` | `GET /ready` | PostgreSQL |
| `workflow-service` (`:3002`) | `GET /health` | `GET /ready` | PostgreSQL, Redis (`PING`) |

---

## Environment Variables

See [`.env.example`](.env.example) for the complete template (all placeholders, no real secrets).

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode |
| `LOG_LEVEL` | `info` | Pino log level |
| `PORT` / `SERVICE_NAME` | `3000` / `api-gateway` | Gateway port & log service name |
| `AUTH_PORT` / `WORKFLOW_PORT` | `3001` / `3002` | Internal service ports |
| `AUTH_SERVICE_URL` / `WORKFLOW_SERVICE_URL` | `http://127.0.0.1:3001` / `:3002` | Gateway upstream URLs |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:5173` | Comma-separated allowlist (strict in prod) |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Rate-limit window (ms) |
| `RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_MAX` / `WEBHOOK_RATE_LIMIT_MAX` | `100` / `10` / `60` | Per-window limits |
| `DATABASE_URL` | *(required)* | PostgreSQL connection string (port `5433` locally) |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | *(docker-compose)* | Local Postgres container init |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6380` | Redis connection for BullMQ & idempotency |
| `JWT_SECRET` | *(required, >= 32 chars)* | HS256 signing secret |
| `JWT_EXPIRES_IN` | `15m` | Access token TTL |
| `REFRESH_TOKEN_EXPIRES_IN_DAYS` | `7` | Refresh token TTL (1–90 days) |
| `CREDENTIALS_ENCRYPTION_KEY` | *(required, 64-char hex or 32-byte base64)* | AES-256-GCM vault master key |
| `WORKER_CONCURRENCY` | `1` | BullMQ worker concurrency (1–50) |
| `WEBHOOK_IDEMPOTENCY_TTL_SECONDS` | `86400` | Redis TTL for webhook idempotency keys |
| `ALLOW_PRIVATE_WEBHOOK_TARGETS` | `false` | Allow loopback/private IPs in `http_request` for local testing |
| `EMAIL_FROM` | `noreply@orkiva.local` | Fallback sender address |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` | *(optional / unused)* | Legacy env placeholders; SMTP credentials are stored in the encrypted vault |
| `VITE_API_BASE_URL` | `http://localhost:3000/api` | Frontend API gateway base URL |

---

## Testing & Verification

Build the frontend and run the full `node:test` pyramid:

```bash
npm run build:web         # Production build for apps/web
npm test                  # Unit tests (shared-contracts + workflow-service engine)
npm run test:integration  # Integration tests (PostgreSQL + Redis + BullMQ)
npm run test:e2e          # End-to-end tests through API Gateway (:3000)
```

> **Note:** `test:integration` and `test:e2e` require PostgreSQL (`5433`) and Redis (`6380`) running, and expect ports `3000`/`3001`/`3002` free with no competing `start-worker.js` process listening on the `workflow-execution` queue. All integration and E2E suites clean up their temporary records and assert exact pre/post database count restoration.
