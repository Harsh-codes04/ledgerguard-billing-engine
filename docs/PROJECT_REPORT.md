# Internship Project Report
## LedgerGuard: Dynamic Multi-Tenant Zero-Knowledge Billing Engine

**Submitted by:** Harsh Chendake (`Associate L1. Intern` — Web Development)  
**Organization:** Infotact Solutions (Ref. No.: `ITS/WEB/1576`)  
**Technology Stack:** MongoDB, Express 5, React 19, Node.js 24, Redis, Socket.IO, Chart.js, Web Crypto API  

---

## 1. Abstract
Modern SaaS platforms require strict isolation between customer workspaces, resilient billing ledgers that prevent duplicate charges under network retries, and strong cryptographic guarantees over sensitive tenant data. **LedgerGuard** is a full-stack multi-tenant billing engine engineered with physical database-per-tenant connection routing, RS256 session authentication, RSA request-payload signature verification, Redis-locked transactional payment settlement, idempotent metered usage ingestion, recurring subscription cycles, SHA-256 hash-chained audit logging, and optional client-side AES-GCM-256 zero-knowledge encryption envelopes.

## 2. Project Objectives
1. Enforce strict multi-tenant data isolation using server-derived tenant contexts and dedicated Mongoose database connections per workspace.
2. Prevent double-billing and partial payment updates through unique idempotency keys, distributed Redis locks, and MongoDB multi-document ACID transactions.
3. Provide complete billing workflows: plans, customers, recurring subscriptions, idempotent metered usage ingestion (with a Cloudify simulator), invoice due dates, overdue detection, and a customer checkout simulator.
4. Deliver historical billing and usage analytics with Chart.js and real-time multi-session updates via Socket.IO.
5. Implement layered cryptographic security: RS256 JWT auth, RSA request-body signature verification, a verifiable SHA-256 audit hash chain, and browser-side Web Crypto encryption (`encryptedEnvelope`).

## 3. System Architecture
LedgerGuard separates the **Central Control Plane** (`Tenant`, `User`, `SigningKey`) from the **Tenant Data Plane** (`Customer`, `Plan`, `Subscription`, `UsageEvent`, `UsageRecord`, `Invoice`, `LedgerEntry`, `AuditEvent`, `WebhookEndpoint`).

- **Tenant Routing (`tenantConnectionManager.js`):** Each workspace connects to `ledgerguard_<tenantId>` on the cluster (staying within Atlas's 38-byte database-name limit) or a static dedicated cluster URI mapped via server environment variables. Failing connections return HTTP `503` without fallback.
- **Request Pipeline:** `helmet` -> `cors` -> `X-Request-ID` UUID tracing -> `morgan` -> `express.json` (with raw-body capture) -> `authMiddleware` (RS256 JWT) -> `verifyPayloadSignatureMiddleware` (RSA-SHA256 body verification) -> `authorizeRoles` (RBAC) -> `tenantDbMiddleware`.

## 4. Key Implemented Modules
1. **Authentication, RBAC & Team Management:** Organization registration in a MongoDB transaction, `bcryptjs` (cost 12), RS256 HTTP-only cookie JWTs, and `OrgAdmin` invitations for `BillingManager` and read-only `Auditor` roles.
2. **Idempotent Usage Ingestion & Cloudify Simulator:** `UsageEvent` deduplicates metered usage by `(tenantId, eventId)` and atomically increments `UsageRecord.quantity` via `$inc`, with compensation rollback on failure.
3. **Subscriptions & Invoice Lifecycle:** Monthly `Subscription` schedules with an idempotent cycle runner (`POST /api/subscriptions/run-cycle`), `dueDate` / `sentAt` tracking, overdue status detection, CSV export, and a Razorpay Checkout Simulator modal.
4. **Transactional Payment Ledger & Rollback Resiliency:** `PATCH /api/invoices/:invoiceId/status` (`paid`) requires an `Idempotency-Key`, acquires a Redis mutex (`SET NX PX`), updates `Invoice` and creates an immutable `LedgerEntry` inside one MongoDB replica-set transaction. `POST /api/invoices/:invoiceId/simulate-rollback` demonstrates mid-flight abort & ACID rollback in the Checkout Simulator UI.
5. **Analytics, Resource Limits & Real-Time Updates:** Six-month MongoDB aggregation + current-period resource expenditure breakdown and tier quota limits feeding two Chart.js visualizations (`BillingHistoryChart` & `ResourceBreakdownChart`), paired with Socket.IO tenant rooms emitting data-free `workspace:changed` notifications.
6. **Zero-Knowledge Vault, Audit Chain & Webhook Sandbox:** PBKDF2-SHA256 (`310,000` iterations) + AES-GCM-256 + HMAC-SHA256 blind indexing (`zkVault.js`), SHA-256 `amountCommitment`, `AuditEvent` hash-chain verification (`GET /api/audit/verify`), and an HMAC-SHA256 webhook delivery simulator.

## 5. Verification & Test Results
- **Backend Automated Unit Tests (`node --test`):**
  - `server/tests/usageIngestionAndDueDate.test.js`: **4/4 passed** (event accumulation, idempotent `eventId` replay, 409 conflict/invoice-lock checks, tenant isolation, Net-15/date parsing).
  - `server/tests/securityAndBilling.test.js`: **6/6 passed** (recurring subscription idempotency, SHA-256 audit hash-chain tamper detection, 2048-bit RSA request-payload verification & tamper/expiry rejection, AES-GCM envelope validation, ACID transaction rollback simulation, tier utilization limits).
- **Crypto & Audit Benchmark (`npm run benchmark --workspace server`):** 2048-bit RSA payload verification averaged **0.651 ms** (p95 **1.098 ms** over 100 runs); 1,000-event SHA-256 audit chain verification completed in **38.92 ms**.
- **Frontend Production Build (`npm run build`):** Built cleanly with Vite (1,633 modules into `client/dist/`).
- **Static & Syntax Verification (`node --check`):** Passed across all server modules.
- **Note on External Dependencies:** Payment settlement requires `REDIS_URL` and a MongoDB replica set (Atlas) at runtime; live Cloudify, Razorpay, and outbound webhook calls are intentionally represented by clearly labeled simulators.

## 6. Conclusion
LedgerGuard satisfies the internship objectives and functional deliverables, combining strict multi-tenant isolation, resilient transactional billing, and verifiable client- and server-side cryptography in a responsive MERN web application.
