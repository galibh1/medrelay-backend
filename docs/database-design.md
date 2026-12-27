# MedRelay Database Architecture

## Overview

MedRelay is an emergency ambulance dispatch REST API designed
for academic demonstration using synthetic healthcare data.

The system uses Neon PostgreSQL and Prisma ORM.

## Primary Roles

- PATIENT
- DRIVER
- ADMIN

Public registration creates patient accounts only.

## Core Entities

| Entity             | Responsibility                           |
| ------------------ | ---------------------------------------- |
| User               | Identity and authentication              |
| OAuthAccount       | Google authentication                    |
| RefreshSession     | Refresh token management                 |
| DriverProfile      | Driver availability and location         |
| Ambulance          | Vehicle inventory and operational status |
| Hospital           | Destination hospital management          |
| EmergencyRequest   | Emergency requests and priority          |
| Dispatch           | Driver and ambulance assignments         |
| Trip               | Transportation lifecycle                 |
| TripStatusHistory  | Historical trip transitions              |
| Invoice            | Server-calculated fare                   |
| Payment            | Stripe payment attempts                  |
| StripeWebhookEvent | Webhook deduplication                    |
| AuditLog           | Critical operational activity            |

## Entity Relationship Diagram

```mermaid
erDiagram
    User ||--o{ OAuthAccount : connects
    User ||--o{ RefreshSession : owns
    User ||--o| DriverProfile : has
    User ||--o{ EmergencyRequest : creates
    User o|--o{ AuditLog : performs
    EmergencyRequest ||--o{ Dispatch : receives
    DriverProfile ||--o{ Dispatch : handles
    Ambulance ||--o{ Dispatch : assigned
    Dispatch ||--o| Trip : generates
    Hospital o|--o{ Trip : receives
    Trip ||--o{ TripStatusHistory : records
    Trip ||--o| Invoice : generates
    Invoice ||--o{ Payment : receives
    Payment o|--o{ StripeWebhookEvent : tracks
```

## Database Design Principles

- UUID primary identifiers.
- UTC timestamps.
- Integer monetary amounts in minor currency units.
- Foreign key constraints.
- Selective soft deletion.
- Historical record preservation.
- Indexed frequently queried fields.
- Database-enforced assignment restrictions.

## Business Rules

1. A patient may have only one active emergency request.
2. Public registration creates patient accounts only.
3. Only administrators assign official emergency priority.
4. Only available ambulances and drivers can be dispatched.
5. A driver cannot hold multiple active assignments.
6. An ambulance cannot hold multiple active assignments.
7. An emergency cannot have multiple active dispatches.
8. Drivers can respond only to their own assignments.
9. Rejected assignments must release reserved resources.
10. Trip stages cannot be skipped.
11. Normal patient cancellation is prohibited after pickup.
12. Hospital selection requires an active hospital.
13. Trip completion releases resources atomically.
14. Each completed payable trip must have one invoice.
15. The server calculates payment amounts.
16. Successful payment requires verified Stripe events.
17. Duplicate webhook events must not duplicate payments.
18. Critical operations require audit records.
19. Deleted or inactive resources cannot be newly assigned.
20. Payment processing must never block emergency transportation.

## Transaction Boundaries

### Emergency Creation

Validate patient eligibility and enforce a single active
emergency request per patient.

### Dispatch

Revalidate the emergency, driver and ambulance.
Reserve resources, create the assignment, update emergency
status and record the audit event within one transaction.

### Dispatch Rejection

Reject the assignment, release reservations and restore
emergency eligibility within one transaction.

### Dispatch Acceptance

Validate driver ownership, accept the assignment, create
the trip and update operational statuses atomically.

### Trip Completion

Complete the trip, close the dispatch, complete the emergency,
release resources, generate the invoice and record audit events
within one transaction.

### Payment Verification

Verify webhook signatures and validate payment amounts,
currency and invoice ownership before applying payment updates.

External network calls must remain outside database transactions.

## Concurrency Strategy

- Conditional database updates.
- PostgreSQL partial unique indexes.
- Appropriate transaction isolation.
- Controlled retries for transaction conflicts.
- Idempotent payment processing.
- Database constraints as the final consistency safeguard.

## Location Matching

The recommendation algorithm uses Haversine distance,
ambulance eligibility and recent location timestamps.

Recommendations do not reserve resources.

Straight-line distance does not represent actual road distance
or guaranteed emergency response time.

## Payment Policy

The proposed payment model uses an immediately payable
post-trip invoice through Stripe Checkout.

Instructor clarification remains pending regarding the
assignment restriction on deferred payments.

## Technology Architecture

- Hosting - Vercel
- Database - Neon PostgreSQL
- ORM - Prisma
- Caching - Upstash Redis
- Payments - Stripe
- Authentication - JWT and Google OAuth

## Implementation Status

This document describes the proposed database architecture.
Schema implementation, migrations and verification are pending.
