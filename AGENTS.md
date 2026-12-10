# Workspace Agent Rules (`workspace-app`)

Strict rules for all AI agent sessions in this repository.

## 1. Token Efficiency
- **Read only what is needed:** Target specific files and line ranges for the current task. Never scan the entire repository or print full files when a targeted diff or summary suffices.
- **Respect `.antigravityignore`:** Never read or inspect `node_modules/`, `.next/`, `dist/`, `build/`, `.turbo/`, `graphify-out/`, lockfiles, logs, or binary/media assets.
- **Keep outputs concise:** Summarize command output and explanations briefly; avoid boilerplate or restating unchanged code.

## 2. Design First
- **Document before coding:** Before implementing any new feature, module, API contract, or database schema change, outline the **Interface**, **Data Flow**, and **Edge Cases** in [`ARCHITECTURE.md`](./ARCHITECTURE.md) and wait for explicit user confirmation.
- **Record architectural decisions:** Add a concise ADR in `ARCHITECTURE.md` whenever introducing a significant structural pattern or cross-package boundary change.

## 3. Implementation Standards
- **Modular, typed TypeScript:** Write clean, strictly typed code following existing monorepo conventions (`apps/*` and `packages/*`), Prettier formatting, `cspell` spelling rules, and conventional commits (`commitlint`).
- **Tests for core logic:** Add or update unit tests alongside core business logic and shared package changes.
- **Targeted verification:** Run only the relevant test suite, linter, or type-check for modified modules (e.g., `bun test <path>` or `pnpm --filter <pkg> check-types`) rather than the full monorepo suite unless explicitly requested.

## 4. Code Review Readiness
- **One concern per diff:** Keep every change scoped to a single logical concern so it is straightforward to review in a cross-model pass or GitHub PR.
- **No drive-by churn:** Avoid unrelated refactors, file moves, or formatting edits outside the files required for the task.

## 5. Safety
- **No destructive actions:** Never run destructive shell commands, delete data, or modify git history (`rebase`, `amend`, force-push, hard reset).
- **Protect secrets:** Never read, print, or commit `.env` files, keys, or credentials.
- **Approval for dependencies:** Never install, remove, or upgrade dependencies without explicit user approval.
