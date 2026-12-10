# Workspace OS

A collaborative, customizable workspace for managing projects, organizing tasks and working together.

Workspace OS brings project management, visual collaboration and personal productivity into a single workbench. Its modular architecture and account-wide plugin system allow users to adapt their working environment to their needs.

[Live Application](https://workspace-app-web.vercel.app) · [Documentation](docs/) · [Deployment Guide](DEPLOYMENT.md) · [Report an Issue](https://github.com/sakib-mustafa-ak/workspace-app/issues)

![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?style=flat-square&logo=nestjs)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Status](https://img.shields.io/badge/Status-Active_Development-2ea44f?style=flat-square)

## Overview

Modern workflows often require separate applications for project management, brainstorming, scheduling and team collaboration.

Workspace OS explores a different approach: a unified, extensible workbench where users can organize their projects and customize their working environment without constantly switching between applications.

Inspired by the flexibility of IDE-style interfaces, Workspace OS is designed around modular tools, persistent workspaces and account-level extensions.

The current application is free to use, without paid-plan restrictions.

## Features

### Workspace Management

- Multiple personal and team workspaces
- Member invitations and ownership management
- Role-based access control
- Board-specific access permissions
- Workspace settings and administration
- Activity tracking and audit history

### Project and Task Management

- Kanban boards
- Drag-and-drop task organization
- Task priorities, assignees and due dates
- Task checklists
- Board templates
- Board archiving and restoration
- Calendar views
- Personal task dashboard
- Upcoming and overdue tasks

### Customizable Workbench

- IDE-inspired workspace interface
- Resizable panels
- Persistent layout preferences
- Workspace navigation
- Personal events and scheduling
- Integrated productivity tools

### Collaborative Canvas

- Freehand drawing
- Shapes and connectors
- Sticky notes
- Text and images
- Zoom and pan
- Real-time canvas synchronization
- Live cursor presence
- Object locking
- Undo and redo

### Communication

- Threaded comments
- In-app notifications
- Notification preferences
- Email invitations
- Task assignment notifications

### Search and File Management

- PostgreSQL full-text search
- Board and task search
- Board-scoped file uploads
- Permission-aware data visibility
- Configurable storage providers

### Authentication and Security

- Email-verified registration
- JWT-based authentication
- Access and refresh token rotation
- Argon2 password hashing
- Password recovery
- Protected routes
- API rate limiting
- Server-side authorization
- Administrative audit tools

## Trello Integration

Workspace OS supports importing existing Trello boards through JSON exports.

The import process supports:

- Board structure
- Lists and cards
- Task descriptions
- Due dates
- Checklists
- Checklist completion states
- Original list and card ordering
- Import preview before confirmation

Imports are validated server-side and committed through database transactions to prevent partially created boards.

No Trello account credentials are required.

Trello import is a one-time migration rather than continuous synchronization. Members, attachments, automation rules, comments and historical activity are not imported.

See the [Trello import documentation](docs/plans/trello-board-import.md) for implementation details and limitations.

## Plugin System

Workspace OS includes an account-wide plugin system.

Users enable or connect plugins once, and those plugins become available across the workspaces they can access. Existing workspace roles and board permissions remain enforced.

| Plugin | Functionality |
| --- | --- |
| Time Tracking | Record personal time spent on tasks |
| Task Voting | Vote on tasks to help establish priorities |
| GitHub | Browse public repositories and open issues |
| Slack | Send messages to authorized public channels |
| Google Calendar | View upcoming events from a connected primary calendar |

External integrations require provider credentials and OAuth configuration.

Plugin credentials are stored server-side, and account connections are isolated from other users.

Custom third-party extensions and a public plugin marketplace remain future development goals.

See the [plugin documentation](docs/plans/workspace-plugins.md) for setup instructions, permissions and supported capabilities.

## Technology Stack

| Layer | Technologies |
| --- | --- |
| Frontend | Next.js 16, React 19, TypeScript |
| Styling | Tailwind CSS 4 |
| Interface | Lucide React, dnd-kit |
| Backend | NestJS 11, Node.js, Express |
| API | REST, Zod, class-validator |
| Database | PostgreSQL, Drizzle ORM |
| Real-time communication | Socket.IO, WebSockets |
| Authentication | JWT, JOSE, Argon2 |
| Email | Gmail API, Resend |
| File storage | Local storage, S3-compatible storage, Vercel Blob |
| Monorepo | Turborepo, pnpm |
| Testing | Jest, Supertest, Bun, PGlite |
| Monitoring | Sentry, Pino |
| Code quality | ESLint, Prettier, Husky |
| Infrastructure | Docker Compose |
| Deployment | Vercel, Render, Neon |

Redis is reserved for future distributed infrastructure. The current application does not require an active Redis connection.

## System Architecture

```mermaid
flowchart TD
    User["User / Browser"]

    Web["Next.js Frontend"]
    API["NestJS Backend"]

    Auth["Authentication & Authorization"]
    Workspace["Workspace & Project Modules"]
    Realtime["Real-time Collaboration"]
    Plugins["Plugin System"]

    DB[("PostgreSQL")]
    Storage["File Storage"]
    Email["Email Provider"]
    External["External Plugin APIs"]

    User --> Web
    Web <-->|REST API| API
    Web <-->|WebSocket| Realtime

    API --> Auth
    API --> Workspace
    API --> Realtime
    API --> Plugins

    Auth --> DB
    Auth --> Email
    Workspace --> DB
    Workspace --> Storage
    Realtime --> DB
    Plugins --> DB
    Plugins --> External
```

Workspace OS follows a modular, full-stack architecture managed through a pnpm monorepo.

The frontend and backend are independently deployable applications. Shared packages provide database infrastructure and development configuration.

The backend handles business logic, authentication, workspace permissions and data persistence. Real-time communication is implemented using Socket.IO.

## Repository Structure

```text
workspace-app/
├── apps/
│   ├── web/                  # Next.js frontend
│   └── api/                  # NestJS backend
│
├── packages/
│   └── database/             # Database schema, client and migrations
│
├── docker/                   # Local infrastructure
├── docs/                     # Architecture and feature documentation
├── tests/                    # Regression and integration checks
│
├── .env.example              # Environment configuration template
├── render.yaml               # Backend deployment configuration
├── pnpm-workspace.yaml       # Workspace configuration
├── turbo.json                # Turborepo configuration
├── package.json
├── DEPLOYMENT.md
└── README.md
```

## Getting Started

### Prerequisites

- Node.js 22 LTS or compatible newer LTS release
- pnpm 9
- Git
- PostgreSQL
- Docker and Docker Compose (optional)
- Bun (required for selected regression tests)

### 1. Clone the Repository

```bash
git clone https://github.com/sakib-mustafa-ak/workspace-app.git
cd workspace-app
```

### 2. Install Dependencies

```bash
corepack enable
corepack prepare pnpm@9.0.0 --activate
pnpm install --frozen-lockfile
```

If Corepack is unavailable in your Node.js installation, install the pinned pnpm version separately.

### 3. Start PostgreSQL

Use the provided Docker Compose configuration:

```bash
docker compose -f docker/compose.yml up -d postgres
```

Alternatively, configure an existing PostgreSQL instance.

### 4. Configure Environment Variables

Create a `.env` file in the repository root.

A minimal local development configuration:

```dotenv
NODE_ENV=development
PORT=4000

APP_PUBLIC_BASE_URL=http://localhost:3000

DATABASE_URL=postgresql://workspace:workspace123@localhost:5433/workspace

JWT_ACCESS_SECRET=local_access_secret_replace_me
JWT_REFRESH_SECRET=local_refresh_secret_replace_me

MAIL_PROVIDER=recorder
DEV_MAIL_INBOX_ENABLED=true

STORAGE_DRIVER=local
```

These credentials are intended for local development only.

Refer to [`.env.example`](.env.example) for optional email providers, file storage, monitoring and plugin configuration.

Production deployments require independently generated secrets and real email delivery configuration.

Never commit populated environment files or provider credentials.

### 5. Initialize the Database

```bash
pnpm --filter @repo/database migrate
pnpm --filter @repo/database build
```

### 6. Start the Application

```bash
pnpm dev
```

The application services will be available at:

| Service | URL |
| --- | --- |
| Frontend | http://localhost:3000 |
| Backend API | http://localhost:4000/api/v1 |
| API Health | http://localhost:4000/api/v1/health |

The commands above assume a Unix-compatible shell such as Linux, macOS or WSL.

## Development Commands

Run commands from the repository root.

| Command | Description |
| --- | --- |
| `pnpm dev` | Start development services |
| `pnpm build` | Build applications and shared packages |
| `pnpm lint` | Run lint checks |
| `pnpm check-types` | Run TypeScript checks |
| `pnpm format` | Format supported source files |
| `pnpm --filter api test` | Run backend tests |
| `pnpm --filter api test:e2e` | Run backend end-to-end tests |
| `pnpm --filter @repo/database migrate` | Apply database migrations |
| `pnpm --filter @repo/database studio` | Open Drizzle Studio |

## Testing and Verification

Workspace OS includes unit, integration and regression tests covering core application behavior.

The test coverage includes:

- Authentication and session management
- Email verification
- Workspace permissions
- Board-specific access control
- Task and checklist operations
- Trello import validation
- Database transactions
- Plugin permissions and account isolation
- Notifications
- Real-time collaboration
- Database migrations

Run the primary checks:

```bash
pnpm lint
pnpm check-types
pnpm build
pnpm --filter api test --runInBand
pnpm --filter @repo/database check-migrations
```

Additional integration checks:

```bash
pnpm --filter @repo/database build
pnpm --filter api build

pnpm --filter api test:trello-integration
pnpm --filter api test:email-integration
pnpm --filter api test:workspace-home
pnpm --filter api test:events
pnpm --filter api test:plugins

pnpm test:web-session
pnpm test:subscription-free
pnpm test:retirement
```

The integration tests use disposable databases and mocked external providers. They do not modify production data or establish live provider connectivity.

See the [Project 300 readiness audit](docs/project-300-readiness.md) for recorded verification results and outstanding acceptance checks.

## Deployment

Workspace OS uses independently hosted frontend, backend and database services.

```mermaid
flowchart LR
    User["User"]
    Vercel["Vercel<br/>Next.js Frontend"]
    Render["Render<br/>NestJS API"]
    Neon[("Neon<br/>PostgreSQL")]

    User --> Vercel
    Vercel <-->|REST / WebSocket| Render
    Render <--> Neon
```

| Component | Provider |
| --- | --- |
| Frontend | Vercel |
| Backend | Render |
| Database | Neon |
| Transactional email | Gmail API or Resend |
| Object storage | Configurable provider |
| Error monitoring | Optional Sentry integration |

**Application:** https://workspace-app-web.vercel.app

**API health:** https://workspace-api-8387.onrender.com/api/v1/health

For production deployment, configure the frontend API URL:

```dotenv
NEXT_PUBLIC_API_URL=https://workspace-api-8387.onrender.com/api/v1
```

Refer to the [Deployment Guide](DEPLOYMENT.md) for environment variables, provider configuration, database migrations and release procedures.

Live service availability and external integrations must be verified independently after deployment.

## Roadmap

The long-term goal is to develop Workspace OS into an extensible productivity platform rather than a fixed project management application.

### Current Development Priorities

- Production reliability and performance
- Improved mobile and desktop experience
- Expanded automated testing
- External integration verification
- Stronger security and observability
- Improved collaboration workflows

### Future Development

- Real-time collaborative documents
- Integrated knowledge management
- Advanced canvas collaboration
- Workflow automation
- Public plugin SDK
- Third-party plugin marketplace
- GitHub and external service integration expansion
- Offline support and synchronization
- Desktop and mobile applications
- Self-hosted deployment options

### Intelligent Productivity

Future research and development may explore:

- Dependency-aware task scheduling
- Intelligent task prioritization
- Team workload optimization
- Project bottleneck detection
- Context-aware search
- Automated workflow recommendations
- AI-assisted project summaries

Existing AI endpoints provide an initial integration scaffold. Production-ready AI assistance using actual workspace data remains future work.

## Project Philosophy

Workspace OS is developed around five principles:

**Modularity**  
Features should evolve independently without requiring unnecessary changes across the application.

**Extensibility**  
Users should be able to adapt their working environment through integrations and plugins.

**Collaboration**  
Shared workspaces should make team coordination easier while respecting access boundaries.

**Customization**  
The interface should adapt to the user's workflow rather than force a single working pattern.

**Reliability**  
New functionality should be supported by clear business rules, validation and reproducible tests.

## Documentation

| Document | Description |
| --- | --- |
| [Project Blueprint](docs/ProjectBlueprint.md) | Project requirements and design direction |
| [System Architecture](docs/architecture/system-overview.md) | Application architecture and data flow |
| [Database Schema](docs/database/schema.md) | Database design |
| [Feature Documentation](docs/features/) | Individual feature specifications |
| [Workspace Home](docs/plans/workspace-home.md) | Workspace dashboard and access controls |
| [Trello Import](docs/plans/trello-board-import.md) | Trello migration implementation |
| [Plugin System](docs/plans/workspace-plugins.md) | Account-wide plugin architecture |
| [Gmail API Setup](docs/plans/gmail-api-setup.md) | Transactional email configuration |
| [Deployment Guide](DEPLOYMENT.md) | Production deployment instructions |
| [Readiness Audit](docs/project-300-readiness.md) | Verification evidence and remaining checks |

## Contributing

Contributions, bug reports and technical discussions are welcome.

1. Fork the repository.
2. Create a feature branch.
3. Implement and test your changes.
4. Follow existing project conventions.
5. Submit a pull request describing the changes.

Do not include credentials, personal workspace data or unrelated generated files in commits.

For substantial architectural changes, open an issue before implementation.

## Project Status

Workspace OS is under active development.

Core workspace management, project boards, task management, email verification, Trello import, collaborative canvas infrastructure and account-wide plugins are implemented in the repository.

Hosted browser acceptance, external provider connectivity and production reliability remain areas of ongoing verification.

---

**Workspace OS**

One workspace. Your workflow.
