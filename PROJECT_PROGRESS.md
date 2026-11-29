# Project progress

Updated to match the four-week assignment plan. The last deployment details below are based on the project owner's messages and have not been checked against the live services during this update.

## Week 1 — Provisioning, authentication, and layout

- **Implemented:** MERN monorepo, workspace registration and login, RS256-signed JWT sessions, role checks, and a responsive React workspace dashboard.
- **Implemented:** each workspace routes to its own MongoDB database and Mongoose connection by default. Dedicated cluster URIs can be assigned through backend environment settings.
- **Limit:** the server does not provision new Atlas clusters automatically.

## Week 2 — Idempotent payment ledger

- **Implemented:** simulated invoice settlement uses a Redis lock, a MongoDB transaction, and unique ledger indexes. The payment ledger screen lists saved settlement events.
- **Implemented:** billing mutations are restricted to OrgAdmin and BillingManager. Auditor remains read-only.
- **Required to demo settlement:** configure `REDIS_URL`; use MongoDB Atlas or another MongoDB replica set with transaction support. This is a simulator, not a connection to a payment provider.
- **Isolation review:** a verification script checks two disposable tenant databases, confirms that records stay separate, and now checks parallel connection reuse. It was not run against production data.

## Week 3 — Analytics and real-time updates

- **Implemented:** MongoDB aggregation returns a six-period billing and usage summary; the React dashboard displays collection history with Chart.js.
- **Implemented:** Socket.IO checks the HTTP-only RS256 session, places a client only in its authenticated tenant room, and sends data-free update notices after successful changes.
- **Next check:** deploy the latest backend and client, then verify the Live indicator and dashboard refresh from a second browser session in the same workspace.

## Week 4 — Cryptography and deployment

- **Implemented:** the backend signs and validates RS256 JWT sessions; request IDs are attached to HTTP responses and backend logs.
- **Still limited:** request JSON bodies are not individually signed. The Web Crypto vault remains a diagnostic demo, and customer and invoice data are not encrypted with it yet.
- **Reported deployment:** the client is on Vercel, the API is on Render, and the owner last confirmed that MongoDB Atlas was connected. Recheck `/api/health` after deploying changes.

## Remaining work

- Add and verify `REDIS_URL` in the Render backend environment before demonstrating payment settlement.
- Run the isolation script only with a disposable MongoDB test database.
- The real payment gateway, automatic Atlas cluster provisioning, encrypted customer/invoice storage, and hash-chained audit log are not implemented in this release.
- Keep MongoDB and Redis credentials in backend environment settings, never in Git or Vercel client variables.

## Progress tracker

The tracker screenshots shared earlier showed the project and repository linked and both weekly write-ups submitted. The daily-commit counter in those screenshots may be out of date; use the tracker itself for the current count. Do not backdate commits.
