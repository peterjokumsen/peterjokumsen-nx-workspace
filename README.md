# PeterJokumsen `Nx` Workspace

[![CI](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/actions/workflows/ci-all.yml/badge.svg)](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/actions/workflows/ci-all.yml)
[![CD](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/actions/workflows/deploy.yml/badge.svg)](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/actions/workflows/deploy.yml)

This repository is meant as a playground of sorts, that I've created as a collection of applications and libraries, to play around with theories.

## Applications

### Blog

<a href="https://blog.peterjokumsen.com" target="_blank" rel="noreferrer"><img alt="Peter Jokumsen Blog" src="https://blog.peterjokumsen.com/assets/logo-150.webp" width="150"></a>

Application, located in [`apps/blog`](./apps/blog), is the initial project, to be used as a blog to share with posts and articles.

Hosted as an [Azure Static Web App](https://docs.microsoft.com/en-us/azure/static-web-apps/overview), using bicep for infrastructure as code, at [https://blog.peterjokumsen.com](https://blog.peterjokumsen.com).

### Bullet Journal

<a href="https://bullet-journal.peterjokumsen.com" target="_blank" rel="noreferrer"><img alt="Bullet Journal" src="https://bullet-journal.peterjokumsen.com/logo-150.webp" width="150"></a>

Application, located in [`apps/bullet-journal`](./apps/bullet-journal). This an application to apply my approach to working on, and tracking, tasks.

Hosted as an [Azure Static Web App](https://docs.microsoft.com/en-us/azure/static-web-apps/overview), using bicep for infrastructure as code, at [https://bullet-journal.peterjokumsen.com](https://bullet-journal.peterjokumsen.com).

### BB Score

<!-- <a href="https://bb-score.peterjokumsen.com" target="_blank" rel="noreferrer"><img alt="BB Score" src="https://bb-score.peterjokumsen.com/icons/icon-152x152.png" width="152"></a> -->

Application, located in [`apps/bb-score`](./apps/bb-score). This is an application for scoring baseball games.

<!-- Hosted as an [Azure Static Web App](https://docs.microsoft.com/en-us/azure/static-web-apps/overview), using bicep for infrastructure as code, at [https://bb-score.peterjokumsen.com](https://bb-score.peterjokumsen.com). -->

## Libraries

### ng-libs

[`ng-libs/**`](./ng-libs/README.md) is a collection of Angular libraries, meant to be shared re-usable components, services, and utilities.

#### ng-libs/md-renderer

[`ng-libs/md-renderer`](./ng-libs/md-renderer/README.md) is a Angular project to render markdown.

#### ng-libs/services

[`ng-libs/services`](./ng-libs/services/README.md) is a collection of shared Angular services for the workspace. Named as `ng-services`, just in case any other `services` libraries created in the future.

#### ng-libs/ui-elements

[`ng-libs/ui-elements`](./ng-libs/ui-elements/README.md) is a collection of shared Angular based UI elements, components, and directives.

### ts-libs

[`ts-libs/**`](./ts-libs/README.md) is a collection of TypeScript libraries, meant to be shared functions and utilities.

#### ts-libs/md-parser

[`ts-libs/md-parser`](./ts-libs/md-parser/README.md) is a parser for Markdown text.

#### ts-libs/ts-utils

[`ts-libs/ts-utils`](./ts-libs/ts-utils/README.md) is a collection of utility functions for the workspace.

## Upgrading dependencies

### Nx

Use Nx migrate to update the workspace to the latest version of Nx.

```bash
pnpm exec nx migrate latest
```

#### Installing updated dependencies

If `migrate` updated `package.json`, run `pnpm install` to update the dependencies and `pnpm-lock.yaml`. Review and commit the lockfile with the dependency changes; do not delete it or generate a lockfile for another package manager.

After installing dependencies, buildable libraries with `peerDependencies` may need to be updated. Node script `update-peer-dependencies.js` can be run to update the `peerDependencies` in the `package.json` files.

```bash
pnpm run update-peer-dependencies
```

If lint fails due to `@nx/dependency-checks` rule, try to run `pnpm exec nx reset` to reset `Nx` daemon and cache.

#### Running migrations

If `migrations.json` file has been created, run the migrations to update the workspace.

```bash
pnpm exec nx migrate --run-migrations
```

### Angular

Angular should be updated when updating [Nx](#nx) to the latest version. So have not had to do this manually yet.

### Other dependencies

Have not yet found a simple approach for updating other dependencies at this time. Will update this section when I find a good approach.

## Local infrastructure tests

### Pre-requisites

- [Azure CLI](https://docs.microsoft.com/en-us/cli/azure/install-azure-cli)

Install bicep:

```bash
az bicep install
```

Possibly update `az` CLI:

```bash
az upgrade
```

### Linting bicep

```bash
az bicep build ./infrastructure/main.bicep
```

```bash
az bicep lint --file ./.biceps/main.bicep --diagnostics-format sarif
```

### Deploying bicep

```bash
az deployment group what-if --resource-group blog-rg
  --name 'add-tdd.b7e69de'
  --template-file ./.biceps/main.bicep
  --parameters
    location='westeurope'
    branch='add-tdd'
    appName='blog'
    subDomain='blog'

az deployment sub create --location westeurope --template-file ./infrastructure/main.bicep
```

## Running GitHub Workflows locally

To run GitHub workflows locally, use [act](https://nektosact.com/) ([GitHub repository](https://github.com/nektos/act)).

### Installing `act`

Can be installed using `chocolatey` in Windows:

```bash
choco install act-cli
```

Can be installed in any bash environment using the following command:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://raw.githubusercontent.com/nektos/act/master/install.sh | sudo bash
```

### Using `act`

To run a workflow, use the following command:

```bash
act -w <path-to-workflow>
```

## Local development

Use pnpm for workspace commands. See [AGENTS.md](AGENTS.md) for the required
`prep-commit` and `prep-push` checks before committing or pushing changes.

### Git hooks and formatting

`pnpm install --frozen-lockfile` runs the `prepare` script, which installs the
existing Husky hooks for local Git repositories and linked worktrees. Setup is
idempotent and is skipped in CI, production installs, non-Git directories and
when `HUSKY=0` is set.

The `pre-commit` hook is intentionally staged-only and lightweight:

1. It runs the staged secret guard before formatting.
2. It runs `lint-staged` with Prettier (`--write --ignore-unknown`) on staged
   files. Prettier uses the existing `.prettierrc` and `.prettierignore`, so
   ignored files, generated artifacts, the lockfile, binaries unsupported by
   Prettier and unrelated unstaged files are not reformatted. Formatting changes
   are staged, while unstaged edits outside the staged diff are preserved.
3. It runs the staged secret guard again on the formatted index.

Any guard, formatter or `lint-staged` failure blocks the commit and preserves
the working tree changes.

The hook does **not** replace the required validation workflow:

- Run `pnpm run prep-commit` before committing (workspace formatting plus
  affected uncommitted lint/test).
- Run `pnpm run prep-push` before pushing (format check plus uncached affected
  lint/test and build against `origin/main`).
- CI remains the authoritative gate, including formatting checks, affected Nx
  lint/test/build, repository/security checks and configured code-quality
  checks.

Troubleshooting:

- If commits do not run the hook, confirm you are in a local Git checkout and
  run `pnpm run prepare`. In a new linked worktree, run
  `pnpm install --frozen-lockfile` (or `pnpm run prepare`) in that worktree so
  its ignored `.husky/_` runner files are created.
- If formatting or a secret check fails, fix the reported file, re-stage only
  the intended changes and commit again. Do not use `--no-verify` to bypass
  required validation.
- For partially staged files whose unstaged edits conflict with formatter
  changes, `lint-staged` restores the original state and blocks the commit;
  stage or unstage the conflicting edits and retry.

This repo currently has `swa:{application}` scripts, to run application as a SWA. But it is not really kept in play at this time, as no backend necessary yet.

When running `swa:{application}`, open `http://localhost:4280` in browser to view application via SWA.

### Running `blog` locally

```bash
pnpm run swa:blog
```

### Running `bullet-journal` locally

```bash
pnpm run swa:bu-jo
```

<a href="https://nx.dev" target="_blank" rel="noreferrer"><img alt="Nx logo" src="https://raw.githubusercontent.com/nrwl/nx/master/images/nx-logo.png" width="45"></a> ✨ **This workspace has been generated using [Nx, Smart Monorepos · Fast CI.](https://nx.dev)** ✨

## VS Code

Open the repository/worktree root with `code .` after `pnpm install --frozen-lockfile`.
Install recommended extensions and select the workspace TypeScript version.

- Run **Tasks: Run Task → Dev: Start** and select an application (including
  credential-free Family Quest). Once ready, use **Debug: Angular application**
  in Run and Debug; stop the server task when finished.
- For Family Quest staging only, follow [local staging setup](apps/family-quest/README.md),
  run the staging check, then explicitly start the staging task. It is read-only
  and uses existing loopback configuration; never put credentials in editor files.
- Use **Validate: Prepare commit** and **Validate: Prepare push** as documented
  in AGENTS.md (fetch origin/main before the push task); the former can format
  files. The other validation tasks call the existing affected/repository scripts.
- Each worktree needs its own install. Servers share fixed local ports; stop
  the other worktree's server before starting another, or use an explicitly
  configured non-conflicting development port. No task runs on folder open.
