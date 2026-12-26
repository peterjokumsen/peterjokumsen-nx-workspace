# AGENTS.md

Nx monorepo (Angular/TypeScript). Package manager: **pnpm**.

## Workflow

- Branch: `<feat|fix>/<issue-#>-<slug>` (see global `~/.config/opencode/AGENTS.md`).
- Every task tied to a GitHub issue; create one if missing.
- Conventional commits. Keep changes scoped to the issue.

## Before you commit / push

- `pnpm run prep-commit` — format + lint + test affected (uncommitted).
- `pnpm run prep-push` — format check + lint/test/build affected vs `origin/main`.
- Do not bypass without explicit authorization.

## Nx

- Discover projects: `pnpm nx projects` / `pnpm nx show projects`.
- Run tasks: `pnpm nx <target> <project>`; affected: `pnpm nx affected -t <target>`.
- Use generators (`pnpm nx g ...`) instead of hand-scaffolding.
- Respect project boundaries and shared libs (`ng-libs/*`, `ts-libs/*`).

## Conventions

- Angular, TypeScript, SCSS, Jest/Vitest per existing project setup.
- Reuse shared libraries; avoid new dependencies and duplication.
- Preserve unrelated user changes.

## Docs

- README uses `npm` commands; prefer `pnpm` (see `package.json` scripts).
- `prep.mdc` mirrors the prep-commit/prep-push steps.

## Validation

- Add/update tests for behavioral changes.
- Run lint, unit tests, builds (and E2E where relevant).
- Review final diff before committing.
