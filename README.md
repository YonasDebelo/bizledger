# BizLedger

**Daily financial ledger and cash-drawer reconciliation web application for small retail businesses.**

BizLedger separates physical cash flow from digital payment channels (`Card` and `Mobile Money`), preserves monetary precision end-to-end with PostgreSQL `NUMERIC(12,2)` and Python `Decimal`, and enforces atomic, concurrency-safe daily cash closings.

---

## Project Overview & Problem Statement

Small retail stores commonly track sales and expenses across cash, cards, and mobile wallets in spreadsheets or paper notebooks, making end-of-day drawer reconciliation error-prone:

- Mixing card/mobile transfers with drawer cash makes expected physical cash unclear.
- Floating-point rounding introduces cent drift across daily totals.
- Uncontrolled edits to past days silently break subsequent opening cash balances.

BizLedger addresses these failure modes with a structured daily workflow: record transactions by explicit business date (`YYYY-MM-DD`), query server-computed totals per payment channel, reconcile physical cash against an expected balance, and close business days through atomic database transactions, storing the latest closing snapshot and preventing modifications until the day is reopened while preserving explicit reopening for corrections.

---

## Key Features

- **Authenticated store-owner workspaces**: Account registration, login with optional persistent session (`Remember me`), session restoration via `/api/auth/me`, and cookie-clearing logout.
- **Transaction ledger CRUD**: Create, list, view details, edit, and delete `income` or `expense` entries across `Cash`, `Card`, and `Mobile Money` with category tags (`Sales`, `Supplies`, `Expenses`, `Utilities`, `Transport`, `Other`), text search, type/payment filters, and pagination.
- **Authoritative daily dashboard**: Server-computed KPI totals (`Total income`, `Total expenses`, `Net movement`, `Expected cash`), channel breakdowns, reconciliation banner, and the 5 most recent completed transactions for the selected business date.
- **Physical cash reconciliation & day locking**:
  - Expected cash formula isolating physical drawer cash from card and mobile-money settlements.
  - Opening-balance carry-forward from the most recent prior closed business day (skipping empty calendar days, while refusing to silently carry forward from an unclosed prior day).
  - Live `BigInt` minor-unit difference preview (`Balanced`, `Overage`, or `Shortfall`) while typing counted cash.
  - Atomic day closing storing latest-closing snapshots (`*_snapshot`, `closed_at`) and locking transaction/opening/count mutations (`HTTP 409 Conflict`).
  - Explicit reopening that unlocks the day, clears the active snapshot, and warns (without blocking) if a reopened prior day's updated counted cash diverges from a later day's saved opening balance.
- **Responsive & accessible UI**: Desktop sidebar + mobile bottom navigation, `Escape`-to-close and focus-trapped modals (`useModalAccessibility`), `aria-invalid`/`role="alert"` validation feedback, and `ETB` currency formatting.

---

## Application Screenshots
Browser captures were taken at 1440 × 900 desktop and 390 × 844 mobile viewports. Images are normalized for README presentation.

*Captures shown below use fictional store data (`Bole General Store`) in Ethiopian Birr (`ETB`).*

### Desktop Views (`1440 × 900` viewport)

![BizLedger desktop dashboard showing KPIs, daily reconciliation banner, and payment-method summary](docs/screenshots/dashboard-desktop.png)
*Dashboard (`/`): KPI totals, horizontal drawer reconciliation summary, and payment channel breakdown.*

![BizLedger desktop transactions ledger showing filters, badges, and pagination](docs/screenshots/transactions-desktop.png)
*Transactions (`/transactions`): Search, filter chips, payment-method badges, and row actions.*

![BizLedger desktop daily closing card showing expected cash, counted cash input, and ETB 50 overage](docs/screenshots/daily-closing-desktop.png)
*Daily Closing (`/closing`, open state): Expected vs. counted cash, ETB 50.00 overage badge, and digital-payment exclusion callout.*

![BizLedger closing summary modal confirming closed business day and digital channel totals](docs/screenshots/closing-summary.png)
*Closing Summary Modal: Closed-day snapshot confirmation with drawer difference and digital totals.*

### Mobile Responsive Views (`390 × 844` viewport)

| Mobile Dashboard | Mobile Transactions | Mobile Daily Closing |
| :---: | :---: | :---: |
| ![BizLedger mobile dashboard](docs/screenshots/dashboard-mobile.png) | ![BizLedger mobile transactions list](docs/screenshots/transactions-mobile.png) | ![BizLedger mobile daily closing](docs/screenshots/daily-closing-mobile.png) |

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19 (`^19.0.0`), React Router 7 (`^7.1.0`), Vite 6 (`^6.0.7`), Tailwind CSS 3 (`^3.4.17`), `lucide-react` |
| **Backend** | Python `>=3.11`, FastAPI (`>=0.115.0,<1.0.0`), Uvicorn (`>=0.32.0,<1.0.0`), Pydantic Settings (`>=2.6.0,<3.0.0`), `uv` |
| **Database & ORM** | PostgreSQL 16 (`postgres:16-alpine`), SQLAlchemy 2.0 (`>=2.0.36,<3.0.0`), Alembic (`>=1.14.0,<2.0.0`), `psycopg[binary]` |
| **Auth & Security** | `pwdlib[argon2]`, `PyJWT` (`>=2.10.0,<3.0.0`), `HttpOnly` JWT cookies, HMAC-SHA256 double-submit CSRF, `redis` (`redis.asyncio`) rate limiting, `ProxyHeadersMiddleware` / `TrustedHostMiddleware` / security headers |
| **Testing** | `pytest` + `httpx` (backend against PostgreSQL), Node.js built-in test runner `node --test` (frontend helpers/clients) |

---

## System Architecture

BizLedger uses a layered REST architecture where the React frontend manages UI state (`AuthContext`, `DateContext`) and relies on FastAPI + PostgreSQL as the financial source of truth. During local development only, Vite's dev server proxies `/api` requests to `http://127.0.0.1:8000` ([vite.config.js](frontend/vite.config.js)) so session and CSRF cookies operate on the same origin; that dev proxy is not part of a production deployment architecture.

```mermaid
flowchart LR
    Frontend["React Frontend - React 19, Vite, Tailwind"]
    API["FastAPI API - Routes with JWT, Origin, CSRF, and DB Deps"]
    Services["Service Layer - auth, transaction, ledger, closing"]
    ORM["SQLAlchemy ORM Layer - User, Transaction, DailyClosing"]
    DB["PostgreSQL 16 - NUMERIC(12,2), CHECK constraints, FOR UPDATE"]

    Frontend -->|"Local dev only: Vite /api proxy -> 127.0.0.1:8000"| API
    API --> Services
    Services --> ORM
    ORM --> DB
```

---

## Core Engineering Decisions

1. **End-to-End Fixed-Precision Decimal Arithmetic**
   - Monetary columns use PostgreSQL `NUMERIC(12,2)` rather than binary floats.
   - Aggregation runs inside PostgreSQL (`SUM(CASE ...)`) and every computed or loaded monetary value is normalized in Python via `quantize_money` (`dec.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)` in [ledger_service.py](backend/app/services/ledger_service.py)), while Pydantic input validators reject non-finite or `> 2`-decimal inputs (`max_digits=12, decimal_places=2`) and response `@field_serializer` methods emit fixed 2-decimal strings (`f"{value:.2f}"`).
   - Client currency formatting and live counted-cash previews parse decimal strings directly using `BigInt` minor units and half-up string rounding ([formatters.js](frontend/src/utils/formatters.js), [reconciliationPreview.js](frontend/src/utils/reconciliationPreview.js)).

2. **Per-User Deterministic Row Locking (Serialized Per-User Write Operations)**
   - Closing a business day, reopening, updating opening/counted cash, and creating/editing/deleting transactions all coordinate through `acquire_user_day_lock` ([closing_service.py](backend/app/services/closing_service.py)) and [transaction_service.py](backend/app/services/transaction_service.py).
   - Because `SELECT ... FOR UPDATE` cannot lock a `DailyClosing` row before it exists—and editing a transaction's `business_date` touches two dates—write operations first acquire `SELECT ... FOR UPDATE` on the owning `users` row, then lock target `daily_closings` rows in ascending `business_date` order, and (for transaction updates/deletes) lock the target `transactions` row last.
   - Locking the `users` row first serializes concurrent mutations across even different business dates for the same user, preventing deadlocks on date-move edits and guaranteeing a closing snapshot cannot miss an in-flight transaction; after acquiring locks, open/closed status is re-checked so mutations against a newly closed day fail with `409 Conflict`.

3. **Explicit Opening Balance Provenance & Non-Blocking Discrepancy Advisory**
   - Unpersisted days resolve `opening_cash_status` dynamically as `"first_day"`, `"previous_day_open"`, or `"carried_forward"` (with `carried_from_date`). Once persisted (`DailyClosing` row created via opening-cash edit, counted-cash draft, or closing), `opening_cash_status` transitions to `"set"` (`"Saved opening balance"` in UI).
   - Reopening and changing an earlier day's counted cash never silently rewrites downstream historical opening balances. Instead, `_get_prior_closed_mismatch` compares a persisted day's `opening_cash` against the most recent prior closed day's `counted_cash` and returns non-blocking advisory fields (`opening_cash_mismatch`, `prior_closed_date`, `prior_closed_counted_cash`).

4. **Explicit Business Dates Without Timezone Drift**
   - Transactions store user-selected `business_date` (`DATE`) and `transaction_time` (`TIME`) separately from UTC `created_at`/`updated_at` audit timestamps ([transaction.py](backend/app/models/transaction.py)), and `DateContext` initializes from local calendar components (`getLocalIsoDate`) rather than `toISOString().slice(0, 10)` to prevent UTC midnight date shifts.

---

## Financial Calculations & Data Integrity

All calculations in `ledger_service.py` and `closing_service.py` scope strictly to the authenticated `user_id` and requested `business_date`:

- **Included transactions**: Both dashboard aggregates and closing cash calculations include only `status == "Completed"` transactions (API-created transactions default to `Completed`; `Pending` and `Failed` enum values exist in schema/DB constraints and are excluded from totals).
- **Dashboard totals (all payment methods)**:
  - `total_income` = sum of completed `income` (`cash` + `card` + `mobile_money`)
  - `total_expenses` = sum of completed `expense` (`cash` + `card` + `mobile_money`)
  - `net_movement` = `total_income - total_expenses`
- **Physical drawer cash formula (`cash` only)**:
  - `expected_cash = opening_cash + cash_income - cash_expenses`
  - `Card` and `Mobile Money` transactions are tracked individually (`card_*_snapshot`, `mobile_money_*_snapshot`, added in migration `995040ce8c73`) and summed into the combined digital totals (`digital_income = card_income + mobile_money_income` -> `digital_income_snapshot`, `digital_expenses = card_expenses + mobile_money_expenses` -> `digital_expenses_snapshot`), and **never** alter `expected_cash`.
- **Reconciliation difference**:
  - `difference = counted_cash - expected_cash`
  - `difference == 0.00` -> `"balanced"`
  - `difference > 0.00` -> `"overage"`
  - `difference < 0.00` -> `"shortfall"`
- **Closing & reopening lifecycle**:
  - Closing atomically records snapshots (`cash_*`, `card_*`, `mobile_money_*`, `digital_*`, `expected_cash`, `difference`, `closed_at`) and locks edits for that `business_date`.
  - Reopening sets `status = "open"`, clears the active snapshot columns (`None`), and re-enables edits; re-closing recalculates and replaces the single `DailyClosing` row's snapshot fields (there is no immutable historical snapshot log).

---

## Database Design

PostgreSQL schema defined via SQLAlchemy ORM (`backend/app/models/`) and managed with three Alembic revisions under `backend/alembic/versions/`:

| Table | Key Columns | Constraints & Relationships |
| :--- | :--- | :--- |
| `users` | `id`, `full_name`, `store_name`, `email`, `password_hash`, `created_at`, `updated_at` | Unique index `ix_users_email` on `email`; 1-to-many relationships (`cascade="all, delete-orphan"`) plus DB `ON DELETE CASCADE` to `transactions` and `daily_closings`. |
| `transactions` | `id`, `user_id`, `business_date`, `transaction_time`, `type`, `amount` (`NUMERIC(12,2)`), `description`, `category`, `payment_method`, `status`, `created_at`, `updated_at` | Foreign key `user_id -> users.id` (`ON DELETE CASCADE`), indexes `ix_transactions_user_id` and composite `ix_transactions_user_business_date` `(user_id, business_date)`; `CHECK` constraints for `amount > 0`, `type IN ('income', 'expense')`, `payment_method IN ('cash', 'card', 'mobile_money')` (normalized in migration `b9d75512d9f8`), and `status IN ('Completed', 'Pending', 'Failed')`. |
| `daily_closings` | `id`, `user_id`, `business_date`, `status`, `opening_cash`, `counted_cash`, per-channel & combined digital snapshots (`NUMERIC(12,2)`), `closed_at`, `created_at`, `updated_at` | Foreign key `user_id -> users.id` (`ON DELETE CASCADE`), unique constraint `uq_daily_closings_user_date` and index `ix_daily_closings_user_date` on `(user_id, business_date)`; `CHECK` constraints for `opening_cash >= 0`, `counted_cash IS NULL OR counted_cash >= 0`, and `status IN ('open', 'closed')`. |

---

## API Overview

Interactive Swagger / OpenAPI docs are served by FastAPI at `/docs` when the backend is running.

| Group | Method & Path | Purpose | Auth / Protections |
| :--- | :--- | :--- | :--- |
| **Health** | `GET /api/health` | Check API & PostgreSQL connectivity (`503` on failure) | Public |
| **Auth** | `POST /api/auth/register` | Create store owner account & set session/CSRF cookies (`201`) | Origin/Referer check, Redis IP rate limit (`429` / fail-closed `503`) |
| **Auth** | `POST /api/auth/login` | Verify password (`Argon2`) & issue cookies (`remember_me` TTL) | Origin/Referer check, Redis IP & leased account+IP failure limit (`429` / fail-closed `503`) |
| **Auth** | `POST /api/auth/logout` | Clear `access_token` and `csrf_token` cookies | Cookie JWT + Origin + CSRF |
| **Auth** | `GET /api/auth/me` | Return authenticated user profile (`UserPublic`) | Cookie JWT |
| **Transactions** | `GET /api/transactions` | Paginated list with `business_date`, `search`, `type`, `payment_method`, `digital_only` | Cookie JWT (user-scoped) |
| **Transactions** | `GET /api/transactions/{id}` | Fetch single transaction (`404` if missing or another user's) | Cookie JWT (user-scoped) |
| **Transactions** | `POST /api/transactions` | Create transaction (`201`; `409` if date is closed) | Cookie JWT + Origin + CSRF |
| **Transactions** | `PUT /api/transactions/{id}` | Update transaction (`409` if source or target date is closed) | Cookie JWT + Origin + CSRF |
| **Transactions** | `DELETE /api/transactions/{id}` | Delete transaction (`204`; `409` if date is closed) | Cookie JWT + Origin + CSRF |
| **Dashboard** | `GET /api/dashboard?date=YYYY-MM-DD` | Daily summary totals across payment channels + 5 recent transactions | Cookie JWT (user-scoped) |
| **Closings** | `GET /api/closings/{business_date}` | Read-only snapshot (if closed) or live reconciliation state (if open) | Cookie JWT (user-scoped) |
| **Closings** | `PUT /api/closings/{business_date}/opening-cash` | Persist/update opening cash (`409` if closed) | Cookie JWT + Origin + CSRF |
| **Closings** | `PUT /api/closings/{business_date}/counted-cash` | Save counted-cash draft (`400` if opening cash missing, `409` if closed) | Cookie JWT + Origin + CSRF |
| **Closings** | `POST /api/closings/{business_date}/close` | Atomically compute snapshot and lock day (`400`/`409`) | Cookie JWT + Origin + CSRF |
| **Closings** | `POST /api/closings/{business_date}/reopen` | Reopen closed day and clear active snapshot (`409` if not closed) | Cookie JWT + Origin + CSRF |

---

## Security Model

### Implemented Controls
- **Password hashing**: Argon2 via `pwdlib[argon2]`; when a login email does not match any user, `verify_dummy_password` verifies against a pre-computed Argon2 dummy hash to help reduce timing differences between existing and non-existing accounts ([security.py](backend/app/core/security.py), [auth_service.py](backend/app/services/auth_service.py)).
- **Cookie-based JWT sessions**: Access tokens (`PyJWT`, `HS256` by default) are issued in an `HttpOnly` cookie (`access_token`) with `SameSite=lax` by default rather than stored in `localStorage`; standard login sets a browser session cookie (`max_age=None`, token `exp` 12 hours via `JWT_SESSION_EXPIRE_MINUTES=720`), whereas `remember_me=True` sets a persistent cookie (`JWT_EXPIRE_MINUTES=10080`, 7 days). Decoding strictly requires `sub`, `exp`, `iat`, `type="access"`, and a positive integer `user_id` ([security.py](backend/app/core/security.py), [auth.py](backend/app/api/routes/auth.py)).
- **Signed double-submit CSRF**: Login/registration also sets a JS-readable `csrf_token` cookie formatted as `<nonce>.<hmac_sha256(user_id:nonce)>`. All mutating authenticated requests must echo the token in `X-CSRF-Token`, verified server-side with `hmac.compare_digest` and bound to the authenticated `user_id` ([deps.py](backend/app/api/deps.py), [client.js](frontend/src/api/client.js)).
- **Origin / Referer verification**: Mutating endpoints validate `Origin` or `Referer` headers (when present) against configured `CORS_ORIGINS`.
- **Server-enforced tenancy**: `user_id` is never accepted from request bodies or query strings; every query filters by `current_user.id`.
- **HTTP boundary hardening**: `ProxyHeadersMiddleware` only trusts explicit `TRUSTED_PROXIES` IP/CIDR entries (empty by default, never `*`), `TrustedHostMiddleware` enforces explicit `ALLOWED_HOSTS`, `SecurityHeadersMiddleware` applies `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, API `Content-Security-Policy`, and production HTTPS `Strict-Transport-Security`, and Swagger/ReDoc/OpenAPI schema endpoints are disabled in `production` (`ENV=production`).
- **Redis-backed authentication rate limiting**: When `RATE_LIMIT_ENABLED=True` (mandatory in `production` alongside `rediss://` strict-TLS `REDIS_URL` and a distinct >=32-character `RATE_LIMIT_HMAC_SECRET`), atomic Lua scripts enforce sliding-window IP limits on `/api/auth/register` (`5/900s`) and `/api/auth/login` (`15/60s`) plus leased `(email, ip)` failure reservations (`5/900s`, `120s` lease) before database lookups and Argon2 work, storing only domain-separated HMAC-SHA256 digests in Redis and failing closed (`503`) on Redis unavailability.
- **Production config guardrails**: `Settings.validate_security_settings` ([config.py](backend/app/core/config.py)) rejects default/short secrets, localhost database/CORS/Redis/host targets, `JWT_ALGORITHM="none"`, `SameSite=none` without `Secure`, disabled rate limiting, and weakened Redis TLS verification parameters (`ssl_cert_reqs!=required` or `ssl_check_hostname` disabled) in `ENV=production`.

### Security Limitations
- Stateless JWTs are not server-side blocklisted/revoked upon logout (cookies are deleted client-side, so a previously extracted token remains valid until `exp`).
- Requests omitting both `Origin` and `Referer` bypass `validate_request_origin` (non-browser clients), though authenticated mutations still require valid session + CSRF cookies and auth endpoints enforce Redis rate limiting.
- No password reset, email verification, or MFA workflows yet.

---

## Local Development Setup

### Prerequisites
- **Docker** (with Docker Compose) for PostgreSQL 16
- **Python 3.11+** and **[`uv`](https://docs.astral.sh/uv/)**
- **Node.js** (18+ for the built-in `node --test` runner) and **npm**

### 1. Clone the repository

```powershell
git clone https://github.com/YonasDebelo/bizledger.git
cd bizledger
```

### 2. Start PostgreSQL

Run from the **repository root** (`bizledger/`):

```powershell
docker compose up -d --wait postgres
```

This starts `postgres:16-alpine` (`bizledger-postgres`, service `postgres`) on port `5432` with local development `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` defaults matching `backend/.env.example`.

### 3. Configure backend environment variables

Run from `backend/`:

```powershell
cd backend
Copy-Item .env.example .env
```

*(On macOS/Linux: `cp .env.example .env`)*

Default development keys in [backend/.env.example](backend/.env.example) cover app metadata, database URL, JWT/cookie defaults, CORS/host allowlists, `TRUSTED_PROXIES`, and `RATE_LIMIT_ENABLED=false` (with commented Redis rate-limiting settings). In `ENV=production`, you must explicitly set non-local PostgreSQL `DATABASE_URL`, a distinct >=32-character `JWT_SECRET_KEY`, HTTPS `CORS_ORIGINS`, explicit `ALLOWED_HOSTS`, `RATE_LIMIT_ENABLED=true`, strict-TLS `rediss://` `REDIS_URL`, and a distinct >=32-character `RATE_LIMIT_HMAC_SECRET`.

### 4. Install backend dependencies & run migrations

Run from `backend/`:

```powershell
uv sync
uv run alembic upgrade head
```

### 5. Start the FastAPI backend

Run from `backend/`:

```powershell
uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### 6. Install frontend dependencies & start Vite

Open a second terminal at the **repository root** (`bizledger/`) and run from `frontend/`:

```powershell
cd frontend
npm install
npm run dev
```

Vite runs on port `5173` and forwards `/api` requests to `http://127.0.0.1:8000` during local development ([vite.config.js](frontend/vite.config.js)). Open `http://localhost:5173` (or `http://127.0.0.1:5173`) matching an origin in `CORS_ORIGINS`.

---

## Running Tests & Production Build
*(For production deployment with Docker Compose, Nginx TLS termination, and Let's Encrypt bootstrap/renewal, see [docs/deployment.md](docs/deployment.md).)*

- **Backend tests** (requires an **isolated** PostgreSQL test database via explicit `TEST_DATABASE_URL` — never the development database — and optional isolated `TEST_REDIS_URL` for live Redis rate-limiter/concurrency integration tests, as enforced by [conftest.py](backend/tests/conftest.py) and [db_config.py](backend/tests/db_config.py)):
  Run from `backend/`:
  ```powershell
  uv run pytest -v
  ```
  Verify schema parity with Alembic models (pointing `DATABASE_URL` to the target database):
  ```powershell
  uv run alembic current
  uv run alembic check
  ```
- **Frontend unit tests** (note: `frontend/package.json` does **not** define an `npm test` script; run Node's built-in test runner directly):
  Run from `frontend/`:
  ```powershell
  node --test tests/*.test.js
  ```
- **Frontend production build**:
  Run from `frontend/`:
  ```powershell
  npm run build
  ```

### Database Backup, Migration & Rollback Notes
- **Before deploying migrations**: Take a logical backup (`pg_dump --format=custom --no-owner --file=bizledger-backup.dump "$DATABASE_URL"`), then apply migrations with `uv run alembic upgrade head` and verify `uv run alembic check`.
- **Rollback**: Restore the pre-migration `pg_dump` backup (`pg_restore --clean --if-exists --dbname="$DATABASE_URL" bizledger-backup.dump`) or downgrade revision carefully (`uv run alembic downgrade -1`) before rolling back application containers.

---

## Project Structure

```text
bizledger/
├── .github/
│   └── workflows/ci.yml              # GitHub Actions CI (backend, frontend, Docker, Compose)
├── .gitignore                        # Ignores local .env, venv, node_modules, dist
├── README.md
├── docker-compose.yml                # Local PostgreSQL 16 service
├── docker-compose.prod.yml           # Production Compose (Nginx frontend + FastAPI backend)
├── .env.production.example           # Production backend environment template
├── deploy/
│   └── nginx/                        # Bootstrap/HTTPS Nginx templates, snippets & mode selector
├── docs/
│   ├── deployment.md                 # Production HTTPS & Certbot deployment runbook
│   └── screenshots/                  # Desktop & mobile portfolio captures
├── backend/
│   ├── .env.example                  # Development environment template
│   ├── alembic.ini
│   ├── alembic/                      # Env setup & 3 schema migrations
│   ├── pyproject.toml                # Python dependencies & pytest config
│   ├── uv.lock
│   ├── app/
│   │   ├── main.py                   # FastAPI app, CORS, /api/health
│   │   ├── api/
│   │   │   ├── deps.py               # Cookie JWT, Origin, CSRF dependencies
│   │   │   └── routes/               # auth, transactions, dashboard, closings
│   │   ├── core/                     # config, database engine, security primitives
│   │   ├── models/                   # User, Transaction, DailyClosing ORM models
│   │   ├── schemas/                  # Pydantic v2 validation & decimal serializers
│   │   └── services/                 # Business logic, aggregation, PG row locking
│   └── tests/                        # 6 pytest test modules (PostgreSQL-backed)
└── frontend/
    ├── package.json
    ├── package-lock.json
    ├── vite.config.js                # /api proxy -> http://127.0.0.1:8000 (local dev)
    ├── tailwind.config.js
    ├── src/
    │   ├── App.jsx                   # Routes & ProtectedRoute guard
    │   ├── api/                      # fetch client with credentials + X-CSRF-Token
    │   ├── components/               # closing, common, dashboard, layout, transactions
    │   ├── context/                  # AuthContext & DateContext
    │   ├── hooks/                    # useModalAccessibility
    │   ├── pages/                    # AuthPage, DashboardPage, TransactionsPage, DailyClosingPage
    │   └── utils/                    # BigInt formatters, live preview, closing display helpers
    └── tests/                        # 7 Node unit test suites
```

---

## Known Limitations & Future Improvements

### Current Limitations
- **Manual production deployment:** Cloud provisioning and server deployment remain manual (`docs/deployment.md`); GitHub Actions runs automated CI verification (`.github/workflows/ci.yml`) without pushing images or deploying over SSH.
- **Auth workflow gaps**: No server-side JWT revocation list, password reset, email verification, or MFA.
- **Single-snapshot closing model**: Reopening and re-closing replaces the active `DailyClosing` snapshot rather than maintaining an immutable multi-version audit trail.
- **Single store & single currency**: Fixed to one store per user account and formatted in `ETB` (`CURRENCY_CODE = "ETB"`).
- **Transaction status UI**: `Pending` and `Failed` transaction statuses exist in backend constraints and are excluded from completed totals, but UI creation/editing defaults all entries to `Completed`.

### Planned / Potential Improvements
- Add automated post-deploy smoke verification/release tagging (optional CD), token revocation support, and password recovery.
- Add an immutable closing-audit history table and CSV/PDF daily report exports.
- Add multi-currency / multi-store support.
