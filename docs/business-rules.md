# MedRelay Business Rules and Authorization

## Role Permission Matrix

| Operation                | PATIENT      | DRIVER        | ADMIN    |
| ------------------------ | ------------ | ------------- | -------- |
| Public registration      | Yes          | No            | No       |
| Login                    | Yes          | Yes           | Yes      |
| Update own profile       | Yes          | Yes           | Yes      |
| Create emergency         | Yes          | No            | No       |
| View emergencies         | Own          | Assigned      | All      |
| Cancel emergency         | Eligible own | No            | Eligible |
| Assign priority          | No           | No            | Yes      |
| Manage drivers           | No           | No            | Yes      |
| Manage ambulances        | No           | No            | Yes      |
| Manage hospitals         | No           | No            | Yes      |
| Update location          | No           | Own           | No       |
| Update availability      | No           | Own           | No       |
| View recommendations     | No           | No            | Yes      |
| Dispatch ambulance       | No           | No            | Yes      |
| Accept assignment        | No           | Own           | No       |
| Reject assignment        | No           | Own           | No       |
| Select hospital          | No           | Assigned trip | No       |
| Update trip              | No           | Assigned trip | No       |
| View trip history        | Own          | Own           | All      |
| Initiate payment         | Own          | No            | No       |
| View payment             | Own          | No            | All      |
| Confirm payment manually | No           | No            | No       |
| View analytics           | No           | No            | Yes      |
| View audit logs          | No           | No            | Yes      |

## Authorization Rules

- Public registration always creates a PATIENT.
- Public Google registration always creates a PATIENT.
- Privileged accounts cannot be linked by email alone.
- Drivers are created by administrators.
- Role changes are forbidden through profile updates.
- Disabled accounts cannot perform protected operations.
- Ownership checks are required alongside role checks.
- Users cannot access another patient record without authorization.

## Email Verification Policy

### Account Registration

- Password-based public registration creates a PATIENT account.
- Newly registered password accounts start with an unverified email.
- Google registration requires a verified Google email.
- Google registration cannot automatically link an existing account by email.

### Emergency Accessibility

- Authenticated patients may request emergency assistance regardless of email verification status.
- Email verification must not prevent authorized emergency tracking or cancellation.
- Existing role, ownership and account status restrictions remain mandatory.

### Account Security

- Password recovery requires an active account with a verified email and an existing password.
- Google-only accounts cannot use password recovery.
- Verification tokens expire after 24 hours.
- Password recovery tokens expire after 15 minutes.
- Authentication tokens must be stored as cryptographic hashes.
- Authentication tokens are single-use and purpose-specific.
- Replacement tokens invalidate previously issued tokens of the same purpose.
- Successful password resets revoke all existing authentication sessions.
- Authenticated password changes invalidate outstanding password reset tokens.
- Verification and recovery email requests have a 60-second account cooldown.

### Privacy and Authorization

- Email verification does not grant additional roles or resource ownership.
- Sensitive records must never be emailed to unverified addresses.
- Email verification alone does not authorize disclosure of medical information.
- Authentication responses must not expose password hashes or verification codes.
- Recovery and verification resend responses must avoid disclosing account eligibility.

### Payment Accessibility

- Authorized patients may access their own invoices and initiate payment regardless of email verification status.
- Payment ownership, amount validation and webhook verification remain mandatory.

## Emergency Status

| Current     | Next        | Actor            | Condition                       |
| ----------- | ----------- | ---------------- | ------------------------------- |
| NEW         | PENDING     | PATIENT          | No active emergency             |
| PENDING     | PRIORITIZED | ADMIN            | Valid priority assigned         |
| PRIORITIZED | DISPATCHED  | ADMIN            | Eligible resources reserved     |
| DISPATCHED  | PRIORITIZED | DRIVER           | Own assignment rejected         |
| DISPATCHED  | PRIORITIZED | ADMIN            | Unaccepted assignment withdrawn |
| DISPATCHED  | IN_PROGRESS | DRIVER           | Own assignment accepted         |
| IN_PROGRESS | COMPLETED   | DRIVER           | Trip completed                  |
| PENDING     | CANCELLED   | PATIENT or ADMIN | Authorized cancellation         |
| PRIORITIZED | CANCELLED   | PATIENT or ADMIN | Authorized cancellation         |
| DISPATCHED  | CANCELLED   | PATIENT or ADMIN | Reservations released           |
| IN_PROGRESS | CANCELLED   | PATIENT or ADMIN | Before pickup only              |

NEW represents creation and is not a persisted status.

## Emergency Priority

Queue order:

1. CRITICAL
2. HIGH
3. MEDIUM
4. LOW

Within the same priority, older requests are processed first.
Pending requests are displayed separately for priority assessment.

## Dispatch Status

| Current  | Next      | Actor           | Condition                           |
| -------- | --------- | --------------- | ----------------------------------- |
| ASSIGNED | ACCEPTED  | DRIVER          | Own active assignment               |
| ASSIGNED | REJECTED  | DRIVER          | Own active assignment               |
| ASSIGNED | CANCELLED | ADMIN or SYSTEM | Withdrawal or eligible cancellation |
| ACCEPTED | CANCELLED | SYSTEM          | Trip cancelled before pickup        |
| ACCEPTED | COMPLETED | SYSTEM          | Trip completed                      |

SYSTEM identifies internal business logic and is not a user role.

## Trip Status

| Current              | Next                 | Actor  | Condition                       |
| -------------------- | -------------------- | ------ | ------------------------------- |
| ASSIGNED             | EN_ROUTE_TO_PICKUP   | DRIVER | Assigned driver                 |
| EN_ROUTE_TO_PICKUP   | ARRIVED_AT_PICKUP    | DRIVER | Pickup arrival confirmed        |
| ARRIVED_AT_PICKUP    | PATIENT_PICKED_UP    | DRIVER | Pickup confirmed                |
| PATIENT_PICKED_UP    | EN_ROUTE_TO_HOSPITAL | DRIVER | Active hospital selected        |
| EN_ROUTE_TO_HOSPITAL | ARRIVED_AT_HOSPITAL  | DRIVER | Hospital arrival confirmed      |
| ARRIVED_AT_HOSPITAL  | COMPLETED            | DRIVER | Completion confirmed            |
| ASSIGNED             | CANCELLED            | SYSTEM | Eligible emergency cancellation |
| EN_ROUTE_TO_PICKUP   | CANCELLED            | SYSTEM | Eligible emergency cancellation |
| ARRIVED_AT_PICKUP    | CANCELLED            | SYSTEM | Eligible emergency cancellation |

Completed and cancelled trips are terminal.

## Driver Availability

| Current   | Next      | Trigger                              |
| --------- | --------- | ------------------------------------ |
| OFFLINE   | AVAILABLE | Driver becomes available             |
| AVAILABLE | OFFLINE   | Driver goes offline                  |
| AVAILABLE | RESERVED  | Successful dispatch                  |
| RESERVED  | ON_TRIP   | Assignment accepted                  |
| RESERVED  | AVAILABLE | Rejection or cancellation            |
| ON_TRIP   | AVAILABLE | Completion or permitted cancellation |

## Ambulance Availability

| Current     | Next        | Trigger                              |
| ----------- | ----------- | ------------------------------------ |
| AVAILABLE   | RESERVED    | Successful dispatch                  |
| RESERVED    | ON_TRIP     | Assignment accepted                  |
| RESERVED    | AVAILABLE   | Rejection or cancellation            |
| ON_TRIP     | AVAILABLE   | Completion or permitted cancellation |
| AVAILABLE   | MAINTENANCE | Administrator action                 |
| MAINTENANCE | AVAILABLE   | Maintenance completed                |
| AVAILABLE   | INACTIVE    | Administrator action                 |
| INACTIVE    | AVAILABLE   | Administrator reactivation           |

Reserved and active resources cannot be manually reassigned,
deactivated or placed under maintenance.

## Cancellation Policy

- Patients may cancel only their own eligible requests.
- Administrators must provide a cancellation reason.
- Normal cancellation is prohibited after patient pickup.
- Cancellation releases associated resources atomically.
- A race between cancellation and pickup must be resolved
  through transactional state checks.

## Stale Assignment Policy

Unaccepted assignments older than five minutes are flagged
for administrative review.

Administrators may withdraw an unaccepted assignment only
after verifying that it remains eligible.

Accepted assignments are never automatically released.

## Matching Policy

- Use the assigned driver location for the paired ambulance.
- Require an active driver and operational ambulance.
- Exclude locations older than five minutes.
- Exclude resources with active assignments.
- Enforce any required ambulance type.
- Rank eligible results by Haversine distance.
- Revalidate eligibility during dispatch.

## Payment Policy

Invoice statuses:

- UNPAID
- PAID
- REFUNDED

Payment attempt statuses:

- PENDING
- PROCESSING
- PAID
- FAILED
- EXPIRED
- REFUNDED

An invoice may have multiple payment attempts.
Only one successfully settled payment is permitted per invoice.

Payment amounts are calculated by the server.

Stripe webhook signatures must be verified.
Duplicate events cannot repeat a successful operation.
Stale events cannot downgrade a successful payment.
Redirect URLs cannot establish payment success.

## Transaction Effects and Audit Events

| Operation            | Atomic Changes                                                | Audit Event         |
| -------------------- | ------------------------------------------------------------- | ------------------- |
| Emergency creation   | Create emergency                                              | EMERGENCY_CREATED   |
| Prioritization       | Update priority and status                                    | PRIORITY_ASSIGNED   |
| Dispatch             | Reserve resources and create dispatch                         | DISPATCH_CREATED    |
| Acceptance           | Create trip and update resources                              | DISPATCH_ACCEPTED   |
| Rejection            | Release reservations and restore request                      | DISPATCH_REJECTED   |
| Withdrawal           | Release reservations and restore request                      | DISPATCH_WITHDRAWN  |
| Trip progression     | Update trip and create status history                         | TRIP_STATUS_CHANGED |
| Hospital selection   | Record destination                                            | HOSPITAL_SELECTED   |
| Cancellation         | Cancel eligible records and release resources                 | EMERGENCY_CANCELLED |
| Completion           | Close trip and dispatch, release resources and create invoice | TRIP_COMPLETED      |
| Payment verification | Update payment and invoice, record event                      | PAYMENT_VERIFIED    |

## Failure Responses

| Condition                         | HTTP Status |
| --------------------------------- | ----------- |
| Invalid input                     | 400         |
| Missing or invalid authentication | 401         |
| Forbidden action                  | 403         |
| Missing or inaccessible resource  | 404         |
| Invalid state transition          | 409         |
| Duplicate active assignment       | 409         |
| Duplicate active emergency        | 409         |
| Rate limit exceeded               | 429         |
| Unexpected server failure         | 500         |

## Implementation Status

These rules define the intended application behavior.
See the API registry and submission checklist for implementation scope and verification steps.
