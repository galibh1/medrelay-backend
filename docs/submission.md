# Release and demonstration checklist

## Test before publishing

- [ ] Run npm run check, npm run build, npm audit and node tests/directory-cache-local.mjs. Review git diff and git log. Verify at least 20 meaningful backend commits.
- [ ] Import the collection and local environment from docs/postman. Duplicate the environment per role, keep local secrets private and populate the appropriate email and password. Use baseUrl without /api/v1. Login stores accessToken and refreshToken. Copy resource UUIDs from responses into the corresponding local variables. Run individual requests, never the entire collection against production.
- [ ] Test login, rotation, logout, reset and denial of the old access and refresh tokens. Check patient and driver PATCH /users/me with name and phone. Expect 400 for role injection. Expect 403 for their admin statistics and audit requests.
- [ ] Check admin metrics against database counts. Filter audit events by PROFILE_UPDATED. Confirm metadata is absent and limit=101 gives 400.
- [ ] With Redis configured, make two unfiltered patient hospital reads. Inspect X-Directory-Cache for MISS then HIT. Edit a disposable hospital as admin and verify a fresh read. Disable Redis locally, restart and verify BYPASS and the same data.
- [ ] Verify filtering, pagination, soft deletion, cross-account denial, two concurrent dispatch attempts with one winner, rejection and reassignment, invalid trip transitions, hospital selection and completion.
- [ ] Pay a sandbox invoice, check signed webhook delivery and replay handling. Verify an unauthorized patient cannot view it.
- [ ] Recheck Vercel health daily through submission. Confirm demo admin access using a dedicated account. Rotate exposed credentials and invalidate exposed sessions before broader use.

## Seven-minute recording plan

| Time      | Demonstration                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------- |
| 0:00–0:45 | Explain the dispatch problem, roles, repository, live health and ERD.                          |
| 0:45–1:40 | Show private Postman environments, successful profile and forbidden admin access. Hide tokens. |
| 1:40–2:50 | Submit a synthetic emergency, prioritize it and explain distance and location freshness.       |
| 2:50–4:10 | Dispatch, show duplicate rejection, accept and progress through pickup and hospital selection. |
| 4:10–5:15 | Complete the trip, pay in Stripe test mode and show server-verified status.                    |
| 5:15–6:15 | Show audit history, aggregated statistics, Redis headers and SQL fallback.                     |
| 6:15–7:00 | Show test evidence, explain constraints and open published documentation.                      |

## Submission

Publish the sanitized collection through Postman documentation. Add redacted response examples from your run. Never publish populated environments, credentials, real contact details or authentication headers. Check links in a signed-out browser. Add the published documentation link to README.

- Project — MedRelay — Emergency Ambulance Dispatch System
- Repository — https://github.com/galibh1/medrelay-backend
- Live API — https://medrelay-backend.vercel.app/api/v1/health
- API docs — [Postman Documentation](https://www.postman.com/galib-8590481/medrelay-public-api-documentation/documentation/44251777-7866ac2c-9506-4d86-8899-df09322aedff)
- Demo video — enter accessible recording URL
- Admin email and password — enter dedicated evaluation credentials privately in the portal
