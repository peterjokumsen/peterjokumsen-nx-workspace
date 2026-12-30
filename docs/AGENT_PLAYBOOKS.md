# Agent Playbooks

Canonical, tool-neutral lifecycle playbooks live under `.agents/workflows/`
and are indexed in [`.agents/workflows/README.md`](../.agents/workflows/README.md).
`AGENTS.md` is the mandatory repository entry point. OpenCode adapters in
`.opencode/commands/` are thin wrappers that pass `$ARGUMENTS` to the canonical
playbook; they do not contain duplicate policy.

## OpenCode invocation

| Command         | Arguments                 | Default behavior                                                |
| --------------- | ------------------------- | --------------------------------------------------------------- |
| `/plan`         | `#issue [--post]`         | Read-only analysis; `--post` publishes a plan comment.          |
| `/validate`     | `[scope] [--fix]`         | Read-only checks; `--fix` permits formatting/fixes.             |
| `/implement`    | `#issue`                  | Authorized issue implementation; never merges.                  |
| `/review`       | `#PR\|#issue`             | Read-only review by default; publish only when requested.       |
| `/resolve`      | `#PR\|#issue`             | Authorized remediation within the three-attempt-per-PR cap.     |
| `/housekeeping` | `[epic/issues] [--apply]` | Dry-run read-only; `--apply` permits issue/PR updates.          |
| `/next`         | `[--implement]`           | Read-only recommendation; `--implement` explicitly starts work. |

OpenCode replaces `$ARGUMENTS` with the complete argument string (and supports
`$1`, `$2`, etc. for positional arguments). Missing or ambiguous arguments are
clarified by the playbook rather than guessed.

## Portable invocation for other coding agents

Slash commands are OpenCode-specific. Any other coding agent (for example
Codex or another prompt-based agent) can use the same canonical playbooks by
passing the playbook path and arguments as plain text:

```text
Read AGENTS.md, then follow `.agents/workflows/plan.md` with arguments: #230.
Do not exceed the playbook's read-only/approval rules.
```

Replace `plan` with any playbook name (`validate`, `implement`, `review`,
`resolve`, `housekeeping`, `next`) and provide the documented arguments. The
playbook file is plain Markdown with no OpenCode-only syntax; only the thin
adapter is OpenCode-specific. This prompt-based fallback is documented here
but was **not executed with a second coding agent in this change** because no
other coding-agent CLI is installed in this workspace. It is explicitly
unverified for other agents until tested in their environment.

## Safety, fallbacks and approval boundaries

- **Read-only defaults:** `/plan` (except `--post`), `/validate` (except
  `--fix`), `/review`, `/housekeeping` (without `--apply`) and `/next` (without
  `--implement`) do not mutate code, branches, issues or PRs.
- **Approval boundaries:** `/implement` and `/resolve` authorize scoped
  implementation/remediation for the referenced issue/PR only. No playbook
  authorizes merges, bypassing branch protection, weakening checks, production
  deploys, secrets or new workflow automation.
- **No-cloud workspace:** `nx.json` has no `nxCloudId`/`nxCloudAccessToken`
  configuration, so playbooks use local Nx execution/cache paths and never
  depend on Nx Cloud observation or self-healing.
- **Missing or read-only GitHub access:** if `gh` is unauthenticated, offline
  or read-only, playbooks inspect local repository state where possible,
  report which remote checks could not be observed and include pending issue/PR
  updates in the handover instead of claiming they were published.
- **Stale or ambiguous targets:** missing/ambiguous arguments are clarified;
  closed/merged PRs stop `/review`/`/resolve` on that target instead of
  remediating an old candidate; current head/base SHAs are recorded.
- **CI and attempts:** required checks on `main` are `Nx project checks 🧪` and
  `Repository checks 🔎`; SonarCloud automatic analysis is configured but not a required
  check, pinned local Sonar preflight (`pnpm sonar:local`, installed with
  `pnpm sonar:local:install`, online upload disabled by default) is advisory
  only, and the gated CI scanner job stays disabled until owner cutover with
  reporting opt-in attributing only actual successful scanner-job evidence.
  Existing PR workflows target
  `main`, so child stack PRs may have no remote checks until they target `main`—this is
  reported honestly. Remediation is capped at three attempts per PR across
  commits and sessions, recorded in issue/PR handover comments; no gate
  weakening or extra secrets/workflows.

## Verification and recorded dry runs

The following read-only checks were executed on 2026-12-25; no live GitHub
mutations or fake success claims were made.

### Contract and discovery (happy path)

```text
$ sh .agents/workflows/verify.sh
agent playbook contract checks passed (7 playbooks, 7 adapters, canonical index, no-cloud)
```

```text
$ opencode api GET '/api/command?location[directory]=<workspace>'
plan: Inspect a GitHub issue and produce an ordered implementation plan without editing code
validate: Resolve the applicable local Nx validation scope and report exact command results
implement: Implement a GitHub issue with traceability, local validation and bounded CI convergence
review: Review a PR or issue candidate read-only against acceptance criteria and repository rules
resolve: Resolve authorized review or CI findings with root-cause fixes and bounded attempts
housekeeping: Reconcile issue/PR states, checklists, dependencies and stale handovers read-only by default
next: Rank eligible unblocked issues and recommend parallel work groups, or implement when explicitly requested
```

That confirms all seven OpenCode command adapters are discovered with
descriptions. The canonical playbooks are plain Markdown and can be opened
directly by any agent.

```text
$ gh issue view 230 --json number,title,state,url --jq '"#\(.number) [\(.state)] \(.title)"'
#230 [OPEN] feat(agents): canonical agent playbooks and OpenCode commands
```

### Stale / closed candidate

```text
$ gh pr view 228 --json number,state,mergedAt,headRefOid
#228 state=MERGED mergedAt=2026-04-02T21:24:10Z head=f806c5f0...
```

`/review` and `/resolve` report the stale/closed target and stop rather than
remediating a merged commit.

### Missing or invalid target

```text
$ gh pr view 999999 --json number,state
GraphQL: Could not resolve to a PullRequest with the number of 999999.
(exit 1)
```

The playbooks report the missing target instead of guessing another PR/issue.
A missing argument follows the same clarification rule.

### Missing GitHub access

```text
$ GH_TOKEN=invalid-token gh api user
{ "message": "Bad credentials", ... }
(exit 1)
```

The playbooks fall back to local repository inspection, mark remote checks as
unverified and keep pending issue/PR updates in the handover without claiming
they were published.

### No-cloud mode

```text
$ grep -E '"nxCloud(Id|AccessToken)"' nx.json
(no matches)
```

Nx Cloud is not configured; playbooks use local Nx commands only.

### Exhausted attempt budget (recorded dry run)

A simulated handover containing three recorded remediation attempts for one PR
hits the `/resolve` stop condition: the playbook checks persisted handover
comments before acting, stops at `3/3` attempts and reports the current
head/base SHAs, failed check evidence and next owner action. No live issue/PR
comment was created for this simulation; the rule is enforced by
`.agents/workflows/resolve.md` and checked by `verify.sh`.

### Repository validation

- `sh .agents/workflows/verify.sh` — passed.
- `NX_DAEMON=false pnpm exec nx format:check --base=origin/main` — passed.
- `NX_DAEMON=false pnpm exec nx affected --base=origin/main -t lint test --parallel=5 --configuration=ci`
  — no affected Nx tasks (agent workflow/docs-only changes).
- `pnpm exec prettier --check` on changed Markdown — passed.
- No changes under `.github/workflows/`, applications, libraries,
  infrastructure or dependency manifests.
