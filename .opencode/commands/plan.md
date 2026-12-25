---
description: Inspect a GitHub issue and produce an ordered implementation plan without editing code
argument-hint: '#issue [--post]'
---

# Plan Command

Follow the canonical playbook at `.agents/workflows/plan.md` with these
arguments:

$ARGUMENTS

Read the playbook before acting; this adapter intentionally contains no
duplicated policy. Do not edit repository files, branches or tracker state
except for the explicitly authorized `--post` plan comment.
