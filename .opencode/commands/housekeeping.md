---
description: Reconcile issue/PR states, checklists, dependencies and stale handovers read-only by default
argument-hint: '[epic/issues] [--apply]'
---

# Housekeeping Command

Follow the canonical playbook at `.agents/workflows/housekeeping.md` with these
arguments:

$ARGUMENTS

Read the playbook before acting; this adapter intentionally contains no
duplicated policy. Default to a read-only dry run and apply issue/PR updates
only with explicit `--apply`/user authorization; never close on green/unmerged
PRs or merge code.
