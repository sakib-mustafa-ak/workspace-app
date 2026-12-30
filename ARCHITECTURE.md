# Architecture (`workspace-app`)

Living architecture reference for **Collaborative Workspace** — a real-time collaborative workspace platform.

## 1. System Overview & Goals

Collaborative Workspace combines an infinite whiteboard, collaborative documents, task management, threaded communication, file storage, and AI-assisted workflows into a single platform.

**Core Goals:**
- **Modularity:** Isolate deployable apps (`apps/*`) from reusable domain and infrastructure packages (`packages/*`).
- **Real-Time Scalability:** Support low-latency presence, cursors, and board/document synchronization via Socket.IO and Redis Pub/Sub.
- **End-to-End Type Safety:** Share TypeScript types, validation, and schemas across frontend, backend, and packages.
- **Design-First Delivery:** Specify interfaces, data flow, and edge cases here before writing feature code.

## 2. Core Components & Data Flow

### Course assignment submissions

- **Outcome.** A student submits one Google Drive file link to a PDF or ZIP named with their authoritative course student ID (for example `00142.pdf` or `00142.zip`). The instructor opens a spreadsheet-style roster showing every enrolled student (including missing submissions), clicks **Save all submissions**, chooses a local folder, and receives validated files organized as `<chosen folder>/<course>/<assignment>/<student-id>.<ext>` (with a **Download ZIP** fallback when direct folder access is unavailable).
- **Interface.** Instructors publish an assignment with a title, instructions, and a deadline that displays its timezone (`due_at` + `due_timezone`). Students see their authoritative `student_id` (preserving leading zeroes), clear expected filename rules, and which faculty Google account needs Drive access; after submitting, they receive a timestamped receipt (`submitted_at` and optional `replaced_at`) with separated Submission Status (`On time` / `Late` / `Missing`) and File Status (`Ready` / `Needs access` / `Wrong filename` / `Unsupported file`). Instructors see the full roster with **Open in Drive**, **Recheck**, **Save all submissions**, and **Download ZIP**.
- **Google Drive authorization decision.** Because students share privately owned Drive files with the lecturer's Google account (rather than uploading into a Workspace OS app folder), the earlier per-file `drive.file` upload design is superseded. Workspace OS uses server-side Google OAuth with **`https://www.googleapis.com/auth/drive.readonly`** (provider `google-drive`, callback `/plugins/callback/google-drive`, setup keys `PLUGIN_GOOGLE_CLIENT_ID`, `PLUGIN_GOOGLE_CLIENT_SECRET`, `PLUGIN_TOKEN_ENCRYPTION_KEY`, `APP_PUBLIC_BASE_URL`), storing encrypted refresh/access tokens in `account_plugins` (AES-256-GCM). Workspace OS never requires "Anyone with the link," never fetches arbitrary URLs, and never logs tokens or private submission links.
- **Validation & timestamps.** Parse only supported Google Drive file URLs (`/file/d/<id>`, `/open?id=<id>`, `/uc?id=<id>`), rejecting folders and Google Docs/Sheets/Slides. Inspect actual filename, MIME type, and download capability via the Drive v3 API at submission, on recheck, and again immediately before saving/zipping. Record `submitted_at` on first hand-in using server time, preserve `submitted_at` when sharing is fixed or when a link is replaced (recording `replaced_at` separately), and deduplicate retries via `(assignment_id, student_user_id)`.
- **Save All & failure isolation.** Write each finished, validated file only after download and magic-byte verification (`%PDF-` / `PK`), never silently overwriting an existing local file, leaving ZIP files intact, handling folder-picker cancellation cleanly, and continuing past individual failures to report a clear summary (for example `28 saved · 2 need access · 1 already exists`) without erasing submission receipts.
- **Scope.** Limited to assignments, Drive link submission, roster tracking, and local/ZIP downloads; grading, attendance, and Calendar integration follow separately.

```text
Browser
  │
  ▼
Next.js Frontend (apps/web)
  │  REST (HTTPS) & WebSockets (Socket.IO)
  ▼
NestJS Backend (apps/api)
  ├──► PostgreSQL via Drizzle ORM  (persistent state, auth, workspaces, docs, tasks)
  ├──► Redis Pub/Sub               (real-time presence, locking, cross-instance sync)
  └──► Cloudflare R2               (images, PDFs, uploaded media assets)
```

- **`apps/web` (Next.js / React / Tailwind / shadcn/ui):** Client UI, infinite canvas rendering, rich-text editing, and real-time socket client.
- **`apps/api` (NestJS):** REST API, authentication/RBAC enforcement, WebSocket gateway, and background/AI orchestration.
- **`packages/*`:** Shared internal libraries (`auth`, `config`, `database`, `socket`, `types`, `ui`, `utils`) consumed via pnpm workspaces and Turborepo.

### Feature Design Template (Use Before Coding)
Copy this block when proposing a new feature or module:
- **Feature / Module:** `<name>`
- **Interface:** `<API endpoints, socket events, exported types/functions>`
- **Data Flow:** `<client -> api -> db/redis/storage -> client>`
- **Edge Cases:** `<auth/permissions, concurrency/locking, failure modes>`

### Active Feature Contracts
- **Auth Sessions & Password Change (`GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`, `POST /api/v1/auth/change-password`):**
  - **Interface:** Authenticated endpoints returning safe `SessionSummaryDto[]` (`id`, `deviceName`, `browser`, `ip`, `lastActiveAt`, `createdAt`, `expiresAt`, `isCurrent`), `204 No Content` on session revocation, and `200 OK` `{ revokedSessionIds, requiresReauthentication: true }` on password change.
  - **Data Flow:** `SecurityTab` -> `AuthController` (`JwtAuthGuard` validates `sid` against `SessionRepository` for active/non-revoked/non-expired session, or validates active admin `impersonatorId`; session-less non-impersonation tokens fail closed `401`) -> `AuthService` -> `SessionRepository` (`userId` + `revokedAt IS NULL`).
  - **Edge Cases:** Wrong current password returns `400 AUTH.INVALID_CURRENT_PASSWORD` (does not trigger refresh/logout); valid password change atomically updates `users` + `EMAIL` `identities` and revokes all live sessions, redirecting client to `/auth/login?passwordChanged=1`; impersonation tokens are rejected with `403 AUTH.FORBIDDEN` on session/password-change routes.
- **Plugin OAuth Integrations (`/plugins/callback/:provider`):**
  - **Interface:** `APP_PUBLIC_BASE_URL`, `PLUGIN_TOKEN_ENCRYPTION_KEY`, `PLUGIN_GITHUB_CLIENT_ID`/`PLUGIN_GITHUB_CLIENT_SECRET`, `PLUGIN_SLACK_CLIENT_ID`/`PLUGIN_SLACK_CLIENT_SECRET`, `PLUGIN_GOOGLE_CLIENT_ID`/`PLUGIN_GOOGLE_CLIENT_SECRET`.
  - **Callbacks:** `<APP_PUBLIC_BASE_URL>/plugins/callback/github`, `/plugins/callback/slack`, `/plugins/callback/google-calendar`. Unavailable when server vars are missing.
- **Today’s Classwork & Personal/Courses Navigation (`GET/POST /api/v1/workspaces/:workspaceId/classwork`, `PATCH /api/v1/workspaces/:workspaceId/classwork/:postId`):**
  - **Interface:** `GET /api/v1/workspaces` exposes read-only `classworkEnabled` and caller `myRole`; `/dashboard` (**Personal**, default landing) shows ordinary workspaces, boards, tasks, and calendar link, while `/courses` (**Courses**) shows only `classworkEnabled` courses with their role (`Instructor`/`Student`) linking directly to `/workspaces/:workspaceId/classwork`. `GET` (`@WorkspaceAccess('VIEWER')`) returns `{ course, role, canPublish, posts }` ordered newest-first (`published_at DESC, id DESC`); `POST` and `PATCH` (`@WorkspaceAccess('ADMIN')`) validate trimmed non-empty `topic` (`1..160`), `instructions` (`1..5000`), and optional `http:`/`https:` `resourceUrl` (`<=2048`). `POST` accepts an optional `idempotencyKey` (`1..128`) scoped per `(workspace_id, author_id, idempotency_key)` for safe publish retries.
  - **Data Flow:** `/workspaces/[workspaceId]/classwork` (`ClassworkPage`) -> `classworkApi` -> `ClassworkController` (`JwtAuthGuard` -> `WorkspaceMembershipGuard`) -> `ClassworkService` -> `classwork_posts` (`0013_classwork_posts.sql`). Course eligibility (`workspaces.classwork_enabled`, default `false`) is exposed read-only on workspace responses and enforced on all classwork endpoints (`403` on ordinary personal workspaces, even for the owner).
  - **Edge Cases:** Enforces active, non-deleted workspace membership (`OWNER`/`ADMIN` publish/edit; `VIEWER` read-only; outsiders/inactive/soft-deleted `403`; signed-out `401`) and `workspaces.classwork_enabled = true`; client generates a per-form-session `idempotencyKey` and preserves it across failed saves/retries so a lost-response retry produces exactly one persistent post while separate intentional posts with identical text still succeed; editing updates `updated_at` while keeping `published_at` immutable so publication order never shifts; latest post stays visible across midnight labeled with its actual publication date; `360px` mobile layout with zero horizontal overflow.

### Proposed Design: Faster Navigation, Focus Timer & Notion Import (Pending Approval)

#### 1. Faster Navigation (Command Palette — extends `SearchModule` & `WorkbenchSearch`)
- **Interface:** Extend `GET /api/v1/search?q=&limit=&offset=&types=` (backward-compatible: preserves `boards[]`, `tasks[]`; adds `workspaces[]`, `counts: { workspaces, boards, tasks, total }`, `hasMore`, and safe context fields `workspaceName`, `boardName`, `slug`, `status`). Empty `q` returns bounded accessible quick-jump workspaces/boards. Frontend upgrades `WorkbenchSearch` into a `Ctrl/⌘ K` command palette (also accessible via Title Bar, Activity Bar, and mobile trigger) with `ArrowDown`/`ArrowUp`/`Home`/`End`/`Enter`/`Escape`, `role="combobox"`/`listbox`/`aria-activedescendant`, grouped context, and loading/empty/error+retry states.
- **Data Flow:** `WorkbenchTitleBar` / `WorkbenchActivityBar` / `Ctrl/⌘ K` -> `WorkbenchSearch` -> `GET /api/v1/search` (`JwtAuthGuard`) -> `SearchService` -> SQL-authorized queries across `workspaces`, `boards`, `tasks` -> ranked paginated response.
- **Permissions & Security:** Server-side SQL `WHERE` filters enforce `workspace_members.status = 'ACTIVE'`, `workspace_members.deleted_at IS NULL`, `workspaces.deleted_at IS NULL`, `boards.deleted_at IS NULL`, and `boardVisibleTo(userId, boardId)` **before** text matching, ranking, pagination, counts, or previews. Supports safe escaped `ILIKE` prefix matching + `ts_rank`.
- **Edge Cases:** Stale in-flight query cancellation, SQL wildcard escaping (`%`, `_`, `\`), zero accessible resources, revoked board access immediately excluded from counts/results, network error retry, and 375px mobile layout without overflow.

#### 2. Focus Timer Plugin (`focus-timer`, account-wide add-on)
- **Interface:** Plugin key `'focus-timer'` (`category: 'addon'`, available immediately). Endpoints under `/api/v1/plugins/focus/*` (throttled, verified user):
  - `GET /api/v1/plugins/focus/current` -> active session (`serverNow`, `phase`, `status`, `phaseStartedAt`, `elapsedPhaseSeconds`, `workDurationSeconds`, `breakDurationSeconds`, `taskId`, `workspaceId`, `accessRevoked`, `preferences`) or `null` + saved preferences.
  - `PUT /api/v1/plugins/focus/preferences` -> `{ workMinutes (5..120), breakMinutes (1..60) }`.
  - `POST /api/v1/plugins/focus/start` -> `{ workspaceId, taskId, workMinutes?, breakMinutes? }`.
  - `POST /api/v1/plugins/focus/pause`, `POST /api/v1/plugins/focus/resume`, `POST /api/v1/plugins/focus/next-phase`, `POST /api/v1/plugins/focus/stop`.
- **Data Flow:** `FocusTimerWidget` -> `FocusTimerService` -> serialized `db.transaction` (`SELECT id FROM users WHERE id = $1 FOR UPDATE`) locking `account_plugins` -> `focus_sessions` + `task_time_entries` -> timestamp-based countdown (`Date.now() - phaseStartedAt`, never interval tick accumulation) synced across tabs via `BroadcastChannel` / `storage`.
- **Permissions & Security:** Account-wide installation never grants workspace/board access. Starting/resuming requires active membership, `EDITOR+` role, `BoardAccessService.require(task.boardId, userId, workspaceId)`, and `focus-timer` enabled. Stopping works even after board/workspace access is revoked (without leaking task title/board details).
- **Lifecycle & Edge Cases:**
  - **Cross-feature timer atomicity:** Both manual `task_time_entries` (`PluginsService.startTimer`/`stopTimer`/`setEnabled`) and `FocusTimerService` serialize on the `users` row (`FOR UPDATE`) inside `db.transaction` so focus and manual timers cannot overlap or double-record time.
  - **Browser close / reload:** Continues server-side via UTC timestamps; a `WORK` phase that exceeds `workDurationSeconds` caps `task_time_entries.endedAt` at `phaseStartedAt + remainingWorkSeconds`.
  - **Logout:** Pauses any `RUNNING` focus session (closing its open `task_time_entries` row) and clears client timers/state.
  - **Revoked board/workspace access:** Auto-stops/cancels any open `task_time_entries` + `focus_sessions` row on detection and returns `{ session: null, accessRevoked: true }` with zero task/board/workspace names leaked.
  - **Disablement & Notifications:** Disabling `focus-timer` or `time-tracking` stops active focus sessions atomically; `Notification.requestPermission()` is optional and requested only on explicit user click.

#### 3. Notion Import Plugin (`notion`, account-wide OAuth integration)
- **Interface:** Plugin key `'notion'` (`category: 'integration'`, `setupKeys: ['PLUGIN_NOTION_CLIENT_ID', 'PLUGIN_NOTION_CLIENT_SECRET']`, callback `/plugins/callback/notion`). Shows `"Setup required"` until `APP_PUBLIC_BASE_URL`, `PLUGIN_TOKEN_ENCRYPTION_KEY`, `PLUGIN_NOTION_CLIENT_ID`, and `PLUGIN_NOTION_CLIENT_SECRET` are set on the API server.
  - OAuth uses Notion's public integration flow (`https://api.notion.com/v1/oauth/authorize?client_id=...&response_type=code&owner=user&redirect_uri=...&state=...` — Notion **"Read content"** is a Developer Portal capability, not an OAuth `scope` parameter) and Basic-auth JSON token exchange at `POST https://api.notion.com/v1/oauth/token` (`Notion-Version: 2022-06-28`). Reuses `account_plugin_oauth_states` (SHA-256 single-use 10-min TTL bound to `userId` + `'notion'`) and AES-256-GCM credentials (`account:${userId}:notion`).
  - `GET /api/v1/plugins/notion/sources?cursor=` — bounded authorized Notion page/database list (`<= 25` items/call).
  - `POST /api/v1/plugins/notion/preview` — `{ sourceId, sourceType, workspaceId, boardId? }` -> preview of mapped columns/tasks/checklists, unsupported block summary, `truncated` flag, and duplicate detection.
  - `POST /api/v1/plugins/notion/import` — `{ sourceId, sourceType, workspaceId, boardId?, idempotencyKey }` -> creates editable local board/columns/tasks/checklist items atomically (`@Throttle` limited).
- **Data Flow:** `AccountPlugins` / `NotionImportPanel` -> `PluginsController` / `NotionImportController` -> `NotionProviderService` (strict host `api.notion.com`, `redirect: 'error'`, 15s timeout, bounded pagination/concurrency/retries) -> `NotionParser` (plain-text sanitization, zero script/HTML trust, zero external attachment fetching) -> `NotionImportService` (`db.transaction` + workspace lock + `notion_import_runs` idempotency guard + `audit_events` without secrets or private content).
- **Permissions, Audit & Edge Cases:** Read-content-only capability; encrypted credentials never in client responses, URLs, logs, or errors; preview/import enforce active `EDITOR+` membership and `BoardAccessService.require` (re-checked inside commit transaction); workspace-scoped actions reuse `audit_events` (`workspace_id NOT NULL`), while account-level OAuth connect/disconnect/rejection events use `plugin_security_audit_logs` (because `audit_events.workspace_id` is `NOT NULL` and `admin_audit_log` is admin-only); concurrent/duplicate imports blocked via `notion_import_runs` unique index; oversized sources truncated at hard caps (5 pages, 100 items, 200 blocks/page, concurrency 2, 1 retry on 429/503) and unsupported blocks skipped without fetching attachment URLs.

#### 4. Database Migration (`0012_focus_and_notion_plugins.sql` — verified next idx `12` after `0011_account_plugins`)
- `ALTER TABLE account_plugins ADD COLUMN settings jsonb;` (non-secret plugin preferences).
- `CREATE TABLE focus_sessions (...)` with duration/status/phase `CHECK` constraints and partial unique index `focus_sessions_one_active_per_user` on `(user_id) WHERE status IN ('RUNNING', 'PAUSED')`.
- `CREATE TABLE notion_import_runs (...)` with status `CHECK` constraint and unique index on `(workspace_id, user_id, idempotency_key)`.
- `CREATE TABLE plugin_security_audit_logs (...)` for account-level OAuth connect/disconnect/rejection audit events (storing zero credentials or private content).

## 3. Key Architecture Decision Records (ADRs)

| ID | Decision | Rationale |
| --- | --- | --- |
| **ADR-001** | **pnpm + Turborepo monorepo** separating `apps/*` and `packages/*` | Enables shared code, consistent tooling, and cached task pipelines across apps. |
| **ADR-002** | **End-to-end TypeScript** with Next.js (`apps/web`) and NestJS (`apps/api`) | Maximizes type sharing, validation reuse, and contributor velocity. |
| **ADR-003** | **PostgreSQL (Drizzle) + Redis (Socket.IO) + Cloudflare R2** | Separates relational persistence, ephemeral real-time fan-out, and object storage. |
| **ADR-004** | **Design-first workflow** in `ARCHITECTURE.md` | Prevents rework and keeps agent-assisted diffs focused and reviewable. |
| **ADR-005** | **Extend existing search, time-tracking, and OAuth plugin primitives** | Avoids competing systems; preserves board ACLs, AES-GCM token encryption, and timestamp-based timing. |

### ADR Template
- **Status:** Proposed | Accepted | Superseded
- **Context:** `<problem or constraint>`
- **Decision:** `<chosen approach>`
- **Consequences:** `<trade-offs and follow-ups>`

## 4. Directory Map

- `apps/` — Deployable applications (`web` Next.js frontend and `api` NestJS backend).
- `packages/` — Shared workspace packages (`auth`, `config`, `database`, `socket`, `types`, `ui`, `utils`).
- `tests/` — Root-level integration and regression tests executed with Bun.
- `docker/` — Dockerfiles and container setup for local development and deployment.
- `docs/` — Project documentation (architecture, API, database, roadmap, images).
- `.github/` — GitHub Actions CI workflows and repository automation configs.
- `.husky/` — Git hooks for `commitlint` and `lint-staged` quality checks.
- `.vscode/` — Shared VS Code workspace configuration.

*Note: Dependency, build, cache, and local agent/tool directories (`node_modules/`, `.turbo/`, `.cache/`, `.vercel/`, `graphify-out/`, `.claude/`, `.codex/`, `.commandcode/`, `.opencode/`, `.impeccable/`, `.superpowers/`) are excluded via `.antigravityignore`.*
