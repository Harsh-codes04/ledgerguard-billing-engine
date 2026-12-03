# LedgerGuard — Final Project Demonstration Guide

## Pre-Demo Checklist
1. Ensure backend environment variables are configured in `server/.env` (or Render dashboard): `MONGO_URI`/`MONGODB_URI`, `JWT_PRIVATE_KEY_BASE64`, `JWT_PUBLIC_KEY_BASE64`, `CLIENT_URL`, and `REDIS_URL` (needed only for the `Mark Paid` / Checkout Simulator settlement step).
2. Ensure frontend `VITE_API_URL` points to the backend `/api` URL (on Vercel or `http://localhost:5000/api` locally).
3. Optional demo dataset (non-destructive): `npm run demo:seed --workspace server -- --workspace "Gift Shop"`.

---

## Step-by-Step Live Walkthrough (5–7 Minutes)

### 1. Multi-Tenant Authentication & Isolation (Week 1)
- Sign in to your workspace (or register a new organization at `/register`).
- Point out the **Active Workspace** badge in the sidebar, RBAC role pill (`OrgAdmin` / `BillingManager` / `Auditor`), and click **Team** (as `OrgAdmin`) to show workspace-scoped role management.
- Explain that the backend extracts `req.tenantId` exclusively from the RS256-signed HTTP-only cookie and routes queries to `ledgerguard_<tenantId>`.

### 2. Zero-Knowledge Browser Vault (Week 4)
- Click **Demo Vault: Locked** in the top header and enter a 12+ character passphrase to derive PBKDF2-SHA256 (`310,000` iterations) AES-GCM and HMAC keys in browser RAM.
- Open **Customers** (`/customers`) and create a new customer—show the **ZK Encrypted** badge and note that the server only receives `encryptedEnvelope` + `"Encrypted Customer"`.
- Lock the vault to show the customer name immediately masks back to `"Encrypted Customer (Unlock Vault to view)"`, then unlock again to decrypt client-side.

### 3. Metered Plans, Recurring Subscriptions & Cloudify Simulator (Weeks 1–3)
- Open **Plans & Metering** (`/plans`) to review unit pricing in paise/INR.
- Open **Invoices** (`/invoices`):
  - Use the **Cloudify Metering Simulator** to send a simulated `cloudify-api-gateway` usage event.
  - Click **Replay last** and submit again to demonstrate **idempotent replay** (quantity does not double-count).
  - Add a monthly entry in **Customer Plan Subscriptions** and click **Run Monthly Cycle** to bill active subscriptions once per period.
  - Set a **Due** date and click **Generate Invoice**.

### 4. Checkout Simulator, Rollback State Resiliency & Real-Time Updates (Weeks 2–3)
- Click **Mark Sent** on the draft invoice, then open **Checkout Sim** (Razorpay Sandbox Simulator).
- First click **Simulate Mid-Flight Failure & ACID Rollback** to verify the UI handles and displays transaction rollback state (`Invoice remains "sent" with 0 ledger entries written`).
- Then click **Simulate Payment** to settle the invoice using an `Idempotency-Key`, Redis mutex, and MongoDB transaction. *(Requires `REDIS_URL` and replica-set MongoDB.)*
- Open **Overview** (`/`) to show the 6-month **Chart.js** stacked bar chart, **Active Resource Expenditures & Tier Limits** chart/progress bars, isolated DB latency badge, and live Socket.IO indicator, plus **Payment Ledger** (`/payments`).

### 5. RSA Payload Signing, Webhooks Simulator & Audit Hash Chain (Week 4)
- Open **Webhooks** (`/webhooks`), register an endpoint, and click **Simulate Delivery** to inspect the HMAC-SHA256 `X-LedgerGuard-Signature` header and simulated payload.
- Open **Audit Ledger** (`/audit`) to view every workspace action, **RSA Verified** payload signature badges, `X-Request-ID` traces, and click **Verify Hash Chain** to verify SHA-256 continuity from `GENESIS` to head.
