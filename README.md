Workspace OS
Workspace OS is a collaborative web application for organizing projects, managing tasks and working together on shared boards. Its workbench combines project tools in a customizable interface with resizable panels and account-level plugins.
Open Workspace OS · Deployment guide · Architecture
The project is in active development. The current application has no paid-plan restrictions.
Features
Workspaces, member invitations, roles and board-level access control.
Kanban boards, drag-and-drop tasks, priorities, assignees, deadlines, checklists, templates and archives.
Personal dashboard with assigned tasks, upcoming deadlines, events and persistent workbench layout preferences.
Collaborative canvas with drawing, shapes, sticky notes, images, zoom, pan and Socket.IO-based presence and cursor updates.
Threaded comments, notifications and notification preferences.
PostgreSQL full-text search and board-scoped file uploads.
Trello JSON import with preview and confirmation. Imports are one-time copies, not live synchronization.
Email-verified registration, password reset, JWT sessions and administrative audit tools.
Plugins
Plugins belong to individual accounts and work across accessible workspaces without bypassing workspace roles or board permissions.
Plugin
Capability
Time tracking
Start and stop personal task timers
Task voting
Add or remove a vote on a task
GitHub
Browse public repositories and open issues
Slack
Send messages to authorized public channels
Google Calendar
Read upcoming primary-calendar events
External connectors require OAuth credentials and server configuration. Custom third-party extensions are not supported yet. See the plugin setup guide.
Technology
Layer
Stack
Web
Next.js 16, React 19, TypeScript, Tailwind CSS 4, dnd-kit
API
NestJS 11, Node.js, REST, Zod
Database
PostgreSQL, Drizzle ORM
Collaboration
Socket.IO
Authentication
JWT access and refresh tokens, Argon2, role-based access control
Email
Gmail API or Resend
Storage
Local disk (development), S3-compatible storage or Vercel Blob
Tooling
pnpm 9, Turborepo, ESLint, Prettier
Testing
Jest, Supertest, Bun, PGlite
Deployment
Vercel, Render, Neon
Redis is reserved for future distributed infrastructure. The current API does not require a Redis connection.
Architecture
flowchart TD
    Browser["Browser · Next.js / React"]
    API["NestJS API"]
    DB[("PostgreSQL")]
    Storage["File storage"]
    Mail["Email provider"]
    Plugins["External plugin APIs"]
    Browser <-->|REST / Socket.IO| API
    API <--> DB
    API --> Storage
    API --> Mail
    API --> Plugins
The frontend and backend are independently deployable applications in a pnpm monorepo. The API handles authentication, workspace membership and board-level authorization. Drizzle manages database schemas and migrations.
workspace-app/
├── apps/
│   ├── web/           Next.js application
│   └── api/           NestJS API
├── packages/
│   └── database/      Schema, migrations and database client
├── docker/            Local database infrastructure
├── docs/              Architecture and feature documentation
├── render.yaml        API deployment configuration
├── pnpm-workspace.yaml
└── turbo.json
Local development
Use Node.js 22 or later, pnpm 9, Git and a running PostgreSQL instance. Docker Compose provides a convenient local database. Bun is needed for some regression tests. The following commands assume a Unix-compatible shell (Linux, macOS or WSL) with pnpm installed.
git clone https://github.com/sakib-mustafa-ak/workspace-app.git
cd workspace-app
pnpm install --frozen-lockfile
docker compose -f docker/compose.yml up -d postgres
Create a root .env file with this minimal configuration for the bundled PostgreSQL service:
NODE_ENV=development
PORT=4000
APP_PUBLIC_BASE_URL=http://localhost:3000
DATABASE_URL=postgresql://workspace:workspace123@localhost:5433/workspace
JWT_ACCESS_SECRET=local_access_secret_replace_me
JWT_REFRESH_SECRET=local_refresh_secret_replace_me
MAIL_PROVIDER=recorder
DEV_MAIL_INBOX_ENABLED=true
STORAGE_DRIVER=local
These are local development credentials only. Use independently generated secrets and a private database in production. See .env.example for optional settings. Omit unused optional URL settings rather than leaving them blank. Never commit a populated .env.
Apply migrations, build the shared database package and start both applications:
pnpm --filter @repo/database migrate
pnpm --filter @repo/database build
pnpm dev
Service
URL
Web
http://localhost:3000
API
http://localhost:4000/api/v1
API health
http://localhost:4000/api/v1/health
The development mail recorder is local-only. Configure Gmail API or Resend for real verification and password-reset email. For hosted web deployments, set NEXT_PUBLIC_API_URL to the deployed API base URL, including /api/v1.
Checks
Run from the repository root:
pnpm lint
pnpm check-types
pnpm build
pnpm --filter api test --runInBand
pnpm --filter @repo/database check-migrations
Additional integration and regression checks:
pnpm --filter @repo/database build
pnpm --filter api build
pnpm --filter api test:trello-integration
pnpm --filter api test:email-integration
pnpm --filter api test:workspace-home
pnpm --filter api test:plugins
pnpm test:web-session
pnpm test:subscription-free
Integration checks use disposable databases and mocked external providers. They do not establish live email delivery, provider OAuth connectivity or hosted browser acceptance. The 7 December 2026 readiness audit records available evidence and outstanding checks.
Deployment
The documented deployment uses Vercel for the frontend, Render for the API and Neon for PostgreSQL. See DEPLOYMENT.md for environment variables, migrations and release procedures.
Deploy compatible API and web versions together. Apply migrations without resetting production data, and verify registration, board permissions, imports, collaboration and configured providers against the hosted application.
What's next
Complete hosted browser and external-provider acceptance testing.
Improve collaboration, reliability and performance.
Add collaborative documents and a more extensible plugin system.
Connect AI assistance to real workspace data; existing AI endpoints are scaffolding, not a finished AI product.
These are development priorities, not a release schedule.
Further reading
System architecture
Feature specifications
Workspace home and board access
Trello import
Account-wide plugins
Gmail API setup
Deployment guide
Contributing
Open an issue to discuss bugs or proposed changes. For code contributions, create a branch, include relevant tests and open a pull request. Keep credentials and personal workspace data out of commits.
