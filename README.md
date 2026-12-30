# MedRelay — Emergency Ambulance Dispatch System

[Live health check](https://medrelay-backend.vercel.app/api/v1/health) · [Public API Documentation](https://www.postman.com/galib-8590481/medrelay-public-api-documentation/documentation/44251777-7866ac2c-9506-4d86-8899-df09322aedff) · [API registry](docs/api.md) · [Postman collection](docs/postman/MedRelay.postman_collection.json) · [Permissions and states](docs/business-rules.md) · [Submission guide](docs/submission.md)

MedRelay is a coursework sandbox. A patient requests transport, an administrator triages and allocates a vehicle, and a driver records pickup and delivery. The central problem is preventing two dispatchers from allocating the same resource while keeping payment off the emergency response path. Do not use this demo for real emergencies or patient records.

## Architecture and roles

Node.js 24 runs TypeScript and Express on Vercel. Requests pass through security headers, CORS, rate limits and route-level authentication. Zod validates inputs. Services use Prisma with PostgreSQL on Neon. Google handles identity, Gmail SMTP delivers account messages, Stripe handles sandbox checkout and optional Upstash Redis accelerates directory reads.

| Role    | Scope                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------- |
| Patient | Register, edit personal profile, request help, track own trips and pay own invoice                    |
| Driver  | Report position and availability, respond to own assignments, select destination and advance trip     |
| Admin   | Manage accounts, fleet and hospitals, triage, dispatch, inspect payments, statistics and audit events |

### Data model

```mermaid
erDiagram
 User ||--o{ OAuthAccount : links
 User ||--o{ RefreshSession : opens
 User ||--o{ AuthToken : receives
 User ||--o| DriverProfile : has
 User ||--o{ EmergencyRequest : requests
 User ||--o{ Dispatch : allocates
 User |o--o{ AuditLog : acts
 Ambulance |o--o| DriverProfile : paired
 EmergencyRequest ||--o{ Dispatch : attempts
 DriverProfile ||--o{ Dispatch : receives
 Ambulance ||--o{ Dispatch : serves
 Dispatch ||--o| Trip : starts
 Hospital |o--o{ Trip : receives
 Trip ||--o{ TripStatusHistory : records
 Trip ||--o| Invoice : generates
 Invoice ||--o{ Payment : attempts
 Payment |o--o{ StripeWebhookEvent : reconciles
 AuthRateBucket {
   string key
 }
```

See [Prisma schema](prisma/schema.prisma) for exact fields, indexes and foreign keys. AuthRateBucket stores shared throttling counters independently of accounts. Audit queries omit metadata. Statistics group emergencies and trips by status, non-deleted ambulances by status, drivers with active non-deleted accounts by status and payment attempts by status and currency. Amounts are summed in minor units. Missing groups mean zero. Pending attempts are not revenue.

## Dispatch and billing

1. Create a request with coordinates and contact information. An admin assigns CRITICAL, HIGH, MEDIUM or LOW priority.
2. Recommendations use Haversine distance and driver GPS readings no older than five minutes. Both driver and assigned vehicle must be available and compatible. Recommendations reserve nothing.
3. Dispatch locks resources and rechecks eligibility in a transaction. Rejection or withdrawal releases reservations. Acceptance starts the trip.
4. Advance ASSIGNED → EN_ROUTE_TO_PICKUP → ARRIVED_AT_PICKUP → PATIENT_PICKED_UP. Select an active hospital, then advance EN_ROUTE_TO_HOSPITAL → ARRIVED_AT_HOSPITAL → COMPLETED. Completion releases resources and creates the invoice atomically.
5. The server charges fictional fares of USD 20 for BASIC, 30 for ADVANCED and 50 for ICU. The owning patient supplies only an invoice ID. Verify payment through the signed raw Stripe webhook and authenticated payment lookup. Browser return pages cannot mark invoices paid. Event IDs prevent duplicate application.

## Identity and security

Use Bearer access tokens for protected endpoints. Access lasts up to 15 minutes. Refresh rotation preserves the seven-day family deadline. Logout revokes the family. Verification and recovery codes are single-use and expire after 24 hours and 15 minutes respectively. Password resets revoke sessions. Google uses PKCE, state, nonce and a verified ID token. Public registration provisions patients. The Google callback currently returns JSON containing session credentials. Keep it out of recordings and implement a secure browser handoff before integrating the UI.

## Run locally

Use a dedicated development database. Keep existing .env files intact.

```sh
npm ci
test -f .env || cp .env.example .env
```

Populate the [configuration template](.env.example) privately. Generate JWT_ACCESS_SECRET with `openssl rand -hex 32`. Use the Neon pooled URL for DATABASE_URL and the matching direct URL for DIRECT_URL. CLIENT_URL is an origin without a trailing slash. Register the exact callback with Google. Configure Gmail with a 16-letter app password and Stripe with a restricted test key plus the webhook signing secret.

```sh
npm run db:generate
npm run db:status
```

On a new development database only, apply committed migrations with `npm run db:deploy`. For optional development seeding, create an ignored .env.seed with distinct passwords of at least 16 characters for SEED_ADMIN_PASSWORD, SEED_PATIENT_1_PASSWORD through SEED_PATIENT_5_PASSWORD and SEED_DRIVER_1_PASSWORD through SEED_DRIVER_8_PASSWORD. Run `npm run db:seed` and verify the hostname. Never seed production.

```sh
npm run check && npm run build
node tests/directory-cache-local.mjs
npm run dev
```

Check http://localhost:8000/api/v1/health. Use `npm start` for compiled output. Inspect package.json for migration, lint and formatting scripts. Run integration suites only on disposable data. Some tests create records or send email.

## Redis and deployment

Create a free Upstash Redis database if available. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN privately in development and Vercel. Use separate databases for separate environments. Only authenticated non-admin GET /api/v1/hospitals without query parameters uses the active first-page cache. Keys include a database namespace. TTL defaults to 60 seconds (1–300). Writes delete the key after commit. A conditional publish prevents an in-flight reader restoring invalidated data. Failed invalidation can leave stale directory results until expiry. PostgreSQL remains authoritative for trip selection and dispatch. Missing settings or cache failures fall back to SQL.

For Vercel set production values, including the deployed SERVER_URL, Google callback and exact client origin. Configure Stripe test events at /api/v1/payments/webhook. Confirm database migration status before release. Deploy from the reviewed main branch and verify the commit, health, login, permissions and webhook delivery. This update requires no schema change.
