# Week 2 Progress Write-up

**Project:** LedgerGuard: Dynamic Multi-Tenant Zero-Knowledge Billing Engine  
**Stack:** MERN (MongoDB, Express, React, Node.js) + Redis  
**Status:** Completed  

## Work Completed

- Implemented tenant-isolated database routing (`ledgerguard_<tenantId>` on the configured MongoDB cluster, plus optional static dedicated-cluster URI mapping via `TENANT_CLUSTER_URI_MAP`) in `server/src/config/tenantConnectionManager.js`.
- Built atomic simulated invoice settlement (`PATCH /api/invoices/:invoiceId/status`) using `Idempotency-Key` SHA-256 hashing, Redis distributed locks (`acquirePaymentLock`), and MongoDB replica-set multi-document transactions (`Invoice` + immutable `LedgerEntry`).
- Added unique ledger indexes (`{ tenantId, idempotencyKeyHash }` and `{ tenantId, invoiceId, eventType }`) and built the `PaymentLedgerPage` UI.
- Added `server/scripts/verifyTenantIsolation.js` to validate database isolation and parallel connection pool reuse on disposable databases.

## Results

- Duplicate payment attempts with the same `Idempotency-Key` replay cleanly without creating duplicate `LedgerEntry` documents; failed transactions roll back atomically.
- RBAC prevents `Auditor` accounts from mutating billing records while allowing `OrgAdmin` and `BillingManager` access.

## Plan for Next Week

- Implement tenant-scoped 6-month historical billing & usage analytics with Chart.js.
- Add authenticated Socket.IO tenant rooms for real-time workspace refreshes.
