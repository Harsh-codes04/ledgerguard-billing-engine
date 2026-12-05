# LedgerGuard — Project Documentation

## 1. System Overview
LedgerGuard is a multi-tenant SaaS billing engine built on the **MERN** stack (MongoDB, Express 5, React 19, Node.js 24) with **Redis**, **Socket.IO**, **Chart.js**, and the **Web Crypto API**.

## 2. Architecture Boundaries
- **Central Control Plane (`MONGO_URI` / `MONGODB_URI`):**
  - Models: `Tenant`, `User`, `SigningKey`.
  - Responsibilities: Organization registration, `bcryptjs` password hashing, RS256 JWT issuance/verification (`ledgerguard-api` / `ledgerguard-client`), RBAC (`OrgAdmin`, `BillingManager`, `Auditor`), and per-session RSA public-key registration for request-body verification.
- **Tenant Data Plane (`tenantConnectionManager.js`):**
  - Models: `Customer`, `Plan`, `Subscription`, `UsageEvent`, `UsageRecord`, `Invoice`, `LedgerEntry`, `AuditEvent`, `WebhookEndpoint`.
  - Default routing creates/connects to an isolated database `ledgerguard_<tenantId>` on the configured MongoDB cluster. Static external cluster URIs can be configured server-side via `TENANT_CLUSTER_URI_MAP` or `TENANT_CLUSTER_URI_<TENANT_ID>`. Automatic MongoDB Atlas cluster provisioning via the Atlas Administration API is **not** implemented.
  - Connection failure fails closed with HTTP `503` and never falls back to the central database or another tenant's database.

## 3. Core API Reference

| Endpoint Group | Routes | Auth & Roles | Purpose |
| --- | --- | --- | --- |
| **Health** | `GET /api/health` | Public | Control DB status, Redis flag, tenant connection pool stats |
| **Auth & Team** | `POST /api/auth/register-tenant`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/signing-key`, `GET /api/auth/team`, `POST /api/auth/invite`, `PATCH /api/auth/workspace-tier` | RS256 JWT cookie/bearer (`team`, `invite`, `workspace-tier`: `OrgAdmin`) | Workspace provisioning, sessions, RSA signing key registration, team invites, and plan tier switching |
| **Customers** | `GET /api/customers`, `POST /api/customers`, `DELETE /api/customers/:customerId` | Mutations: `OrgAdmin`, `BillingManager` | Tenant-isolated customers; supports optional `encryptedEnvelope` |
| **Plans** | `GET /api/plans`, `POST /api/plans`, `PATCH /api/plans/:planId/status` | Mutations: `OrgAdmin`, `BillingManager` | Metered rate cards in integer paise with archive/reactivate lifecycle |
| **Subscriptions** | `GET /api/subscriptions`, `POST /api/subscriptions`, `PATCH /api/subscriptions/:id/status`, `POST /api/subscriptions/run-cycle` | Mutations: `OrgAdmin`, `BillingManager` | Monthly recurring billing schedules & idempotent cycle runner |
| **Usage** | `GET /api/usage`, `GET /api/usage/events`, `POST /api/usage`, `POST /api/usage/ingest`, `DELETE /api/usage/:usageId` | Mutations: `OrgAdmin`, `BillingManager` | Manual usage logging & idempotent event-ID metered ingestion |
| **Invoices & Settlement** | `GET /api/invoices`, `POST /api/invoices`, `PATCH /api/invoices/:invoiceId/status`, `POST /api/invoices/:invoiceId/simulate-rollback` | Mutations: `OrgAdmin`, `BillingManager` | Draft compilation with Net-15/custom `dueDate`, `sent` transitions, Redis-locked transactional `paid` simulator, and ACID rollback verification demo |
| **Ledger & Analytics** | `GET /api/ledger`, `GET /api/analytics/summary` | Any authenticated workspace role | Payment settlement history, 6-period Chart.js aggregation, current-period resource expenditure breakdown, tier limits, and isolated DB query latency |
| **Audit Ledger** | `GET /api/audit`, `GET /api/audit/verify` | Any authenticated workspace role | Hash-chained audit log & SHA-256 chain integrity verification |
| **Webhooks (Simulator)** | `GET /api/webhooks`, `POST /api/webhooks`, `POST /api/webhooks/:id/test`, `DELETE /api/webhooks/:id` | Mutations: `OrgAdmin`, `BillingManager` | Webhook endpoint registry & simulated HMAC-SHA256 local delivery |

## 4. Cryptography & Security Design
1. **RS256 JWT Authentication:** Asymmetric 2048-bit RSA keys (`JWT_PRIVATE_KEY_BASE64`, `JWT_PUBLIC_KEY_BASE64`) sign HTTP-only session cookies and authenticate REST + Socket.IO handshakes.
2. **RSA Request-Payload Signature Verification:** The React client generates an in-memory 2048-bit `RSASSA-PKCS1-v1_5` SHA-256 keypair, registers the SPKI public key at `POST /api/auth/signing-key`, and signs every mutating request (`X-Payload-Signature`, `X-Payload-Timestamp`, `X-Payload-Nonce`, `X-Payload-Key-Id`). The server verifies the raw body digest, key ownership, 5-minute timestamp window, and nonce uniqueness.
3. **Tamper-Evident Audit Ledger:** Every mutation writes an `AuditEvent` chained via `prevHash` -> `entryHash = SHA256(...)`, verifiable via `GET /api/audit/verify`.
4. **Client-Side Zero-Knowledge Vault:** Uses PBKDF2-SHA256 (`310,000` iterations) from the tenant's `vaultSalt` to derive in-memory AES-GCM-256 + HMAC-SHA256 keys. When unlocked, newly created customers and invoices encrypt sensitive names/emails/metadata client-side inside `encryptedEnvelope` and attach SHA-256 `amountCommitment` digests on invoices. Legacy/demo records created while locked remain plaintext for backward compatibility.

## 5. Simulators & External Prerequisites
- **Cloudify Metering Simulator:** Simulates Cloudify Storage and API Gateway metered events (`POST /api/usage/ingest` with `simulated: true`) without external Cloudify credentials.
- **Razorpay / Payment Checkout Simulator:** Simulates customer checkout (`UPI`, `Card`, `NetBanking`) and settlement using an `Idempotency-Key`, Redis lock (`REDIS_URL`), and MongoDB replica-set transaction. No real payment gateway charges occur.
- **Webhook Delivery Simulator:** Generates signed HMAC-SHA256 delivery previews locally without making outbound HTTP requests.
