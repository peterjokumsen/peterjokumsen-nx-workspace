---
name: housekeeping
description: Reconcile issue/PR states, evidence, checklists, dependencies and stale handovers; dry-run read-only by default, explicit apply only.
argument-hint: '[epic/issues] [--apply]'
---

# Housekeeping Playbook

Reconcile delivery records against verified evidence. Default to a read-only
dry run that proposes changes; mutate issue/PR state only with explicit apply
authorization.

## Inputs

- Optional scope: one or more issue/epic references or a search query.
  Without a scope, reconcile open issues/PRs relevant to the current repository
  snapshot.
- `--apply` (or explicit user instruction to apply) authorizes issue/PR
  comments, checklist/status/label updates described in the dry-run report.
  Without it, perform no writes.

If a scope reference is missing/invalid/ambiguous, report it or ask rather than
guessing a different issue. If GitHub is unavailable or read-only, inspect
local git/branch evidence where useful, produce the pending updates and state
that they were not published.

## Rules

- Never close an issue solely because a PR is open, green, or authored; close
  only after verified merge to the default branch and satisfied acceptance
  criteria. If merged but criteria/choices remain unresolved, keep the issue
  open and highlight the owner decision.
- Do not overwrite concurrent edits or owner deferrals. Re-read the current
  item immediately before any applied write; if it changed since inspection,
  skip and report the conflict.
- Deduplication produces evidence-backed recommendations/links. Do not delete
  or silently close another issue; preserve existing labels/comments and owner
  decisions.
- No code edits, branch/PR merges, pushes, deploys or new services. Keep
  GitHub writes scoped to authorized reconciliation.

## Procedure

1. **Gather current state**
   - Resolve the requested issues/epics and related open/closed issues and PRs
     (`gh issue view`, `gh issue list`, `gh pr view`, `gh pr list`). Capture
     state, labels, milestones, linked PRs/stack, checks, merge metadata,
     checklists, latest handover comments and ownership.
   - Identify repository/local branch evidence that helps explain stale
     handovers; do not assume local commits are merged.
2. **Reconcile evidence**
   - **Merged/closed:** Verify PR merged into `main`, link merge evidence and
     check acceptance criteria/checklist proof. Propose closing only when
     verified; flag merged-but-unresolved items.
   - **Stale handover:** Compare comments/head/base SHAs, check states, stack
     positions and attempt counts with the current candidate; flag stale
     claims, unverified checks and missing resumable next steps.
   - **Blockers/dependencies/epics:** Check dependency/blocker links, open
     PRs/sessions and epic checklists against verified closed issues. Propose
     unblocking/clarification or checklist updates only with evidence.
   - **Duplicates/overlap:** Find overlapping issues/prs with concrete links;
     recommend deduplication (cross-link, consolidate scope, or owner review)
     without clobbering existing work.
   - **Owner deferrals:** Keep explicitly deferred items open and visible with
     the owner decision/rationale.
3. **Report dry run**
   - Return a table/list with: item, current state, evidence link/SHA, proposed
     action (or no action), confidence/risk and whether owner approval is
     required.
   - Separate verified facts from assumptions and distinguish items that can be
     applied from items needing owner input.
4. **Apply only when authorized**
   - With `--apply`/explicit authorization, re-read each target immediately
     before writing. Apply only the reported issue/PR reconciliation (comments,
     checklist/status updates, links/labels as authorized); preserve concurrent
     text and skip changed/conflicting items. Never post pending writes while
     GitHub is unavailable/read-only.
   - Summarize applied actions, skipped conflicts and remaining owner actions.
     Do not mutate code, branches, PR merge state or required checks.
