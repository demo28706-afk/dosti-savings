# Dosti Savings — Joint Savings Web Application

A professional, mobile-responsive **full-stack joint savings web application** (and optional WhatsApp Business Cloud API backend) for **exactly two friends** saving together in **PKR** (`Asia/Karachi`), built on **React, TypeScript, Vite, Tailwind CSS, Fastify, Prisma ORM, and Supabase PostgreSQL**.

> **Important Scope Notice:** Dosti Savings is a transparent shared **accounting and confirmation ledger**, not an automated money transfer service. Balances update only after the other friend approves each deposit, withdrawal, or daily target change. Funds remain in your JazzCash, Easypaisa, or other wallet.

---

## Key Features

- **Private Two-Friend Authentication:** Username & password login using **Argon2id** hashing, opaque SHA-256-hashed session tokens stored in PostgreSQL (`web_sessions`), **HTTP-only cookies**, logout, and strict `401` protection on every API endpoint.
- **Premium Dark Green & White Dashboard:** Mobile-first fintech UI (Android, iPhone Safari, tablet, desktop) + installable **PWA manifest** showing all 8 real-time PostgreSQL KPIs:
  1. Combined Confirmed Savings
  2. My Total Savings
  3. Friend's Total Savings
  4. Daily Savings Target
  5. Today's Contributions
  6. Pending Deposits
  7. Total Extra Savings
  8. Remaining Savings Goal
- **Add Daily & Extra Savings:** JazzCash, Easypaisa, or Other payment methods, optional transaction reference/TID, optional note, and optional private receipt screenshot upload (Supabase Storage, signed URLs only). Extra savings remain strictly separate from daily obligations.
- **Equal Daily Target & History:** Both members share the same daily target; any change requires partner approval, and all target proposals are preserved in `target_change_requests`.
- **Shared Savings Goal:** Define a joint goal (e.g., `Rs. 100,000`) with live completion percentage and visual progress bar.
- **Approval Center:** Pending deposits, withdrawals, and target changes with **Approve / Reject** actions, self-approval blocking, and full audit logging.
- **Transaction History & CSV Export:** Filter by `Today`, `This Week`, `This Month`, `All Time`, Member, Daily/Extra/Withdrawal, Status, and search — plus safe RFC-4180 CSV download.
- **Interactive Reports & Charts (Recharts):** Combined 30-day growth area chart, individual member comparison, daily stacked bars, weekly (8 weeks), and monthly (6 months) charts powered strictly by live PostgreSQL data.
- **In-App Notifications & Daily PKT Reminders:** Notifications for deposits, approvals/rejections, target changes, withdrawals, goal updates, and daily `Asia/Karachi` reminders (default `21:00`).
- **Single-Domain Production Serving:** Fastify serves the built React frontend (`frontend/dist`) and all `/api/*` routes on **one HTTPS domain** on Render.
- **WhatsApp Optional:** No WhatsApp or Meta API credentials are required to run or deploy the web application. Existing WhatsApp webhook routes remain preserved if you connect Meta later.

---

## Database Tables (16 Total, Zero Data Loss)

All **14 original tables** are preserved untouched, plus **2 additive web tables** (`0002_web_app`):
- Core: `users` (added nullable `username`, `password_hash`, `last_login_at`), `savings_groups`, `group_members`, `savings_settings` (added nullable `savings_goal_amount`), `target_change_requests`, `target_change_approvals`, `deposits`, `deposit_approvals`, `withdrawals`, `withdrawal_approvals`, `reminders`, `audit_logs`, `webhook_events`, `conversation_sessions`
- Web: `web_sessions`, `web_notifications`

---

## Quick Start (Local Development)

> **Windows PowerShell:** Use `npm.cmd` / `npx.cmd` if `npm.ps1` is blocked.

### 1. Environment Configuration

Copy `.env.example` to `.env` (never commit `.env` to Git):

```env
DATABASE_URL="postgresql://postgres.YOUR_PROJECT_REF:YOUR_PASSWORD@YOUR_POOLER_HOST:6543/postgres?pgbouncer=true&sslmode=require"
DIRECT_URL="postgresql://postgres.YOUR_PROJECT_REF:YOUR_PASSWORD@YOUR_POOLER_HOST:5432/postgres?sslmode=require"
```

*(If your password contains `@`, `#`, `%`, `:`, or `/`, URL-encode them — e.g. `@` → `%40`.)*

### 2. Verify DB & Apply Additive Migrations Safely

```powershell
npm.cmd run db:check
npm.cmd run prisma:migrate
npm.cmd run db:check
```

### 3. Create the Two Authorized Web Accounts (First-Time Setup)

Run the safe interactive CLI — passwords are entered hidden, hashed with **Argon2id**, and never stored in plaintext. Existing savings records are preserved:

```powershell
npm.cmd run setup:web-users
```

### 4. Build & Run Locally

**Option A — Single server (exact production mode):**
```powershell
npm.cmd run build
npm.cmd start
```
Open: **http://localhost:3000**

**Option B — Hot-reload dev mode (two terminals):**
```powershell
# Terminal 1 (Backend API on :3000)
npm.cmd run dev

# Terminal 2 (Vite React UI on :5173 with /api proxy)
npm.cmd run dev:frontend
```
Open: **http://localhost:5173**

---

## Deploy to Render (Single HTTPS Domain)

1. Push your project to a **private GitHub repository** (confirm `.env` is excluded by `.gitignore`).
2. In [Render](https://render.com/), click **New → Blueprint** and select your repo (`render.yaml` is pre-configured).
3. Add these environment variables in Render (**WhatsApp variables are NOT required**):
   - **Required:**
     - `DATABASE_URL` (Supabase Transaction pooler, port `6543`, `?pgbouncer=true&sslmode=require`)
     - `DIRECT_URL` (Supabase Session pooler, port `5432`, `?sslmode=require`)
   - **Optional (private receipt uploads in Supabase Storage, bucket `public = false`):**
     - `SUPABASE_URL`
     - `SUPABASE_SERVICE_ROLE_KEY`
     - `SUPABASE_RECEIPTS_BUCKET` (`dosti-receipts`)
   - **Optional (protected `/api/admin/*` routes):**
     - `ADMIN_API_KEY` (24+ random chars)
   - **Optional (only if later connecting Meta WhatsApp Cloud API):**
     - `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `REMINDER_TEMPLATE_NAME`, `REMINDER_TEMPLATE_LANG`
4. Click **Apply / Deploy**. Render automatically:
   - Installs backend + frontend dependencies
   - Generates Prisma Client, compiles TypeScript, and builds `frontend/dist`
   - Runs `prisma migrate deploy` (safe additive migration)
   - Starts Fastify on `0.0.0.0:$PORT` and monitors `/health`
5. Once live, open your permanent HTTPS URL: `https://YOUR_SERVICE.onrender.com` and sign in with your two friend accounts.

---

## Verification & Tests

```powershell
# Backend typecheck & build
npm.cmd run typecheck
npm.cmd run build:backend

# Frontend typecheck & production build
npm.cmd run build:frontend

# All unit & API tests (Argon2id auth, full 12-step web workflow, calculations, reminders, security, webhook dedupe)
npm.cmd run test:unit

# Real PostgreSQL integration tests (use a disposable TEST_DATABASE_URL, never production)
$env:TEST_DATABASE_URL="postgresql://..."
npm.cmd run test:integration
```
