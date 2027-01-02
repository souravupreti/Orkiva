# Orkiva

**Orkiva** is a multi-tenant, AI-powered workflow automation platform. It pairs a public landing page (`/`) and visual **React Flow** builder with Express microservices, **PostgreSQL + Prisma 7**, **Redis + BullMQ** background workers, and an **AES-256-GCM encrypted Credentials Vault**.

---

## Overview

```mermaid
flowchart LR
    Web["apps/web<br/>React 19 + Vite + React Flow (:5173)"] --> GW["services/api-gateway (:3000)"]
    GW --> Auth["services/auth-service (:3001)"]
    GW --> WF["services/workflow-service (:3002)"]
    Auth --> PG[("PostgreSQL 17 (:5433)")]
    WF --> PG
    WF --> Redis[("Redis 7 · BullMQ (:6380)")]
    Worker["workflow-worker<br/>start-worker.js"] <--> Redis
    Worker --> PG
    Worker --> Ext["REST / Webhooks / LLM / SMTP"]
```

- **`apps/web`** — Public landing page (`/`), auth pages, workspace dashboard (`/workflows`), visual builder (`/workflows/:id`), **Connectors Registry** (`/admin/connectors`), **Credentials Vault** (`/credentials`), and execution history (`/executions`).
- **`services/api-gateway`** — Reverse proxy (`:3000`) with Helmet, CORS allowlist, tiered rate limiting, and `x-request-id` tracing.
- **`services/auth-service`** — Argon2id auth, HS256 JWT + rotating `HttpOnly` refresh cookies, organizations, and RBAC (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).
- **`services/workflow-service`** — Workflow CRUD & versioning, AI generator, encrypted Vault, connector registry, dry-run preview (`POST /connectors/dry-run`), webhooks with idempotency keys, and BullMQ worker (`src/start-worker.js`).
- **`packages/database`** — Prisma 7 schema, migrations, and shared `@orkiva/database` client.
- **`packages/shared-contracts`** — Shared Zod schemas (`workflowSchema`, `connectorBlueprintSchema`, `loopNodeConfigSchema`) and DAG validator (`getExecutionOrder`).

---

## Key Features

- **Multi-Org Workspace & RBAC:** Every workflow, credential, connector run, and execution is isolated by `x-organization-id` (for example, switching to `whatsapp (OWNER)` scopes Vault keys and history to that org). Roles: `OWNER`, `ADMIN`, `MEMBER`, `VIEWER`.
- **Encrypted Credentials Vault (`/credentials`):** Secrets are encrypted with **AES-256-GCM** (unique IV + auth tag). APIs return metadata only; decryption happens strictly server-side at execution or dry-run time.
- **Connectors Registry & Templates (`/admin/connectors`):** Start from built-in templates (**Telegram**, **WhatsApp Cloud API**, **Discord Webhook**, **Slack Webhook**, **Generic REST API**) with inline setup guides, Vault key hints, org-scoped quick-create Vault shortcut, **Copy Template JSON**, and **Validate URL** (blocks Markdown link syntax, unmatched braces, and internal/metadata hosts).
- **Visual React Flow Builder (`/workflows/:id`):** 11 built-in nodes (`trigger.manual`, `trigger.webhook`, `trigger.schedule`, `action.log`, `action.http_request`, `action.send_email`, `action.llm`, `action.connector`, `condition.if`, `logic.merge`, `logic.loop`), Simple + Developer modes, context-aware variable chips, left-to-right auto-layout, and AI workflow generation/refinement.
- **Zero-Side-Effect Dry-Run Preview:** `POST /connectors/dry-run` (proxied at `/api/connectors/dry-run`) renders the interpolated method, URL, headers, and encoded body with all secrets masked as `[REDACTED]`—without sending any outbound HTTP request.
- **Executions & History (`/executions`):** Grouped loop timelines, per-step durations/status, retry attempts, one-click replay (`POST /api/executions/:id/replay`), LLM token/cost telemetry, and redacted error snippets.

---

## Recent Integrations & Fixes

- **Telegram (`telegram-send-message`) & `{{vault.*}}` Interpolation:** Fixed `connector.node.js` so `loadVaultCredential` loads decrypted Vault data whenever `credentialId` and `organizationId` are present—even when `authType` is `"none"`—exposing `{{vault.token}}` (and normalizing `http_bearer` → `bearer`) across URL, query, headers, and body templates.
- **Twilio WhatsApp (`twilio-whatsapp-send`) 401 & Form-Encoding Fix:**
  - Added `applyBasicAuthIfTwilio` in `services/workflow-service/src/nodes/connector.node.js`: when `slug === "twilio-whatsapp-send"` **or** the decrypted Vault secret contains both `accountSid` and `authToken` (and no explicit `Authorization` header is set), it injects `Authorization: Basic <base64(accountSid:authToken)>`.
  - Added `serializeRequestBody` in `services/workflow-service/src/nodes/connector.node.js`: when `Content-Type` is `application/x-www-form-urlencoded`, object bodies (`From`, `To`, `Body`) are encoded with `new URLSearchParams(...)` instead of `JSON.stringify(...)`.
- **Discord Webhook Verification:** Added the `discord-send-message` template using Vault-stored `webhookId` and `token` (`https://discord.com/api/webhooks/{{vault.webhookId}}/{{vault.token}}`), verified with dry-run secret redaction (both segments masked as `[REDACTED]`).
- **Frontend Redesign & Public Landing Page:** Added a public `/` landing page (`apps/web/src/pages/LandingPage.jsx`) with sticky navbar, live pipeline preview, integrations showcase, feature bento grid, and 3-step guide, while preserving deep links and authenticated workspace routes (`/workflows`, `/dashboard` alias).

---

## Quick Setup (Twilio WhatsApp Sandbox)

1. **Join the Twilio Sandbox:** From your WhatsApp client, send `join <code-word>` (shown in your Twilio Console under *Messaging → Try it out → Send a WhatsApp message*) to Twilio's shared sandbox number (`+14155238886`).
2. **Store Credentials in Vault (`/credentials`):** Select your target org (e.g. `whatsapp (OWNER)`) and create a credential with JSON keys:
   ```json
   {
     "accountSid": "<YOUR_TWILIO_ACCOUNT_SID>",
     "authToken": "<YOUR_TWILIO_AUTH_TOKEN>"
   }
   ```
3. **Configure Connector (`twilio-whatsapp-send`):**
   - `authType`: `"none"` (Basic Auth is injected automatically by `connector.node.js`)
   - `method`: `"POST"`
   - `url`: `https://api.twilio.com/2010-04-01/Accounts/{{vault.accountSid}}/Messages.json`
   - `headers`: `{ "Content-Type": "application/x-www-form-urlencoded" }`
   - `bodyTemplate`: `{ "From": "{{config.From}}", "To": "{{config.To}}", "Body": "{{config.Body}}" }`
   - Step values: `From` = `whatsapp:+14155238886`, `To` = `whatsapp:+<RECIPIENT_E164>`, `Body` = your message or `{{item.content}}`.
4. **Verify & Run:** Click **Test Connection / Dry Run** inside the step inspector to confirm the form-encoded body and `[REDACTED]` URL/headers before clicking **Run Now**.
5. **Token Rotation Note:** If any Twilio `authToken`, Telegram bot token, Discord webhook URL, or API key was ever pasted into logs, chat, screenshots, or git, rotate/revoke it immediately in the provider console and update the encrypted entry in **Credentials Vault**.

---

## Security & Redaction

- **Connector Runner (`services/workflow-service/src/nodes/connector.node.js`):** `scrubVaultSecrets` masks raw and URL-encoded Vault values, base64 Basic credentials, and keys matching `authorization`, `proxy-authorization`, `accountsid`, `account_sid`, `authtoken`, and `auth_token` as `[REDACTED]` across dry-run previews, HTTP error snippets, caught errors, and returned outputs.
- **Execution Step Logs (`services/workflow-service/src/engine/workflow-executor.js`):** `sanitizeForStepLog` redacts `SENSITIVE_LOG_KEYS` including `authorization`, `accountsid`, `account_sid`, `authtoken`, `auth_token`, `token`, `apikey`, `secret`, and `password`.
- **Structured Logging (`services/workflow-service/src/config/logger.js`):** Pino `REDACT_PATHS` censors `Authorization`, `authorization`, `accountSid`, `account_sid`, `authToken`, `token`, `apiKey`, `accessToken`, `refreshToken`, `password`, and related keys.
- **SSRF & URL Validation:** `assertSafeHttpUrl` and `validateConnectorUrlDraft` block metadata IPs, loopback/private hosts (unless `ALLOW_PRIVATE_WEBHOOK_TARGETS=true` locally), non-HTTP schemes, and Markdown link syntax.

---

## Planned: TallyPrime Bridge

Future accounting automation will connect Orkiva to **TallyPrime** via a **local or tunneled bridge agent** running alongside TallyPrime on the business network:

- **Architecture:** Orkiva cloud/worker → authenticated outbound-initiated tunnel or polling bridge (TLS + scoped org token) → local TallyPrime HTTP XML interface (`127.0.0.1:9000`).
- **Security Rule:** **Never expose TallyPrime port `9000` directly to the public internet.** All credentials stay in Orkiva's encrypted Vault, and the bridge only executes allowlisted XML read/write commands for its bound organization.

---

## Repo Commands & Environment

### Verified Scripts (`package.json`)
```bash
# Install & local infrastructure
npm install
docker compose up -d
npm exec --workspace=@orkiva/database -- prisma migrate deploy
npm exec --workspace=@orkiva/database -- prisma generate
npm run seed:connectors   # Optional: idempotently seed google-sheets-get-rows

# Run services (separate terminals)
npm run dev:auth          # auth-service     -> http://localhost:3001
npm run dev:workflow      # workflow-service -> http://localhost:3002 (node --watch)
npm run dev:worker        # BullMQ worker    -> node services/workflow-service/src/start-worker.js
npm run dev:gateway       # api-gateway      -> http://localhost:3000
npm run dev:web           # apps/web (Vite)  -> http://localhost:5173

# Build & tests
npm run build:web
npm test                                                  # All workspace unit tests
npm run test:unit --workspace=@orkiva/workflow-service    # Engine & connector unit tests
npm run test:unit --workspace=@orkiva/shared-contracts    # Zod schema & DAG unit tests
npm run test:integration                                  # Requires Postgres (5433) + Redis (6380)
npm run test:e2e                                          # Requires free ports 3000/3001/3002
```

> **Tip:** `dev:worker` runs `node services/workflow-service/src/start-worker.js` without `--watch`. Restart the worker process after editing node runners such as `connector.node.js`.

### Environment Keys (`.env.example`)
Copy `.env.example` to `.env` and set placeholders locally (never commit `.env`):

| Group | Keys |
| --- | --- |
| **Runtime & Ports** | `NODE_ENV`, `LOG_LEVEL`, `PORT`, `SERVICE_NAME`, `AUTH_PORT`, `WORKFLOW_PORT`, `AUTH_SERVICE_URL`, `WORKFLOW_SERVICE_URL` |
| **Gateway & CORS** | `CORS_ORIGINS`, `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`, `WEBHOOK_RATE_LIMIT_MAX` |
| **Frontend** | `VITE_API_BASE_URL` |
| **Engine & Vault** | `CREDENTIALS_ENCRYPTION_KEY`, `WORKER_CONCURRENCY`, `WEBHOOK_IDEMPOTENCY_TTL_SECONDS`, `ALLOW_PRIVATE_WEBHOOK_TARGETS` |
| **Auth / JWT** | `JWT_SECRET`, `JWT_EXPIRES_IN`, `REFRESH_TOKEN_EXPIRES_IN_DAYS` |
| **PostgreSQL & Redis** | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`, `REDIS_HOST`, `REDIS_PORT` |
| **Email Defaults** | `EMAIL_FROM`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` *(Vault SMTP credentials recommended for `action.send_email`)* |

Generate random local values for `JWT_SECRET` and `CREDENTIALS_ENCRYPTION_KEY`:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Health & Readiness
- `api-gateway` (`:3000`): `GET /health`, `GET /ready`
- `auth-service` (`:3001`): `GET /health`, `GET /ready`
- `workflow-service` (`:3002`): `GET /health`, `GET /ready`
