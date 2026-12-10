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

## 3. Key Architecture Decision Records (ADRs)

| ID | Decision | Rationale |
| --- | --- | --- |
| **ADR-001** | **pnpm + Turborepo monorepo** separating `apps/*` and `packages/*` | Enables shared code, consistent tooling, and cached task pipelines across apps. |
| **ADR-002** | **End-to-end TypeScript** with Next.js (`apps/web`) and NestJS (`apps/api`) | Maximizes type sharing, validation reuse, and contributor velocity. |
| **ADR-003** | **PostgreSQL (Drizzle) + Redis (Socket.IO) + Cloudflare R2** | Separates relational persistence, ephemeral real-time fan-out, and object storage. |
| **ADR-004** | **Design-first workflow** in `ARCHITECTURE.md` | Prevents rework and keeps agent-assisted diffs focused and reviewable. |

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
