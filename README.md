# LedgerGuard

LedgerGuard is a multi-workspace billing engine for managing customers, metered usage, billing plans, and invoices with tenant-isolated database storage.

---

## Architecture & Multi-Tenant Database Isolation

LedgerGuard operates with a clear boundary between the **Central Control Plane** and the **Tenant Data Plane**:

### 1. Central Control Plane
- **Models**: `Tenant`, `User`
- **Database**: Central MongoDB database (`MONGO_URI`, e.g. `ledgerguard`).
- **Function**: Handles organization registration, RS256 JWT authentication, workspace activation, and role-based access control (`OrgAdmin`, `BillingManager`, `Auditor`).
- **Security**: The authenticated session extracts the verified `tenantId` from the cryptographically signed RS256 token. The backend **never** accepts a tenant ID or database URI from client query parameters, request bodies, or headers.

### 2. Tenant Data Plane
- **Models**: `Customer`, `Plan`, `UsageRecord`, `Invoice`, `LedgerEntry`
- **Database**: Handled dynamically by the server-side `tenantConnectionManager` based strictly on `req.tenantId`.
- **Isolation Modes**:
  1. **Same-Cluster Isolated Database Mode (Default Demo Mode)**:
     - Automatically routes each organization to its own isolated database: `ledgerguard_<tenantId>` on the configured MongoDB cluster. The name stays under Atlas' database-name limit.
     - Each workspace has its own connection pool, isolated database namespace, and dedicated collection instances.
     - Keeps MongoDB credentials completely out of browser code and out of plaintext tenant records.
  2. **Dedicated Cluster Mode**:
     - Route specific enterprise organizations to external dedicated MongoDB Atlas clusters via server-side environment configuration:
       - `TENANT_CLUSTER_URI_MAP='{"<tenantId>": "mongodb+srv://user:pass@cluster.mongodb.net/tenant_db"}'`
       - Or per-tenant environment variable: `TENANT_CLUSTER_URI_<TENANT_ID>=mongodb+srv://...`
- **Failure Containment**: If a tenant database connection fails, the connection manager rejects the request with HTTP 503 and **never** falls back to the central database or another tenant's data.
- **Graceful Shutdown**: All tenant connection pools and the central connection close cleanly when `SIGINT` or `SIGTERM` signals are received.

### What Is and Isn't Isolated

| Data / Component | Location | Isolation Level |
| --- | --- | --- |
| Customers | Tenant Database | Fully isolated in tenant database connection |
| Billing Plans & Rates | Tenant Database | Fully isolated in tenant database connection |
| Metered Usage Records | Tenant Database | Fully isolated in tenant database connection |
| Invoices & Line Items | Tenant Database | Fully isolated in tenant database connection |
| Tenant Organizations | Central Database | Shared control plane |
| User Accounts & Passwords | Central Database | Shared control plane (scoped via `tenantId`) |
| RS256 JWT Verification | Central Server | Cryptographically verified on server |
| Payment ledger entries | Tenant Database | Unique per request key and invoice event |

### Payment safety and analytics

- Only workspace admins and billing managers can create or change billing records. Auditors can read them.
- Marking a sent invoice as paid is a simulator action; it does not contact a payment provider.
- Each simulated payment needs Redis and a MongoDB replica set (MongoDB Atlas supports transactions). Redis briefly locks that invoice, while a MongoDB transaction updates the invoice and writes one ledger entry together. A unique index prevents a second payment event for the same invoice.
- The payment endpoint requires an `Idempotency-Key`. The client reuses the same key if it retries after a network error; the server stores only a SHA-256 hash of that key.
- The dashboard shows invoice totals and collection history for six billing periods, plus metered usage for the selected month. All analytics queries run against the authenticated workspace database.
- Redis is used only for payment processing. The rest of the app remains available when Redis is not configured; payment attempts then return a clear setup message.

For local payment testing, run a Redis-compatible service and set `REDIS_URL` in `server/.env`. For Render, create a Redis/Key Value instance and add its private connection URL as the `REDIS_URL` environment variable on the backend service. Never put this URL in the React/Vercel environment.

### Live updates and request tracing

- The API starts a Socket.IO server alongside Express. A browser connection must present the same HTTP-only RS256 session cookie used by the REST API; the server checks the account and active workspace before joining the matching tenant room.
- Billing changes publish small refresh events to that workspace room. The event does not include customer names, invoice totals, or other billing data; the React client reloads the data through its authenticated API calls.
- The dashboard uses Chart.js for the six-period collection view. HTTP requests receive an `X-Request-ID`, and the backend includes it in logs and in unexpected-error responses.

> [!NOTE]
> **Atlas Cluster Provisioning Constraint**: Mongoose connects to MongoDB clusters, but does not provision new Atlas clusters by itself. Automatic provisioning of separate Atlas clusters on the fly requires MongoDB Atlas Administration API integration (Atlas Organization ID, Project ID, and Programmatic API Public/Private Keys), which are not stored or configured in this repository. Dedicated clusters can be mapped via server-side environment variables as described above.

---

## Migration Considerations for Existing Data

Prior to this milestone, customer, plan, usage, and invoice records were stored in the central database with `tenantId` filtering.

- **Preservation of Existing Records**: Existing records in your central database are **never** deleted, altered, or silently hidden.
- **Automatic First-Connect Sync**: On the first successful connection to a tenant database, the server copies that tenant's legacy records from the central database using insert-only upserts. The copy is marked complete only after all collections have copied successfully; a failed or partial copy can be retried.
- **Dedicated Migration CLI Utility**: You can inspect or explicitly run a migration of all legacy workspace data:
  ```powershell
  # Read-only report (the default):
  npm run migrate:legacy --workspace server

  # Copy missing records (central records remain intact):
  npm run migrate:legacy --workspace server -- --execute
  ```

## Preparing a Manager Demo

The optional demo seeder creates three sample customers, three metered plans, three months of usage and invoices, and payment-ledger entries for paid invoices. The sample names end in “Demo” and every sample record is tagged `manager-demo-v1`.

Run the seeder from the project folder after setting `MONGO_URI` in `server/.env`:

```powershell
# Add the demo records when this workspace has no billing data yet:
npm run demo:seed --workspace server -- --workspace "Gift Shop"

# Replace the workspace's billing records with the demo set:
npm run demo:seed --workspace server -- --workspace "Gift Shop" --replace-existing --confirm-workspace "Gift Shop"
```

If Node reports `querySrv ECONNREFUSED` but the Atlas SRV lookup works in `nslookup`, set a resolver for the current PowerShell session and rerun the command:

```powershell
$env:LEDGERGUARD_DNS_SERVERS = "8.8.8.8"
npm run demo:seed --workspace server -- --workspace "Gift Shop" --replace-existing --confirm-workspace "Gift Shop"
Remove-Item Env:LEDGERGUARD_DNS_SERVERS -ErrorAction SilentlyContinue
```

The replacement command clears only that workspace's customers, plans, usage, invoices, and payment-ledger entries, then adds the sample set in one MongoDB transaction. It does not remove workspace users or settings. It requires the exact workspace name twice so an accidental run cannot clear another workspace. The connected MongoDB account needs write access to the tenant database and the cluster must support transactions. Local standalone MongoDB is not sufficient; use the same Atlas `MONGO_URI` configured in Render, including the central database name in its path (for example, `/ledgerguard`), in `server/.env` for this script.

To remove only the inserted demo records later, leaving any subsequently added records alone:

```powershell
npm run demo:clean --workspace server -- --workspace "Gift Shop" --confirm-demo-batch manager-demo-v1
```

Both commands select the tenant database from the authenticated workspace record and never accept a database URI from the command line.

---

## Local Development & Setup

### Prerequisites
- Node.js 20 or newer
- MongoDB Atlas, or a local MongoDB replica set if testing invoice payments
- Redis for the simulated payment flow

### 1. Install Dependencies
```powershell
npm install
```

### 2. Configure Environment Files
```powershell
Copy-Item server/.env.example server/.env
Copy-Item client/.env.example client/.env
```

Set `MONGO_URI` in `server/.env`. The MongoDB user needs access to the central database and permission to read/write each workspace database created by the server. Add a working `REDIS_URL` to use the payment simulator. Generate your RSA key pair from the project root:
```powershell
npm run keys:generate --workspace server
```
Copy the printed `JWT_PRIVATE_KEY_BASE64` and `JWT_PUBLIC_KEY_BASE64` into `server/.env`.

For a Render deployment, keep `MONGO_URI`, `REDIS_URL`, and both JWT key values in the backend service's environment settings. Set `CLIENT_URL` to the deployed Vercel origin. The Vercel client only needs `VITE_API_URL` pointing to the Render API's `/api` base.

### 3. Verify Tenant Isolation
The verification command writes temporary workspaces and customer records, then removes them and the temporary tenant databases. Set `ISOLATION_TEST_MONGO_URI` in `server/.env` to a disposable test cluster first. The script refuses to run without that variable and an explicit write flag. Do not point it at production data.
```powershell
npm run verify:isolation --workspace server -- --allow-write
```

### 4. Start the Application
Run the API in one terminal:
```powershell
npm run dev:server
```

Run the React frontend in another:
```powershell
npm run dev:client
```
Open `http://localhost:5173` in your browser.

---

## Building for Production

Build the client application:
```powershell
npm run build
```
Verify backend isolation and run performance/crypto benchmarks:
```powershell
npm run verify:isolation --workspace server -- --allow-write
npm run benchmark --workspace server
```

## Current Scope

- The default tenant mode creates a separate database (`ledgerguard_<tenantId>`) and Mongoose connection for each workspace on the configured MongoDB cluster. Dedicated Atlas clusters can be selected through server-only URI mappings (`TENANT_CLUSTER_URI_MAP`), but this project does not automatically provision new clusters through the Atlas Administration API.
- **Metered Usage, Subscriptions & Checkout:** Supports manual usage logging, idempotent metered usage event ingestion (`POST /api/usage/ingest` with a clearly labeled Cloudify Metering Simulator), monthly recurring subscriptions (`POST /api/subscriptions/run-cycle`), invoice `dueDate`/overdue tracking, and a clearly labeled Razorpay Customer Checkout Simulator (`Idempotency-Key` + Redis lock + MongoDB transaction). Live payment settlement still requires `REDIS_URL` and a replica-set MongoDB (such as MongoDB Atlas).
- **Cryptography & Zero-Knowledge Vault:** RS256-signed JWTs authenticate REST and Socket.IO sessions; mutating requests from the browser also sign the canonical request body with a session-registered 2048-bit RSA key (`X-Payload-Signature`, `X-Payload-Timestamp`, `X-Payload-Nonce`, `X-Payload-Key-Id`). Every billing mutation appends to a verifiable SHA-256 hash-chained `AuditEvent` log (`/audit`). When the Web Crypto Vault is unlocked, newly created customers and invoices encrypt sensitive names, emails, and metadata client-side inside `encryptedEnvelope` (AES-GCM-256 + HMAC-SHA256 blind index + SHA-256 `amountCommitment`), while legacy/demo records created while locked remain plaintext.
- **Webhooks Simulator & Deliverables:** Registered workspace webhook endpoints generate local HMAC-SHA256 signed delivery previews without external network calls. Complete documentation, report, presentation deck, and demo guide are located in `docs/`.
