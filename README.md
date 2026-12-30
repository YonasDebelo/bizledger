# BizLedger V1.0 (RC-1)

**Commercial-oriented bookkeeping, customer credit (Dubé), and cash-drawer reconciliation web application for Ethiopian small-business owners.**

BizLedger helps merchants record daily income and expenses quickly, separate physical drawer cash from digital payments (`Card` and `Mobile Money`), manage non-cash drawer transfers (`Bank deposits`, `Bank withdrawals`, `Owner contributions`, `Personal withdrawals`), track customer credit sales (**Dubé**) and partial/full repayments without double-counting revenue, analyze performance over 7-day and 30-day windows, export safe CSV spreadsheets, print A4 closing summaries, and work in **English**, **Amharic (አማርኛ)**, or **Afaan Oromoo**.

---

## Intended Customer & Product Principles

Built for Ethiopian small-business owners with limited accounting knowledge using an ordinary smartphone or desktop computer:

- **Financial accuracy**: Fixed-precision PostgreSQL `NUMERIC(12,2)` / `NUMERIC(14,2)`, Python `Decimal`, and frontend `BigInt` minor-unit previews — zero floating-point drift.
- **Clarity & trust**: Separates operating income earned, money actually collected, physical drawer cash, outstanding receivables, and non-operating cash movements.
- **Reliability**: Owner-scoped UUIDv4 idempotency keys, deterministic row-level locking, atomic closing snapshots, explicit reopening, and safe lost-response retry recovery.
- **Offline-friendly accessibility**: Keyboard-navigable, responsive down to `320 × 568`, WCAG-conscious contrast/focus states, zero external font/translation CDNs, and Ethiopic system-font fallback (`Noto Sans Ethiopic`).

---

## Supported V1.0 Functionality

- **Authentication & isolation**: Registration, login (`Remember me`), session restoration, logout, Argon2 hashing, `HttpOnly` JWT cookies, HMAC-SHA256 double-submit CSRF, strict `Origin`/`Referer` checks, Redis-backed auth throttling in production, and strict per-owner data isolation.
- **Dashboard (`/`)**: Daily operating KPIs (`Total income`, `Total expenses`, `Net operating movement`, `Expected drawer cash`), fast transaction entry (`Save & add another`), compact credit & performance snapshot, reconciliation status banner, payment channel summary, and recent ledger entries.
- **Transactions (`/transactions`)**: Search (literal wildcard-safe), filter (`All`, `Income`, `Expenses`, `Cash movements`, `Credit (Dubé)`, payment methods, cash-movement subtypes), stable pagination, safe details/edit/delete (linked credit entries protected from silent deletion), and **Export CSV** across all matching pages.
- **Customer credit — Dubé (`/credit`, `/credit/:customerId`)**: Customer CRUD and search, fully unpaid or partially paid credit sales integrated into the shared `Add transaction` modal, multiple partial/full repayments (cash, card, mobile money), overdue indicators, historical `as-of` vs. current balances, controlled reversals (`Voided`/`Reversed` preserving history), and durable idempotency with concurrency-safe overpayment prevention.
- **Reports & insights (`/analytics`)**: Server-aggregated comparisons vs. previous calendar day and vs. average of previous up to 7 **closed** business days (excluding selected day, sample size shown), 7-day and 30-day rolling summaries, honest unavailable states for zero/negative/missing/insufficient baselines, provisional open-day labels, accessible SVG trend chart, and toggleable data table.
- **Daily closing & print (`/closing`)**: Opening cash provenance & carry-forward, mismatch advisories, live reconciliation preview (`Balanced`, `Overage`, `Shortfall`, preserving negative expected cash), atomic day locking (`HTTP 409`), explicit reopening, backward-compatible legacy snapshots, and monochrome-safe A4 `@media print` closing summaries (closed snapshot or clearly labeled provisional preview).
- **Multilingual support (`en`, `am`, `om`)**: Accessible language switcher before and after authentication, `localStorage` persistence, `<html lang>` sync, English fallback, and automated key/interpolation parity tests. *(Note: Amharic and Afaan Oromoo translations are machine-assisted drafts pending native-speaker linguistic review.)*

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React 19 + Vite + Tailwind CSS<br/>(AuthContext, DateContext, I18nContext)"]
    API["FastAPI Routes<br/>auth, transactions, dashboard, closings,<br/>credit, analytics, exports"]
    SVC["Service Layer<br/>ledger, transaction, closing,<br/>credit, analytics, export, auth"]
    DB["PostgreSQL 16<br/>NUMERIC(12,2)/(14,2), CHECKs,<br/>composite owner FKs, FOR UPDATE"]
    REDIS["Redis 7 (optional dev / mandatory prod)<br/>Auth rate limiting"]

    UI -->|"Same-origin /api (Vite proxy in dev;<br/>Nginx HTTPS in prod)"| API
    API --> SVC
    SVC --> DB
    API --> REDIS
```

### Database Entity Relationships

```mermaid
erDiagram
    USERS ||--o{ TRANSACTIONS : owns
    USERS ||--o{ DAILY_CLOSINGS : owns
    USERS ||--o{ TRANSACTION_IDEMPOTENCY_KEYS : owns
    USERS ||--o{ CUSTOMERS : owns
    USERS ||--o{ CREDIT_SALES : owns
    USERS ||--o{ CREDIT_REPAYMENTS : owns
    USERS ||--o{ CREDIT_IDEMPOTENCY_KEYS : owns

    CUSTOMERS ||--o{ CREDIT_SALES : has
    TRANSACTIONS ||--o| CREDIT_SALES : "single authoritative sale amount"
    CREDIT_SALES ||--o{ CREDIT_REPAYMENTS : receives
    TRANSACTIONS ||--o| CREDIT_REPAYMENTS : "single authoritative collection"
    TRANSACTIONS ||--o{ TRANSACTION_IDEMPOTENCY_KEYS : tracks
    CREDIT_SALES ||--o{ CREDIT_IDEMPOTENCY_KEYS : tracks
    CREDIT_REPAYMENTS ||--o{ CREDIT_IDEMPOTENCY_KEYS : tracks
```

---

## Mandatory Financial & Credit Accounting Rules

1. **Operating income earned** = completed ordinary operating income (`entry_kind='operating'`, `type='income'`) + completed recognized credit sales (`entry_kind='credit_sale'`, `type='income'`, `payment_method=NULL`).
2. **Repayments (`entry_kind='credit_repayment'`, `type='collection'`)** contribute **zero** additional operating income. Immediate partial payments (`is_initial_payment=true`) and subsequent repayments share one model with zero double-counting. Displayed aggregates satisfy:
   - `Credit sales = Paid at sale + Unpaid at sale`
   - `Total credit payments received = Paid at sale + Later repayments` (each payment counted once)
   - For any arbitrary reporting period: `Closing outstanding credit = Opening outstanding credit + Credit sales issued during the period − Credit payments received during the period` (accounting for valid reversals/voids and adjustments consistently with active records). The simplified cumulative identity `Outstanding balance = Credit sales − Total credit payments received` (as of `D`) applies starting from a zero opening balance.
3. **Net operating movement** = `Operating income − Operating expenses` (deliberately not labeled "profit" because COGS and inventory valuation are outside V1 scope).
4. **Expected physical drawer cash** =
   `Opening cash + Cash operating income + Cash paid at credit sale + Cash credit repayments − Cash operating expenses + Bank withdrawals + Owner contributions − Bank deposits − Personal withdrawals`.
   Unpaid credit, card, and mobile money receipts **never** increase drawer cash.
5. **Outstanding customer credit (as of date `D`)** =
   `SUM(active credit_sale amounts on business_date <= D) − SUM(active credit_repayment amounts on business_date <= D)`.
   Later repayments never distort historical `as-of` balances or previously closed snapshots.
6. **Reconciliation difference** = `Counted cash − Expected cash` (`< 0` Shortfall, `> 0` Overage, `= 0` Balanced). Negative expected cash is preserved faithfully.

---

## Linux Development Setup

### Prerequisites
- Linux with Python `>=3.11` (CI uses 3.12 + `uv`), Node.js `>=22` (CI uses 24), PostgreSQL 16 (or Docker), and optional Redis 7.

### 1. Start Disposable Local PostgreSQL
```bash
docker compose up -d postgres
```

### 2. Backend Setup & Migrations
```bash
cd backend
cp .env.example .env
# Edit backend/.env with your local PostgreSQL DATABASE_URL (and optional REDIS_URL)
uv sync --locked
uv run alembic upgrade head
uv run alembic check
uv run uvicorn app.main:app --reload --port 8000
```

### 3. Frontend Setup
```bash
cd frontend
npm ci
npm run dev
```
Open `http://localhost:5173`. Vite proxies `/api` to `http://127.0.0.1:8000`.

### Environment Configuration
- Local development template: [backend/.env.example](backend/.env.example)
- Production environment template: [.env.production.example](.env.production.example)
- Never commit `.env`, real secrets, or database dumps.

---

## Testing & Verification Commands

```bash
# Frontend unit tests (incl. i18n key & placeholder parity, credit math, analytics, idempotency)
cd frontend && node --test tests/*.test.js

# Production frontend build
cd frontend && npm run build

# Backend pytest suite (strictly against isolated TEST_DATABASE_URL, never dev DB)
cd backend
TEST_DATABASE_URL=postgresql+psycopg://bizledger_test:bizledger_test_pw@127.0.0.1:5432/bizledger_test \
TEST_REDIS_URL=redis://127.0.0.1:6379/0 \
uv run pytest -v

# Alembic migration verification
DATABASE_URL=postgresql+psycopg://bizledger_test:bizledger_test_pw@127.0.0.1:5432/bizledger_test \
uv run alembic upgrade head && uv run alembic current && uv run alembic check

# Whitespace check
git diff --check
```

---

## Documentation & Release Deliverables

- [Demonstration Guide (17-step fictional Ethiopian merchant walkthrough)](docs/demo-guide.md)
- [Engineering Case Study](docs/case-study.md)
- [Production Deployment & HTTPS Runbook](docs/deployment.md)
- [Public Portfolio Demo Deployment Guide](docs/demo-deployment.md)
- [Operations, Backup/Restore & Zero-Cost Hosting Feasibility Review](docs/operations-readiness.md)

---

## Known Limitations & Deferred Enhancements

- **Translations**: Amharic (`አማርኛ`) and Afaan Oromoo strings are machine-assisted drafts pending native-speaker review.
- **Calendar**: Gregorian business-date model only; Ethiopian calendar conversion is deferred to a future release.
- **Ordinary transaction deletion**: Ordinary non-credit transactions can still be permanently deleted on open days; full immutable general-ledger journaling and audit trails are deferred. (Credit sales and repayments use controlled reversals and preserve history.)
- **Session revocation**: Authentication uses stateless `HttpOnly` JWT cookies; server-side token blocklists/revocation across devices are deferred.
- **In-memory retry recovery**: Unresolved idempotent retry banners live in browser memory and reset on full page reload (idempotency keys remain safely enforced server-side).
- **Public hosting**: No always-on, zero-cost, SLA-backed production host covers Compose + PostgreSQL 16 + strict-TLS Redis reliably; see [operations-readiness.md](docs/operations-readiness.md).
- **Production bundle size**: Vite reports a ~652 kB single JS chunk (~170 kB gzip); route-level lazy splitting is recommended for a post-V1 optimization.

---

## Attribution

BizLedger V1.0 (RC-1) was directed by Yonas Debelo (product owner & engineering lead) with AI-assisted autonomous engineering implementation, refactoring, automated testing, and technical documentation using Google's Antigravity / Gemini agentic engineering environment. All fictional store names, customers, and monetary figures in documentation and screenshots are synthetic demonstration data.
