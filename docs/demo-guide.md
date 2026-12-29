# BizLedger V1.0 Demonstration Guide

This walkthrough demonstrates the complete merchant workflow using **fictional Ethiopian small-business data** (`Bole Coffee & Provisions`, Owner: `Abebe Kebede`). Never use real customer or personal financial records for demonstrations.

---

## Demo Setup

- Start PostgreSQL, the FastAPI backend (`uvicorn app.main:app --reload`), and the React frontend (`npm run dev`).
- Open `http://localhost:5173`.
- Prepare a clean fictional account (e.g., `demo@bizledger.example` / `DemoPass123!`).

---

## 17-Step Merchant Walkthrough

1. **Account creation or login**
   - Register a new store account (`Abebe Kebede`, `Bole Coffee & Provisions`) or sign in.
   - Confirm redirect to Dashboard (`/`) with `HttpOnly` cookie session established.

2. **Language switching**
   - Switch between **English**, **አማርኛ** (Amharic), and **Afaan Oromoo** using the header language selector (also available on the Login page before authentication).
   - Reload the page to confirm the selected language persists and `<html lang>` updates.
   - Confirm business-entered descriptions and customer names stay untouched while UI labels, validation messages, and printable headers translate.

3. **Opening cash**
   - Navigate to **Daily closing** (`/closing`) and set **Opening cash** to `ETB 1,000.00`.
   - Confirm provenance displays `Saved opening balance`.

4. **Cash sale**
   - From **Dashboard** (or **Transactions**), click **Add transaction**.
   - Record **Income** · `ETB 500.00` · `Counter roast coffee` · `Sales` · **Cash**.
   - Confirm expected drawer cash increases to `ETB 1,500.00`.

5. **Mobile Money sale**
   - Use **Save & add another** to record **Income** · `ETB 200.00` · `Telebirr beverage order` · `Sales` · **Mobile Money**.
   - Confirm **Total income** rises to `ETB 700.00` while **Expected drawer cash** stays `ETB 1,500.00`.

6. **Expense**
   - Record **Expense** · `ETB 100.00` · `Sugar & paper cups` · `Supplies` · **Cash**.
   - Confirm **Net operating movement** is `+ETB 600.00` and **Expected drawer cash** is `ETB 1,400.00`.

7. **Bank deposit (cash movement)**
   - Switch the modal to **Cash movement** -> **Deposit into bank**.
   - Record `ETB 300.00` · `CBE branch cash drop`.
   - Confirm **Operating income** and **Expenses** do not change, while **Expected drawer cash** drops to `ETB 1,100.00`.

8. **Customer credit sale (Dubé)**
   - Open **Add transaction** -> **Income**, check **Pay later / Credit (Dubé)**.
   - Use **+ New customer** inline to add `Abdi Bekele` (`+251 911 000 111`).
   - Enter sale amount `ETB 5,000.00`, **Amount paid immediately** `ETB 1,000.00` (`Cash`), due date 7 days ahead, description `Cooking oil cartons`.
   - Inspect the live **Financial impact preview**:
     - Operating sale recognized: `ETB 5,000.00`
     - Paid immediately: `ETB 1,000.00`
     - Outstanding customer credit: `ETB 4,000.00`
     - Physical drawer change: `+ETB 1,000.00`
   - Save and verify **Total income** increases by `ETB 5,000.00` and drawer cash increases by `ETB 1,000.00`.

9. **Partial repayment**
   - Switch to the next business day (or keep the same open day), navigate to **Customer credit** (`/credit`) -> **Abdi Bekele**.
   - Click **Record repayment**, enter `ETB 1,500.00` via **Cash** (observe balance preview drops from `ETB 4,000.00` to `ETB 2,500.00`).
   - Save and record another `ETB 500.00` via **Mobile Money**.
   - Confirm additional operating income is `ETB 0.00` and only the `ETB 1,500.00` cash portion increases drawer cash.

10. **Outstanding balance check**
    - Confirm `Abdi Bekele` shows `ETB 2,000.00` outstanding current balance.
    - Change the header business date back to the sale day to confirm historical **as-of** balance reflects only payments made on or before that date.

11. **Business performance comparison**
    - Navigate to **Reports** (`/analytics`).
    - Toggle between **Last 7 days** and **Last 30 days**.
    - Inspect **Vs. previous calendar day**, **Vs. avg. of previous closed day(s)**, the SVG **Income & expenses trend** chart, and **Show accessible data table**.
    - Note how open days display the **Provisional** label and zero/missing/negative baselines suppress misleading percentage growth.

12. **Transaction search & filtering**
    - Open **Transactions** (`/transactions`).
    - Search `coffee`, filter by **Credit (Dubé)**, **Cash movements**, and payment method (**All digital**).
    - Click a credit transaction to verify ordinary Edit/Delete are replaced by **Open in Customer credit**.

13. **Daily reconciliation**
    - Open **Daily closing** (`/closing`).
    - Review the cash equation (opening + cash sales + credit cash paid at sale + cash credit repayments − cash expenses +/− bank/owner movements).
    - Enter counted cash slightly below expected cash to demonstrate **Shortfall** live preview, then adjust to match for **Balanced**.

14. **Closing and locked transactions**
    - Click **Confirm daily closing**.
    - Inspect the **Business day closed** summary modal.
    - Return to **Transactions** and confirm Add/Edit/Delete are locked for the closed day (`HTTP 409 Conflict` enforced server-side).

15. **Printable summary**
    - From **Daily closing** (or the closing summary modal), click **Print closing summary**.
    - Use the browser print dialog (Save as PDF, A4 portrait) to confirm navigation/buttons are hidden, monochrome contrast is crisp, and the disclaimer footer renders in the active language.

16. **CSV export**
    - Click **Export CSV** on **Transactions** (respects active search & filters across all pages) and on **Customer credit** (`Export balances CSV` / `Export repayments CSV`).
    - Confirm the file opens cleanly in LibreOffice Calc or Excel with UTF-8 BOM (preserving Amharic and Afaan Oromoo text), numeric decimal columns, neutralized formula prefixes, and no phone/private notes leaked.

17. **Explicit reopening and correction**
    - On **Daily closing**, click **Reopen day** and confirm.
    - Correct a transaction or reverse an erroneous repayment/sale from **Customer credit** (verifying reversal preserves history with a **Reversed** badge), then re-close the day.
