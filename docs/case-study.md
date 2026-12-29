# BizLedger V1.0 — Engineering Case Study

## Context & Problem

Small retail merchants in Ethiopia commonly manage daily operations across three disconnected channels: physical drawer cash, bank/POS cards, mobile money wallets (e.g., Telebirr), and informal customer credit (**Dubé**). Recording these together in paper notebooks or spreadsheets causes recurring operational defects:

- Card, mobile money, and unpaid credit sales get mixed into expected physical drawer cash.
- Partial repayments are mistakenly re-recorded as new daily sales, inflating income.
- Floating-point arithmetic creates cent-level drift across large totals.
- Edits to historical days silently break carried-forward opening cash and past reports.

## Solution Overview

BizLedger V1.0 is a full-stack, mobile-first bookkeeping and daily cash-reconciliation web application built with **React 19 + Vite + Tailwind CSS**, **FastAPI + SQLAlchemy 2 + Pydantic v2**, **PostgreSQL 16**, **Alembic**, and **Redis** (optional in local dev, mandatory in production for distributed auth rate limiting).

It is designed for Ethiopian small-business owners with limited accounting training operating on ordinary phones or desktop browsers, supporting **English**, **Amharic (አማርኛ)**, and **Afaan Oromoo** offline without external translation services.

## Key Engineering Highlights

1. **Single-Source-of-Truth Customer Credit (Dubé) Relational Model**
   - Credit sales link 1-to-1 to a `transactions` ledger row (`entry_kind='credit_sale'`, `type='income'`, `payment_method=NULL`), ensuring **one authoritative sale amount** with zero duplicated monetary columns.
   - Both immediate partial payments (`is_initial_payment=true`) and subsequent debt collections are stored consistently as `credit_repayments` linked to `transactions` (`entry_kind='credit_repayment'`, `type='collection'`, `payment_method IN ('cash','card','mobile_money')`), so operating income recognizes the sale exactly once and repayments never double-count revenue.
   - Composite PostgreSQL foreign keys (`(customer_id, user_id)`, `(transaction_id, user_id)`, `(credit_sale_id, user_id)`) enforce tenant ownership consistency inside the database schema itself.

2. **Exact Decimal & Minor-Unit Financial Integrity**
   - All backend math uses PostgreSQL `NUMERIC(12,2)` / `NUMERIC(14,2)` aggregates and Python `Decimal` (`ROUND_HALF_UP`).
   - All frontend previews and currency formatters use `BigInt` minor units directly on decimal strings — zero IEEE-754 floating-point drift on sums like `0.10 + 0.20` or large totals.

3. **Concurrency Safety & Durable Idempotency**
   - Write operations serialize deterministically per account (`SELECT ... FOR UPDATE` on `users` -> sorted `daily_closings` -> target `credit_sales` / `transactions`), preventing deadlocks on date-move edits, closing-snapshot races, and concurrent repayment overpayments.
   - Owner-scoped UUIDv4 idempotency tables (`transaction_idempotency_keys`, `credit_idempotency_keys`) paired with canonical SHA-256 request hashes protect ordinary transactions, credit sales, and repayments from duplicate creation during lost-response retries.

4. **Controlled Historical Reversals & Snapshot Compatibility**
   - Ordinary `PUT`/`DELETE` routes reject credit-linked transactions (`HTTP 409 LINKED_CREDIT_TRANSACTION`).
   - Reversals mark sales/repayments as `voided`/`Voided` (preserving history and optional reason) while blocking sale reversals that would orphan active subsequent repayments.
   - Closed-day snapshots record `credit_snapshot_version = 1`; pre-RC1 snapshots remain untouched with `credit_metrics_available = false` so historical credit activity is never fabricated.

5. **Security & Defense-in-Depth**
   - Argon2 password hashing with constant-cost dummy verification for unknown emails.
   - `HttpOnly` JWT cookies paired with user-bound HMAC-SHA256 double-submit CSRF tokens and strict `Origin`/`Referer` validation.
   - Redis sliding-window/reservation auth throttling in production, `TrustedHostMiddleware`, strict CSP headers, and UTF-8 BOM CSV exports with formula-injection neutralization (`'=` / `'@` / `'+` / `'-`) and minimal PII exposure.

6. **Lightweight Offline-Ready UX & Accessibility**
   - Zero-dependency custom i18n context with 100% automated key and interpolation parity verification across English, Amharic, and Afaan Oromoo, plus system Ethiopic font fallbacks (`Noto Sans Ethiopic`).
   - Custom accessible SVG trend chart with keyboard-focusable inspection and toggleable data table — no heavy charting bundle.
   - Monochrome-safe A4 `@media print` closing summaries clearly distinguishing closed snapshots from provisional open-day previews.

## Honest Scope Boundaries

- This is a local V1.0 release candidate (`RC-1`); no commercial adoption, revenue, production traffic, or third-party user-validation claims are made.
- Amharic and Afaan Oromoo translations are machine-assisted drafts pending native-speaker linguistic review.
- Server-side JWT session revocation, full immutable audit journals, Ethiopian calendar conversion, and free always-on public production hosting remain future enhancements.
