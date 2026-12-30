# BizLedger Public Portfolio Demo Deployment Guide

This document describes the architecture, environment configuration, free-tier hosting compatibility, database migrations, cleanup strategy, cold-start behavior, and rollback procedure for the **public, interactive BizLedger portfolio demonstration** (`feat/public-demo-deployment`).

> **Scope & Safety Notice:** This configuration is strictly for a **separate, temporary synthetic-data portfolio demo** (`Bole Coffee & Provisions`). Commercial production deployments continue to use `backend/Dockerfile`, `frontend/Dockerfile`, `docker-compose.prod.yml`, and Nginx (`docs/deployment.md`) with `DEMO_MODE=false`. Never connect demo mode to a commercial database or real customer data.

---

## Architecture Decision

**Preferred Architecture:** Single HTTPS origin via [`Dockerfile.demo`](../Dockerfile.demo) (multi-stage build: React 19/Vite compiled on `node:24-alpine` → FastAPI + Uvicorn serving compiled static files, SPA history fallback, and `/api/*` from `python:3.12-slim` as non-root `UID 10001`).

- **Why single origin:** Eliminates cross-site cookie issues (`SameSite=Lax`), simplifies `CORS_ORIGINS` and `ALLOWED_HOSTS`, keeps `HttpOnly` JWT and HMAC-bound CSRF cookies first-party, and runs inside a single Render free web service container.
- **CSP separation:** `SecurityHeadersMiddleware` in `backend/app/main.py` preserves strict `default-src 'none'` on `/api/*` (and API 404 responses) while applying the exact Nginx SPA CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none';`) to HTML/static assets.
- **Zero-cost target stack:**
  - **App host:** Render Free Web Service (`render.yaml`, dynamic `$PORT`, `exec uvicorn` for clean `SIGTERM`).
  - **Database:** Neon PostgreSQL Free Tier (dedicated `bizledger_demo` database, TLS `sslmode=require`, small explicit SQLAlchemy pool `DB_POOL_SIZE=3`, `DB_MAX_OVERFLOW=2`, `DB_POOL_RECYCLE_SECONDS=300`, `pool_pre_ping=True`).
  - **Rate limiter:** Upstash Redis Free Tier (`rediss://` TLS, existing HMAC-SHA256 sliding-window Lua scripts — no raw IPs stored in Redis keys).

---

## Isolation, Expiration & Cleanup Design

- **Disabled by default:** `DEMO_MODE=false`, `SERVE_SPA=false`. Client query parameters cannot enable demo mode.
- **When `DEMO_MODE=true`:**
  - `POST /api/auth/register` returns `403` (`DEMO_REGISTRATION_DISABLED`).
  - `POST /api/auth/login` returns `403` (`DEMO_LOGIN_DISABLED`) so visitors cannot log into non-demo accounts.
  - Each visitor receives a **dedicated isolated temporary `User` row** (`is_demo = TRUE`, `demo_expires_at = now() + DEMO_SESSION_EXPIRE_MINUTES`, unroutable `demo-<uuid>@demo.invalid` email, random per-workspace Argon2 password hash that is never exposed).
  - Existing owner-based authorization, `HttpOnly` JWT, HMAC-bound CSRF, and row-level locking apply identically to ordinary accounts.
  - Concurrent launch requests sharing an `Idempotency-Key` UUID are deduplicated only when bound to the caller's server-issued `HttpOnly` `demo_init_nonce` cookie (`path=/api/demo`, HMAC-SHA256 stored in PostgreSQL partial unique index `uq_users_demo_init_key`). An initialization identifier alone never grants access to another visitor's workspace.
  - Redis sliding-window rate limiting caps demo workspace creation per client IP (`DEMO_CREATE_IP_LIMIT` / `DEMO_CREATE_IP_WINDOW_SECONDS`).
- **Expiration & cleanup (no paid worker required):**
  - Expired demo tokens are rejected fail-closed by `get_current_user` with `401 DEMO_SESSION_EXPIRED` and auth cookies cleared.
  - Physical database deletion does **not** necessarily occur at the exact instant access expires. `cleanup_expired_demo_workspaces()` deletes up to `DEMO_CLEANUP_BATCH_SIZE` expired rows strictly matching `is_demo IS TRUE AND demo_expires_at <= now()` using `FOR UPDATE SKIP LOCKED` in FK-safe child-to-parent order (`credit_idempotency_keys` → `credit_repayments` → `credit_sales` → `customers` → `transaction_idempotency_keys` → `transactions` → `daily_closings` → `users`).
  - Triggered opportunistically (bounded batch) on new demo creation, on active exit (`POST /api/demo/exit`), and runnable manually/via external cron via `python -m app.services.demo_cleanup`.
  - Visitors must use fictional information only and never enter real personal or financial data.
  - Ordinary rows (`is_demo = FALSE`) are **never** touched by demo cleanup, demo exit, or demo reset.

---

## Synthetic Sample Data (`Bole Coffee & Provisions`)

Deterministic 30-day dataset anchored to the current Gregorian date in `Africa/Addis_Ababa`:
- Daily cash, mobile money, and periodic card sales, with realistic operating expenses and gradual upward recent-7-day trend.
- All 4 drawer cash movements (owner contribution, owner personal withdrawal, bank withdrawal, bank deposits).
- 5 fictional customers with placeholder non-dialable phone strings (`000-000-0101`..`000-000-0105`):
  - Settled historical sale, overdue partial sale, unpaid active sale, partial sale with a **cash repayment received today**, and a new **partially paid credit sale issued today**.
- Days `today - 29` through `today - 1` are **closed** atomically using `ledger_service` calculations (no hardcoded totals), including **one historical discrepancy** (`-ETB 150.00` shortfall at `today - 4`).
- The current business day (`today`) is **open** with carried-forward opening cash and populated intraday activity.

---

## Complete Environment Variable Inventory

Copy placeholders from [`.env.demo.example`](../.env.demo.example). Set secrets strictly inside provider dashboards.

| Variable | Required | Secret | Purpose | Obtained From / Example Format |
|---|---|---|---|---|
| `ENV` | Yes | No | Runtime mode (`production` enforces strict checks) | Literal `production` |
| `PORT` | Yes (Render sets) | No | HTTP listen port | Render injects automatically (default `8000`) |
| `APP_NAME` | Optional | No | FastAPI title | `BizLedger Demo` |
| `DEMO_MODE` | Yes | No | Enables isolated public demo routes | `true` (must remain `false` in commercial prod) |
| `SERVE_SPA` | Yes (demo image) | No | Serve built React frontend via FastAPI | `true` |
| `SPA_DIST_DIR` | Yes if `SERVE_SPA=true` | No | Path to Vite `dist` inside container | `/app/static` |
| `DEMO_SESSION_EXPIRE_MINUTES` | Optional | No | Demo session lifetime (5–720 min in prod) | `120` |
| `DEMO_MAX_ACTIVE_WORKSPACES` | Optional | No | Hard cap on concurrent active demo rows | `60` |
| `DEMO_CREATE_IP_LIMIT` | Optional | No | Max new demo sessions per IP per window | `10` |
| `DEMO_CREATE_IP_WINDOW_SECONDS` | Optional | No | Sliding window length in seconds | `3600` |
| `DEMO_CLEANUP_BATCH_SIZE` | Optional | No | Max expired workspaces deleted per sweep | `10` |
| `DATABASE_URL` | Yes | **Yes** | Dedicated Neon PostgreSQL URL (pooled at runtime) | Neon dashboard → Connection string (pooled, `?sslmode=require`) |
| `DB_POOL_SIZE` | Optional | No | SQLAlchemy persistent connections | `3` (friendly to free tiers) |
| `DB_MAX_OVERFLOW` | Optional | No | Burst connections above pool size | `2` |
| `DB_POOL_RECYCLE_SECONDS` | Optional | No | Recycle stale serverless connections | `300` |
| `DB_POOL_TIMEOUT_SECONDS` | Optional | No | Pool borrow timeout | `10` |
| `JWT_SECRET_KEY` | Yes | **Yes** | JWT + CSRF HMAC key (≥32 chars) | Generate: `python3 -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `JWT_ALGORITHM` | Optional | No | Signing algorithm | `HS256` |
| `COOKIE_SECURE` | Yes | No | Enforces HTTPS-only cookies (`true` in prod) | `true` |
| `COOKIE_SAMESITE` | Optional | No | Cookie SameSite policy | `lax` |
| `CORS_ORIGINS` | Yes | No | Exact HTTPS origin JSON array (no `*`) | `["https://bizledger-demo.onrender.com"]` |
| `ALLOWED_HOSTS` | Yes | No | Exact hostname JSON array (no `*`) | `["bizledger-demo.onrender.com"]` |
| `TRUSTED_PROXIES` | Optional | No | Explicit proxy IPs/CIDRs only (never `*`) | Leave unset unless provider documents static CIDR |
| `RATE_LIMIT_ENABLED` | Yes | No | Mandatory in `production` | `true` |
| `REDIS_URL` | Yes | **Yes** | Upstash Redis TLS URL (`rediss://`) | Upstash console → Redis URL (`rediss://default:...@...upstash.io:6379`) |
| `RATE_LIMIT_HMAC_SECRET` | Yes | **Yes** | Distinct ≥32-char HMAC key for Redis keys | Generate separately from `JWT_SECRET_KEY` |
| `REDIS_CONNECT_TIMEOUT_SECONDS` | Optional | No | Redis connect timeout | `2.0` |
| `REDIS_SOCKET_TIMEOUT_SECONDS` | Optional | No | Redis command timeout | `2.0` |

---

## Cold-Start Limitation & Portfolio Guidance

Render free web services spin down after inactivity. **A sleeping single-origin service cannot render its own loading screen before it wakes up.**
- In-app slow-start hints activate once the frontend JS loads (e.g., if `POST /api/demo/session` takes >3s, or times out after 35s with retry preserving the initialization key).
- On your portfolio website, consider showing a short note next to the **Live Demo** link (e.g., *"Free tier may take 30–60s to wake up on first visit"*).
- Do **not** configure artificial keep-alive pings to circumvent free-tier sleep policies.

---

## Free-Tier Migration & Deployment Steps (Manual — No Paid Pre-Deploy Job)

1. **Create dedicated free-tier services (outside this repo):**
   - **Neon:** Create a new project & database named `bizledger_demo`. Record both the **direct** (unpooled) and **pooled** `sslmode=require` connection strings.
   - **Upstash:** Create a free Redis database (TLS enabled). Record the `rediss://` URL.
   - **Render:** Create a free Web Service from your GitHub repository pointing to `Dockerfile.demo` (or import `render.yaml`). Leave `autoDeploy: false` until verified.
2. **Apply Alembic migrations once from your trusted machine against Neon's direct URL:**
   ```bash
   export DATABASE_URL='postgresql+psycopg://USER:PASSWORD@ep-example.region.aws.neon.tech/bizledger_demo?sslmode=require'
   cd backend && alembic upgrade head && alembic check
   ```
   *(Use the **pooled** URL in Render's `DATABASE_URL` env var; use the **direct** URL for Alembic DDL migrations.)*
3. **Configure all `sync: false` secrets in Render Dashboard** using fresh CSPRNG values for `JWT_SECRET_KEY` and `RATE_LIMIT_HMAC_SECRET`, exact `https://<service>.onrender.com` for `CORS_ORIGINS`, and exact `<service>.onrender.com` for `ALLOWED_HOSTS`.
4. **Deploy Render web service and verify:**
   - `GET https://<service>.onrender.com/api/health` → `{"status":"ok","database":"connected"}`
   - `GET https://<service>.onrender.com/api/demo/status` → `{"demo_mode":true,"registration_enabled":false,"session_ttl_minutes":120}`
   - Open `/demo`, click **Launch Interactive Demo**, confirm dashboard, credit, reports, closing, and language switching.
5. **Rollback:**
   - Pause/suspend or roll back the Render service to the previous image/commit.
   - Purge demo data if rolling back schema past `f2a3b4c5d6e7`:
     ```bash
     # Only against the dedicated demo database:
     python -m app.services.demo_cleanup   # or delete expired rows first
     alembic downgrade e1f2a3b4c5d6
     ```
     Migration `f2a3b4c5d6e7` intentionally refuses to downgrade if `users.is_demo = TRUE` rows still exist.

---

## Provider Caveats & Unverified Live Behavior

- **Live cloud behavior NOT verified locally (must verify on live deployment):**
  - Render edge proxy headers (`X-Forwarded-For` / `TRUSTED_PROXIES`), client-IP rate-limiting behavior behind Render's proxy, and HSTS emission on the external HTTPS edge.
  - Neon free-tier cold-start latency, TLS certificate verification, and PgBouncer transaction-pooling compatibility under `psycopg`.
  - Upstash free-tier TLS certificate chain (`rediss://`), `EVALSHA` Lua execution, and daily command quota behavior.
  - Actual free-tier sleep/wake latency and memory headroom under concurrent live visitors.
- **Proxy IP rate limiting:** Because Render does not publish a single fixed static CIDR inside this repo, `TRUSTED_PROXIES` defaults to empty (`[]`) rather than unsafe `*`. Forwarded client addresses (`X-Forwarded-For` / `X-Forwarded-Proto`) are accepted **only** from explicit IP/CIDR entries in `TRUSTED_PROXIES`. Behind an untrusted proxy, `request.client.host` reflects Render's internal proxy peer address — meaning per-IP demo creation limiting may behave as a shared bucket until an explicit verified proxy IP/CIDR is configured during live deployment verification.
- **Amharic & Afaan Oromoo copy:** New `demo.*` strings are machine-assisted drafts pending native-speaker linguistic review.
