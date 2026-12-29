# BizLedger V1.0 — Deployment, Backup, Restore & Zero-Cost Hosting Feasibility Review

> **Status note:** Nothing in this review has been purchased, provisioned, or deployed externally. This document separates **tested local procedures** from **documented runbook procedures** and evaluates current zero-recurring-cost hosting trade-offs as of December 2026.

---

## 1. Architecture & Operational Prerequisites

Existing deployment topology ([docker-compose.prod.yml](../docker-compose.prod.yml)):

- **Reverse proxy & SPA (`frontend`):** Nginx 1.27 Alpine on host ports `80` and `443`, pinned to `172.30.240.10`, TLS via Let's Encrypt, strict CSP (`default-src 'self'`), HSTS, SPA fallback, `/api/` proxied to `backend:8000`.
- **API (`backend`):** FastAPI + single-worker Uvicorn (`--no-proxy-headers`), non-root UID `10001`, `read_only: true`, `cap_drop: ALL`, `no-new-privileges:true`, outbound TLS to PostgreSQL 16 and Redis (`rediss://`).
- **Required secrets (never committed):**
  - `JWT_SECRET_KEY` (>=32 chars, CSPRNG)
  - `RATE_LIMIT_HMAC_SECRET` (distinct >=32 chars, CSPRNG)
  - `DATABASE_URL` (`postgresql+psycopg://...?sslmode=verify-full` or provider-required TLS)
  - `REDIS_URL` (`rediss://...` strict TLS)
- **Migration order:**
  1. Take a PostgreSQL backup/snapshot.
  2. Run `alembic upgrade head` (single additive chain through `e1f2a3b4c5d6`).
  3. Run `alembic check` to confirm zero model/schema drift.
  4. Roll out new backend and frontend containers; verify `/api/health`.
- **HTTPS & cookies:** Production forces `ENV=production` -> `COOKIE_SECURE=true`, `HttpOnly` JWT access cookie, `SameSite=lax`, HSTS (`max-age=31536000`). Plain HTTP bootstrap mode is strictly for initial ACME HTTP-01 certificate issuance.
- **Health checks:** Compose hits `http://127.0.0.1:8000/api/health` with `Host: $APP_DOMAIN` (required by `TrustedHostMiddleware`). `/api/health` executes `SELECT 1` against PostgreSQL and returns `503` when unreachable. Note: Redis connectivity is not probed by `/api/health` (auth routes fail closed with `503` if Redis is down).

---

## 2. Backup, Restore & Rollback Procedures

### Documented Production Commands

```bash
# Backup (logical custom format)
pg_dump --format=custom --no-owner --dbname="$DATABASE_URL" --file="bizledger-$(date -u +%Y%m%dT%H%M%SZ).dump"

# Restore into a fresh empty PostgreSQL 16 database
pg_restore --no-owner --no-privileges --clean --if-exists --dbname="$TARGET_DB_URL" bizledger-backup.dump

# Roll back additive migrations (only succeeds if no new credit rows/snapshots exist)
alembic downgrade d9a7b3c4e1f2
```

> **Note:** Downgrade of `e1f2a3b4c5d6` intentionally **refuses** to run if credit transactions, customers, or RC-1 closing snapshots exist, preventing accidental financial data loss. For rollback after live credit writes, stop writes, restore the pre-upgrade `pg_dump` backup, and redeploy the previous tagged image (`BIZLEDGER_IMAGE_TAG=<prev_sha>`).

### Local Synthetic Test Status

See the final Engineering Report (`Section 19`) for exact local `pg_dump`/`pg_restore` synthetic round-trip verification results against the disposable `postgres:16-alpine` container.

---

## 3. Zero-Recurring-Cost Hosting Feasibility Review

BizLedger requires **persistent PostgreSQL 16**, **strict-TLS Redis** (because production config mandates `RATE_LIMIT_ENABLED=true` and `rediss://`), **custom HTTPS domain / Nginx-equivalent reverse proxy**, and **reliable non-sleeping API execution** for cookie-authenticated merchant bookkeeping.

| Component / Option | Free-Tier Constraints & Risks | Verdict for $0/month Production |
| :--- | :--- | :--- |
| **Managed Postgres free tiers** (e.g., Neon, Supabase, Render) | Render free Postgres expires after 30 days (data loss risk!). Serverless Postgres tiers (Neon, Supabase) pause/sleep on inactivity, cap storage (typically ~500 MB) and pooled connections (`PgBouncer` transaction pooling can conflict with prepared statements or session-level `pg_advisory_lock` during Alembic). | **Conditional** — requires verifying direct non-pooled migration endpoint and automated external `pg_dump` backups; no SLA. |
| **Managed Redis free tiers** (e.g., Upstash, Redis Cloud) | Strict command/request quotas (Upstash daily/monthly caps; Redis Cloud small memory cap ~30 MB). Rate-limiter uses atomic Lua scripts per login/register request — compatible with TLS `rediss://`, but exhausting free command limits causes auth routes to fail closed with `HTTP 503`. | **Conditional** — works for very low demo traffic; risky for production merchants if quota trips. |
| **Always-on backend + Docker Compose** (e.g., Oracle Cloud Always Free VM, Fly.io, Render Web Service) | Render/Railway free web services either sleep (cold starts break UX) or require paid usage after trial credits expire. Oracle Cloud Always Free ARM VMs can run Docker Compose directly at $0/month, **but** require credit card verification, regional capacity luck, and self-managed OS security/backups. | **Not guaranteed zero-friction** — no zero-card, always-on, SLA-backed free host exists for the full Compose + Postgres + Redis stack. |
| **Reproducible Local Demo Stack** | Runs locally via Docker (`postgres:16-alpine` + `redis:7-alpine`) + Uvicorn + Vite on an ordinary Linux computer. Zero cost, full PostgreSQL parity, no sleeping, no external credentials. | **Recommended for RC-1 evaluation & portfolio demo.** |

### Recommendation

Keep the **zero-recurring-cost budget objective** honest: **do not deploy BizLedger V1.0 RC-1 for live merchant financial recordkeeping onto expiring or sleeping free tiers**, because database expiry, cold-start timeouts during idempotent saves, or Redis quota exhaustion (auth `503`) erode merchant trust. Use the reproducible local demonstration setup for V1.0 RC-1 evaluation, and budget a low-cost managed VPS + automated off-host `pg_dump` backups when onboarding real paying merchants.
