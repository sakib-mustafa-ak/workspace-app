# Workspace OS Pre-Release Stabilization Report

**Branch:** `stabilize/workspace-os-pre-release` (created from `main` at `f33c4d1`, preserving all prior work)
**Date:** 2026-12-18
**Status:** Local stabilization & verification complete; ready for daily personal use; staging/production deployment gated on external PostgreSQL migration, production mail credentials, and optional Notion OAuth credentials.

---

## 1. Changes Implemented

### Phase 1 — Preservation
- Created dedicated stabilization branch `stabilize/workspace-os-pre-release` from `main` without discarding or overwriting any uncommitted changes.
- Kept temporary review artifacts (`workspace-review.diff`) outside the repository and ignored via `.gitignore`.

### Phase 2 — Targeted Corrections
1. **Command Palette Pagination Bounded by API `MAX_SEARCH_OFFSET` (`500`):**
   - `apps/api/src/modules/search/services/search.service.ts`: Added `maxOffset: MAX_SEARCH_OFFSET` (`500`) to `SearchGlobalResponse` and guarded `hasMore` with `offset + limit <= MAX_SEARCH_OFFSET`.
   - `apps/web/lib/search.ts`: Added `MAX_SEARCH_OFFSET = 500`, `maxOffset?: number` on `SearchResponse`, and `getNextSearchOffset(data)` returning `null` when `offset + limit > maxOffset` or `hasMore` is `false`.
   - `apps/web/components/workbench-search.tsx`: Removed three duplicate `"Load more search results"` button blocks accidentally placed inside the `error`, `loading`, and `empty` view branches; kept pagination strictly inside `viewState === "results"` using `getNextSearchOffset(results)` and added `"Refine your search to view more results."` when results exceed the 500-offset cap.
2. **Prevent Stale Search Results Activation During Loading:**
   - `apps/web/components/workbench-search.tsx`: Set `tabIndex={selectionAllowed ? 0 : -1}` and `aria-disabled={!selectionAllowed || undefined}` on result `<Link>` options, guarded `onMouseEnter` and `onClick` with `selectionAllowed`, and kept `pointer-events-none opacity-50`, `aria-busy={!selectionAllowed}`, and keyboard arrow/Enter blocking while debouncing or loading.
3. **Focus Session Revision Tracking:**
   - `packages/database/src/schema/plugins/index.ts` & `packages/database/src/migrations/0012_focus_and_notion_plugins.sql`: Added `revision integer NOT NULL DEFAULT 1` and `CONSTRAINT "focus_sessions_valid_revision" CHECK ("focus_sessions"."revision" >= 1)` to `focus_sessions`.
   - `apps/api/src/modules/plugins/focus-timer.dto.ts` & `focus-timer.controller.ts`: Added `FocusRevisionDto` (`expectedRevision?: number`) on `pause`, `resume`, `stop`, and `nextPhase`.
   - `apps/api/src/modules/plugins/focus-timer.service.ts` & `focus-timer.lifecycle.ts`: Returned `revision` on `FocusSessionView`, checked `expectedRevision` inside the serialized transaction (throwing `409 Conflict` on mismatch), and monotonically incremented `revision = session.revision + 1` on `pause`, `resume`, `nextPhase`, and `cancelActiveFocusSessionOnTx`.
4. **Focus Timer Multi-Tab Synchronization:**
   - `apps/web/lib/focus-timer.ts`: Added `shouldApplyFocusState(current, incoming)` to reject out-of-order responses with a lower `revision` for the same session (or older `serverNow`), and deduplicated `BroadcastChannel` + `localStorage` `storage` events by `nonce` in `subscribeFocusSync`.
   - `apps/web/components/focus-timer-widget.tsx`: Added `refreshSeqRef` + `AbortController` (`refreshAbortRef`) so stale `GET /current` responses cannot overwrite newer local mutations or cross-tab syncs, forwarded `expectedRevision` on `pause`/`resume`/`nextPhase`/`stop`, and handled `409 Conflict` by refreshing and displaying `"Timer updated in another tab — synced latest state."`.
5. **Consistent Locking Boundaries:**
   - `apps/api/src/modules/plugins/focus-timer.service.ts`: Moved `lockUserTimers(tx, userId)` to the start of `current()` (before reading `accountPlugins` settings/enabled state and `focusSessions`) and `updatePreferences()` (before `lockPlugin`), establishing a uniform lock order (`users` → `account_plugins` → `focus_sessions` / `task_time_entries`) across all focus and plugin timer methods.
6. **Explicit `127.0.0.1` Binding on Local Demo Launcher:**
   - `scratch/local-canvas-demo-api.mjs`: Updated `app.listen(4000, '127.0.0.1')` and `publicBaseUrl: 'http://127.0.0.1:3000'` so the disposable demo API never binds to `0.0.0.0` or external interfaces.
7. **Prevent Demo Auth Bypasses in Production:**
   - `scratch/local-canvas-demo-api.mjs`: Added an explicit startup guard refusing execution (`exit(1)`) when `NODE_ENV === 'production'`, `VERCEL`, `RAILWAY_ENVIRONMENT`, or `FLY_APP_NAME` is set, and deleted all sensitive database/mail/OAuth/JWT/Redis/Sentry environment variables.
   - Confirmed repository code (`AuthService.register`, `JwtAuthGuard`, `resolvePostLoginRoute`) enforces verified-email authentication (`emailVerifiedAt` remains `null` on normal signup and routes to `/auth/check-email`).

---

## 2. Issues Resolved

- Eliminated `400 Bad Request` errors when paging past `offset = 500` in the command palette (`getNextSearchOffset` + `maxOffset` guard).
- Removed duplicate `"Load more search results"` buttons from `error`/`loading`/`empty` palette states.
- Blocked mouse click, hover, Tab focus, and Enter activation of stale command palette results while a newer query is debouncing or in flight.
- Eliminated Focus Timer cross-tab split-brain/overwrite races via DB-backed `revision`, `expectedRevision` `409` conflict detection, nonce-deduplicated `BroadcastChannel`/`storage` sync, abortable `refresh()`, and `shouldApplyFocusState`.
- Eliminated inconsistent read/lock ordering in `FocusTimerService.current()` and `updatePreferences()`.
- Restricted the disposable demo server strictly to `127.0.0.1` and blocked production execution.

---

## 3. Remaining Issues & Blockers

1. **Docker Desktop Stopped — External PostgreSQL `drizzle-kit migrate` Not Run:**
   - `docker.exe` is installed, but the Docker daemon (`//./pipe/dockerDesktopLinuxEngine`) is not running, and no local PostgreSQL service is installed. Migrations were verified exhaustively via `@electric-sql/pglite` (`packages/database/scripts/check-migrations.mjs` and `verify-migration-0012.mjs`), **not** via `drizzle-kit migrate` against a standalone PostgreSQL/Neon server.
2. **Production Email Delivery Not Verified Live:**
   - Neither `RESEND_API_KEY` nor Gmail OAuth (`MAIL_PROVIDER=gmail`, `GMAIL_USER`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`) was exercised against a real inbox in this session.
   - **Root-cause investigation of the email verification problem:**
     - `apps/api/src/config/configuration.ts` defaults `mail.provider` to `env.MAIL_PROVIDER ?? (env.RESEND_API_KEY ? 'resend' : 'recorder')`.
     - `apps/api/src/config/env.schema.ts` rejects `recorder` in `NODE_ENV=production` and requires either `RESEND_API_KEY` + a verified-domain `MAIL_FROM` (rejecting `@resend.dev`) OR full Gmail OAuth credentials (`GMAIL_USER`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` with matching `MAIL_FROM`).
     - In `apps/api/src/modules/auth/mail/resend-mail.provider.ts`, if `RESEND_API_KEY` is missing or invalid, or `MAIL_FROM` is not a verified Resend domain, `ResendMailProvider.send()` fails; `AuthController.register()` catches delivery errors after user commit and logs `Signup verification delivery failed; the user can request a fresh link.` while leaving the account unverified (`emailVerifiedAt: null`), which traps users on `/auth/check-email`.
     - Additionally, `EmailDomainService` performs live DNS MX/A/AAAA lookups on registration (`timeout 4500ms`); local/non-routable domains (e.g., `.local`) or DNS outages are rejected with `INVALID_EMAIL_DOMAIN` / `EMAIL_CHECK_UNAVAILABLE`.
3. **Live Notion OAuth Not Verified Against Real Notion Workspace:**
   - `check-notion-import.mjs` and `notion-import.spec.ts` verified Notion OAuth and import flows against mocked `https://api.notion.com/v1/*` responses. Live Notion Developer Portal OAuth remains unverified until configured with real credentials (`PLUGIN_NOTION_CLIENT_ID`, `PLUGIN_NOTION_CLIENT_SECRET`, `PLUGIN_TOKEN_ENCRYPTION_KEY`, `APP_PUBLIC_BASE_URL`).
4. **Windows CRLF Line-Ending Warnings:**
   - `git diff` reports `LF will be replaced by CRLF` warnings on several modified files until normalized at commit time.

---

## 4. Test Results & Supporting Evidence

All checks below were executed after the final source edits:

| Check | Result | Scope / Evidence |
| :--- | :--- | :--- |
| `bun run --cwd packages/database build` | **Passed** | Compiled updated `@repo/database` schema (`focusSessions.revision`) |
| `bun run --cwd packages/database check-migrations` | **Passed** | Applied `0000`–`0012` sequentially; preserved seeded data |
| `verify-migration-0012.mjs` (`PGlite`) | **Passed** | Fresh `0000..0012` + populated `0011 -> 0012` upgrade, `focus_sessions.revision` NOT NULL + `CHECK`, unique indexes, FK `RESTRICT`/`SET NULL` |
| `bun run --cwd apps/api test --runInBand` | **Passed** | **61/61 suites, 508/508 tests** |
| `bun run --cwd apps/api check-types` | **Passed** | `tsc --noEmit` (0 errors) |
| `bun run --cwd apps/api lint` | **Passed** | `eslint --max-warnings 0` (0 errors, 0 warnings) |
| `bun run --cwd apps/api build` | **Passed** | `nest build` |
| `bun run test:web-session` | **Passed** | **45/45 tests, 233 assertions** across 5 files (including `command-palette.test.ts`, `focus-timer.test.ts`, `auth-session.test.ts`, `api-session.test.ts`, `canvas-tools.test.ts`) |
| `bun run test:retirement` | **Passed** | **3/3 tests, 11 assertions** |
| `bun run --cwd apps/web check-types` | **Passed** | `next typegen && tsc --noEmit` |
| `bun run --cwd apps/web lint` | **Passed** | `eslint --max-warnings 0` |
| `bun run --cwd apps/web build` | **Passed** | `next build` (all 30 routes compiled cleanly) |
| `check-search-auth.mjs` | **Passed** | SQL ACL isolation, wildcard escaping, bounded pagination (`offset <= 500`), deterministic ordering |
| `check-focus-timer.mjs` | **Passed** | `JwtAuthGuard`, cross-workspace locks, capped time on pause/disable, manual-stop `409`, concurrent `next-phase`, `expectedRevision` `409`/`201`, skipped vs completed cycles |
| `check-notion-import.mjs` | **Passed** | Mocked OAuth, replay board-access revalidation (`403`), destination-bound idempotency (`409`), restricted-board preview isolation, stale `IN_PROGRESS` recovery |
| `check-plugins.mjs` | **Passed** | Plugin catalog, account isolation, encryption, mocked provider refresh & disconnect |
| `check-auth-sessions.mjs` | **Passed** | Change-password, session list/revoke, JWT/refresh invalidation, impersonation lifecycle |
| `check-email-verification.mjs` | **Passed** | Hashed tokens, resend invalidation, single-use CAS, rollback |
| `check-invitations.mjs` | **Passed** | Workspace-scoped revocation, verified-email match, concurrency, rollback |
| Demo loopback & production refusal check | **Passed** | `Get-NetTCPConnection` showed `127.0.0.1:4000` & `127.0.0.1:3000`; `NODE_ENV=production` exited `1` |
| `verify-real-browser-collab.mjs` (Headless Edge CDP) | **Passed** | **2 isolated browser sessions** (`alice@demo.local` + `bob@demo.local`): real pointer rectangle draw -> live Layers sync -> reload persistence -> Select + Delete -> live removal + reload `0` objects. **2 concurrent tabs** in Browser A: Start -> live Tab 2 sync -> simultaneous Pause convergence -> Stop -> idle sync. |
| Port release verification | **Passed** | Temporary daemons stopped; `Get-NetTCPConnection` confirmed ports `3000` and `4000` released; `0` background tasks running |

---

## 5. Security Considerations

- **Loopback & Production Isolation:** Disposable demo launcher binds strictly to `127.0.0.1`, clears all sensitive env vars, and aborts (`exit(1)`) if `NODE_ENV === 'production'` or cloud platform variables are present. Repository auth continues to require verified email (`emailVerifiedAt !== null`) and active `SessionRepository` rows.
- **Authorization Boundaries:** Global search, Dashboard tasks, Focus Timer, and Notion Import all enforce active workspace membership and `boardVisibleTo` / `BoardAccessService.require` server-side before returning previews, counts, or replayed import results.
- **Secrets & External Requests:** Credentials remain AES-256-GCM encrypted server-side with CAS rotation on Notion refresh; outbound Notion calls are pinned to `https://api.notion.com/v1/` with `redirect: 'error'`, `45s` total deadline, and `40`-request budget; zero automatic external attachment fetching.

---

## 6. Git Status

- **Current Branch:** `stabilize/workspace-os-pre-release`
- **Modified Tracked Files (31):** `.env.example`, `.gitignore`, `ARCHITECTURE.md`, `apps/api/scripts/check-plugins.mjs`, `apps/api/src/config/configuration.ts`, `apps/api/src/config/env.schema.ts`, `apps/api/src/modules/boards/repositories/boards.repository.ts`, `apps/api/src/modules/plugins/{plugin-catalog,plugin-provider.service,plugins.module,plugins.service}.ts`, `apps/api/src/modules/search/{search.module.ts,controllers/search.controller.ts,services/search.service.ts,services/search.service.spec.ts}`, `apps/api/src/modules/tasks/{controllers/tasks.controller.ts,controllers/tasks.controller.spec.ts,repositories/tasks.repository.ts,services/tasks.service.ts,services/tasks.service.spec.ts}`, `apps/web/app/{dashboard/page.tsx,plugins/callback/[provider]/page.tsx}`, `apps/web/components/{account-plugins,authenticated-layout,workbench-chrome,workbench-search}.tsx`, `apps/web/contexts/auth-context.tsx`, `apps/web/lib/{api,tasks}.ts`, `packages/database/src/migrations/meta/_journal.json`, `packages/database/src/schema/plugins/index.ts`.
- **Untracked Project Files (26):** `WORKSPACE_OS_STABILIZATION_REPORT.md`, `packages/database/src/migrations/0012_focus_and_notion_plugins.sql`, `apps/api/src/modules/tasks/dto/list-user-tasks-query.dto.ts`, `apps/api/src/modules/search/{dto,repositories}/*`, `apps/api/src/modules/plugins/{focus-timer.controller,focus-timer.dto,focus-timer.lifecycle,focus-timer.service,focus-timer.service.spec,notion-import.controller,notion-import.dto,notion-import.service,notion-import.spec,notion-parser,notion-provider.service}.ts`, `apps/api/scripts/{check-focus-timer,check-notion-import,check-search-auth}.mjs`, `apps/web/components/{focus-timer-widget,notion-import-panel}.tsx`, `apps/web/lib/{focus-timer,notion-import,search}.ts`, `tests/web/{command-palette,focus-timer}.test.ts`.
- **Commits / Pushes:** None performed (`main` untouched).

---

## 7. Instructions for Manually Verifying Unresolved Workflows

### A. Disposable PostgreSQL Migration Runner (`drizzle-kit migrate`)
1. Start Docker Desktop, then run a disposable PostgreSQL 16 container:
   ```powershell
   docker run --name ws-mig-test -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=workspace_test -p 5439:5432 -d postgres:16
   ```
2. Point `DATABASE_URL` in a single shell session to `postgresql://postgres:postgres@127.0.0.1:5439/workspace_test` and run:
   ```powershell
   pnpm --filter @repo/database migrate
   ```
3. Verify `focus_sessions` (including `revision`), `notion_import_runs`, `plugin_security_audit_logs`, and `account_plugins.settings` exist, then remove the disposable container (`docker rm -f ws-mig-test`).

### B. Production Email Verification Delivery
1. **Using Resend:** Set `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM=<verified-domain-sender>`, and `APP_PUBLIC_BASE_URL` on staging API.
2. **Or using Gmail API:** Set `MAIL_PROVIDER=gmail`, `GMAIL_USER`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, and matching `MAIL_FROM`.
3. Register a real test email address on staging, confirm the verification email arrives, click the verification link (`/auth/verify-email?token=...`), and verify sign-in proceeds to `/onboarding` or `/dashboard`.

### C. Live Notion OAuth & Import Verification
**Requirements:**
- A Notion Public Integration created in the Notion Developer Portal with **"Read content"** capability enabled and Redirect URI set to `<APP_PUBLIC_BASE_URL>/plugins/callback/notion`.
- Staging/API environment variables: `APP_PUBLIC_BASE_URL`, `PLUGIN_TOKEN_ENCRYPTION_KEY` (base64 32-byte key), `PLUGIN_NOTION_CLIENT_ID`, `PLUGIN_NOTION_CLIENT_SECRET`.
- **Steps:** Sign in → open **Plugins** → confirm **Notion** shows **Connect** (not `"Setup required"`) → click **Connect** → authorize a test Notion page/database → preview and import into a workspace board → verify local editable board/tasks are created and **Disconnect** clears credentials cleanly.

---

## 8. Readiness for Daily Personal Use

**Ready.** All core daily workflows—workspace/board/task management, assigned-only Dashboard Tasks, `Ctrl/⌘ K` Command Palette navigation, continuous collaborative Canvas with real-time sync and reload persistence, and timestamp-based multi-tab Focus Timer—are verified locally end-to-end with unit, integration, and real headless browser tests.

---

## 9. Readiness for Staging and Production Deployment

- **Staging:** **Ready once migration `0012` is applied and staging email env vars are configured.** Run `pnpm --filter @repo/database migrate` against the staging DB first, then deploy `apps/api` and `apps/web` (with `NEXT_PUBLIC_API_URL` set).
- **Production:** **Conditionally ready — requires:**
  1. Applying migration `0012_focus_and_notion_plugins.sql` via `drizzle-kit migrate` against a staging/disposable PostgreSQL instance first, then production.
  2. Validating real email delivery (Resend verified domain or Gmail OAuth) on staging before opening registration in production.
  3. Configuring `PLUGIN_NOTION_CLIENT_ID` + `PLUGIN_NOTION_CLIENT_SECRET` if Notion import should be active (otherwise it safely displays `"Setup required"`).
  4. Code review and merge of `stabilize/workspace-os-pre-release` into `main` via PR (never push unverified changes directly to `main`).
