---
phase: climbing
principal_stated_goal: "Remove the payment system and subscription restrictions, fix repeated account-check delays, and audit Project 300 readiness."
---

# Project 300 readiness

## Ideal State

### L3
Teams can demonstrate Workspace OS without paywalls or repeated sign-in interruptions, with honest evidence for submission readiness.

### L2
Preserve the existing app while removing monetization and unnecessary account revalidation.

- All implemented capabilities are subscription-free.
- Verified sessions survive client-side navigation without a blocking account check.
- Authentication, workspace roles, and board permissions still protect data.
- The submission checklist separates verified behavior from remaining gaps.

## Vision

A group can demonstrate its actual work smoothly and explain both its implementation and its limitations.

## Criteria and Test Strategy

| ID | Criterion | Falsifying probe | Status |
| --- | --- | --- | --- |
| ISC-1 | Runtime exposes no checkout, portal, subscription, or Stripe webhook operations. | API route/dependency source-contract test; no billing registration remains | Source contract passed; real HTTP acceptance deferred |
| ISC-2 | Workspace, member, board, restoration, transfer and import operations have no subscription checks. | Disposable integration exceeds former quotas; Trello integration imports a fourth board | Passed |
| ISC-3 | Audit export retains its URL and workspace-admin authorization without a plan gate. | Export controller metadata/serializer tests and existing membership guard suites | Passed at controller/guard level; browser download deferred |
| ISC-4 | One session validation serves client-side route changes. | Single-provider source test and session initialization deduplication tests | Logic passed; browser request counts deferred |
| ISC-5 | Authentication failure and transient failure have distinct recovery, with stale requests unable to restore logged-out sessions. | 18 session/client regressions include 401/403, network/503/429, late account-switch POST, logout and impersonation races | Passed under controlled requests; real cross-tab acceptance deferred |
| ISC-6 | Billing UI is absent without changing the existing visual identity. | Source sweep, web lint/types/build, Impeccable detector | Code checks passed; desktop/mobile browser acceptance deferred |
| ISC-7 | Readiness checklist maps promised features and submission obligations to evidence and gaps. | docs/project-300-readiness.md compared to supplied notice and current specifications/source | Passed |
| ISC-8 | Canvas sockets reject revoked sessions and stop existing access after logout, password change or refresh replay. | CanvasGateway regressions for invalid session connections, session-scoped disconnect and presence/lock cleanup | Passed; local events disconnect immediately, remote-instance passive connections revalidate every 30 seconds |
| ISC-9 | Invitation acceptance is bound to the verified recipient and consumed atomically; revocation is workspace scoped. | Disposable check-invitations integration, including concurrent acceptance and rollback | Passed |
| ISC-10 | Canvas creation tools remain selected through repeated creation and support editor/gesture cancellation. | tests/web/canvas-tools.test.ts; independently reported Antigravity browser acceptance | Logic passed; browser report supplied, captures not independently inspected in this release check |
| ISC-11 | Password changes and session revocation enforce account ownership and revoke access. | check-auth-sessions integration and auth/controller/guard suites | Passed for HTTP; ISC-8 covers realtime |
| ISC-12 | Upcoming event queries encode their cutoff as a PostgreSQL-compatible timestamp rather than an unencoded Date. | bun test tests/events-query.test.ts; API test:events | Regression failed before correction and passes after; build, targeted lint and Events integration pass; hosted verification pending |

## Anti-criteria

- No database table, enum, historical migration, or existing record is removed.
- No weakening of verification, roles, board ACLs, upload/import safety limits, or rate limiting.
- No production data writes. Commit and push were requested afterward; deployment-triggering push remains held until browser acceptance passes or you explicitly waive it.
- Provider mocks and passing builds are not evidence of live integrations.

## Decisions

- Approved implementation plan in this conversation is the direction and acceptance reference.
- No real payments or active subscriptions exist, as confirmed by you.
- Existing source and specifications are the technical baseline; the notice supplies deadlines and deliverable constraints, not a technical grading rubric.
- Report and recording creation, unrelated roadmap features, and production deployment are out of scope.
- This is an inline implementation; no workflow or delegate builders requested.
- Development's security-path independent review was run read-only. Both findings were adopted: late HTTP requests cannot switch identities on retry, and every credential-clear path invalidates the persistent store.
- A disposable integration reproduced an inherited template-board position-zero collision. The corrected next-position allocation has a regression test and passes the same integration.
- Database schema and migrations have no diff; no existing data or deployment configuration secrets were read or changed.
- Browser acceptance is deferred rather than substituted: Interceptor is absent from PATH. No live navigation timing or desktop/mobile appearance pass is claimed.

## Status

Local implementation is prepared for the requested commit. Push/deployment remains held by browser acceptance. Independent code review found no remaining blocker in its reviewed corrections. The API suite passes 59 suites / 447 tests; API/web builds, lint and type checks pass. Disposable subscription-free, Trello, workspace-home, plugins and email-verification integrations pass. Provider calls remain mocked where noted in the readiness checklist.

Acceptance: deferred — Interceptor is unavailable on this Windows session. Real HTTP retirement behavior, browser route request counts, desktop/mobile captures, cross-tab UI behavior and socket teardown still need browser acceptance. The source-contract and logic tests do not close those gaps.

### Release verification — 2026-12-10

You supplied Antigravity's independent browser-verification report and requested testing and pushing the current version. That report describes signed-in Edge canvas, mobile settings, Events CRUD and two-tab checks. It is external evidence, not a fresh browser run or inspected capture in this release check; earlier acceptance gaps are not silently marked passed.

Fresh local evidence: 59 API suites / 476 tests, 33 web regressions and 3 retirement checks pass; API/web lint, types and builds pass; disposable invitations, auth sessions, subscription-free, Events and plugins integrations pass. Provider tests use mocks. No production database or secret files were accessed. The release review reproduced four socket authentication failures before fixing them and added nine regressions; independent review found no remaining concrete blocker in its bounded auth/invitation/realtime scope.

The realtime correction validates session ownership/revocation at connection and on incoming packets, evicts local sockets on auth events, clears presence and locks, and rechecks passive sockets every 30 seconds. Impersonation connections also enforce signed token expiry. Live deployment health, hosted OAuth and production Events remain outside this local verification.
