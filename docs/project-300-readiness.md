# Project 300 — submission readiness

Audit date: 7 December 2026. This is an evidence checklist, not a declaration that every feature or the hosted deployment has passed acceptance.

## Submission obligations

| Requirement supplied in the notice | Deadline | Readiness |
| --- | --- | --- |
| Bring complete project work; explain implementation and individual contributions in simple Q&A | 10 December | Local changes and checks below; deployed demonstration still needs browser acceptance |
| Video-recorded project explanation, maximum 7–8 minutes; website, report or slides may be used; Zoom is optional | 12 December | Not produced in this task |
| Complete thesis/project report | 12 December | Not produced in this task |
| No formal presentation on 8 December | 8 December | No presentation scheduled by this work |

Marks: assignment 15, proposal 10, Update-1 15, Update-2 10, final work 20, recording 15, report 15; total 100. The notice permits no further deadline extension. It contains no technical feature-by-feature rubric or required report template.

## Technical baseline and evidence

The [project blueprint](ProjectBlueprint.md), [feature specifications](features/), [Trello plan](plans/trello-board-import.md), [workspace-home plan](plans/workspace-home.md), and [plugins plan](plans/workspace-plugins.md) provide the repository baseline. Future roadmap ideas are not automatically final-submission requirements. Older progress and launch documents contain historical deployment/status statements and must not be treated as current verification.

| Capability | Current source / specification | Evidence gathered in this change | Remaining acceptance gap |
| --- | --- | --- | --- |
| Registration, verified email, password reset, sessions | [Auth specification](features/auth.md); API auth module; web auth routes | Auth/guard unit suites; disposable email-verification integration covers hashed tokens, resend invalidation, one-use confirmation and rollback | Real mailbox delivery and complete hosted sign-in flow not tested this run |
| Workspaces, invitations, membership, ownership | [Workspace specification](features/workspaces.md) | Real in-memory PostgreSQL-compatible integration creates two owned workspaces, accepts five invitations, transfers ownership to an existing workspace owner | Browser invitation/management flow not captured |
| Boards, templates, archive/restore | [Board specification](features/boards.md) | Five-board integration, template positioning regression, archive/restore, board policy tests | Browser board controls not captured |
| Board-specific access, task/file/search visibility | [Workspace-home plan](plans/workspace-home.md); common board-access module | Existing integration exercises per-board grants, forged parents, file/search visibility and presence; board/guard unit tests | Two real signed-in browser identities not exercised this run |
| Tasks, priorities, checklists, dates | [Board specification](features/boards.md); tasks/checklists modules | Task/checklist unit suites; workspace-home integration exercises today/upcoming boundaries and priority ordering | Drag-and-drop and calendar UI acceptance not captured |
| Trello JSON import | [Import plan](plans/trello-board-import.md) | Disposable integration covers preview, ordering/mapping, membership denial, fourth import, atomic rollback and post-commit events | Browser file-upload/preview/confirm flow not captured |
| Canvas collaboration and presence | [Canvas specification](features/canvas.md); canvas/realtime modules | Existing service/gateway unit suites; board-presence integration | Two-browser live edits, cursors, locks and reconnect behavior not retested |
| Comments and notifications | [Comments](features/comments.md), [notifications](features/notifications.md) | Existing unit suites; persistent notification listener now follows validated identity and disconnects on logout | Real-time browser delivery not captured |
| Uploads | [Uploads specification](features/uploads.md) | Existing upload suites and board file-visibility integration; JSON/upload client share tested token refresh | Actual configured storage-provider round trip not tested |
| Account-wide plugins | [Plugin plan](plans/workspace-plugins.md) | Existing integration covers HTTP validation, account isolation, cross-workspace add-ons, board/workspace guards, timers, token encryption, rotation and OAuth replay rejection | GitHub, Slack and Google calls are mocked; no real provider-account acceptance |
| Search, settings, calendar and navigation | Web routes/components; persistent workbench | Build/type/lint checks; session tests cover initialization deduplication, explicit refresh, logout races and account change | Real route request counts, desktop/mobile layout and timing remain unverified |
| AI assistance | [AI specification](features/ai.md) | Existing AI service tests | No real model-provider call or generated-output acceptance this run |
| Audit history/export | Audit module; existing export URL | Serializer/controller tests; export remains workspace-admin guarded without a plan dependency | Browser download not captured |

## Changes for the final project

- Removed runtime payment controllers, Stripe SDK/configuration, paid-plan package, pricing/upgrade UI, subscription requests and new-workspace subscription insertion.

- Removed commercial restrictions on workspaces, boards, invitations, ownership transfer and Trello import. Existing roles, board ACLs, email verification, throttles, file-size and import-size safety limits remain.

- Retained billing tables, enums, records and historical migrations unchanged. No database migration, account conversion or production data operation is required for this change.

- Moved audit export into the audit module at the same URL. It still requires an active workspace ADMIN/OWNER, independently of subscription status.

- Moved authentication into one root provider. Only a server-validated account enters its in-memory store; stored profile data alone cannot grant access. Route mounts reuse that validated store. A full reload still validates once.

- Temporary connection/server failures retain credentials and offer retry. Invalid sessions clear credentials and cached profile data. Refresh requests are single-flight across JSON and file uploads. Session revisions prevent a late request from being retried under another account.

- Fixed an integration-discovered template-board defect: template creation now allocates a position after existing boards rather than always attempting position zero.

## Reproduce the checks

Use the pinned pnpm workspace dependencies. Bun is needed for the new TypeScript regression harness, not for the deployed API/web runtime.

```powershell
bun run --cwd apps/api build
bun run --cwd apps/api test --runInBand
bun run --cwd apps/api check-types
bun run --cwd apps/api lint
bun run test:web-session
bun run test:retirement
bun run test:subscription-free
bun run --cwd apps/api test:trello-integration
bun run --cwd apps/api test:workspace-home
bun run --cwd apps/api test:plugins
bun run --cwd apps/api test:email-integration
bun run --cwd apps/web lint
bun run --cwd apps/web check-types
bun run --cwd apps/web build
```

All integration commands above use disposable local databases; they do not migrate Neon, charge Stripe, send real email, or connect real plugin accounts. Session tests use controlled request responses; they prove logic, not real browser navigation latency.

## Acceptance and release status

**Browser acceptance deferred:** the required Interceptor executable is unavailable on this Windows session. No desktop/mobile screenshots, real navigation request-count trace or before/after browser timings were captured. This cannot be marked submission-ready solely from passing builds and tests. Hosting cold-start latency is separate from repeated client-side account initialization and has not been measured here.

No commit, push or deployment is part of this task. On a separately authorized release, deploy the API before the web so old subscription consumers are retired together. Existing Render dashboard overrides must use the revised build command in [render.yaml](../render.yaml); changing the file does not update a manually overridden dashboard command. Old Stripe environment values may be removed from hosting configuration separately, but this task does not read or modify secrets.

The report and recording remain outstanding deliverables. Any contribution claims must come from the group's actual work and understanding; this audit does not invent authorship or completed report/video evidence.
