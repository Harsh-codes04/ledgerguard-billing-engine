# Week 4 Progress Write-up

**Project:** LedgerGuard: Dynamic Multi-Tenant Zero-Knowledge Billing Engine  
**Stack:** MERN + Web Crypto API + Node.js `node:crypto` + Socket.IO  
**Status:** Completed  

## Work Completed

- Added browser-generated 2048-bit RSA request-payload signing (`client/src/crypto/payloadSigner.js`, registered via `POST /api/auth/signing-key`) and backend signature/timestamp/nonce verification (`server/src/middleware/payloadSignatureMiddleware.js`).
- Implemented the tamper-evident SHA-256 hash-chained `AuditEvent` ledger (`server/src/services/auditService.js`, `GET /api/audit`, `GET /api/audit/verify`) and live `AuditLedgerPage.jsx`.
- Implemented the `WebhooksPage.jsx` sandbox simulator (`WebhookEndpoint.js`, `routes/webhooks.js`) with HMAC-SHA256 delivery header generation.
- Activated additive client-side Zero-Knowledge AES-GCM-256 encryption (`encryptedEnvelope`) and SHA-256 `amountCommitment` for customers and invoices created while the browser Vault is unlocked, preserving full compatibility with existing plaintext demo records.
- Added `OrgAdmin` workspace Team & RBAC invitation UI (`TeamModal.jsx`), `CustomersPage`/`PlansPage` Socket.IO subscriptions, automated unit tests (`node --test`), and final internship deliverables (`README.md`, `PROJECT_DOCUMENTATION.md`, `PROJECT_REPORT.md`, `FINAL_DEMO_GUIDE.md`, and `LedgerGuard_Presentation.pptx`).

## Results

- All backend unit test suites (`usageIngestionAndDueDate.test.js` and `securityAndBilling.test.js`) and the Vite client production build pass cleanly.
- Verified hash-chain tamper detection, RSA payload signature verification, idempotent event ingestion, and client-side AES-GCM encryption envelopes.
