---
description: Resolve authorized review or CI findings with root-cause fixes and bounded attempts
argument-hint: '#PR|#issue'
---

# Resolve Command

Follow the canonical playbook at `.agents/workflows/resolve.md` with these
arguments:

$ARGUMENTS

Read the playbook before acting; this adapter intentionally contains no
duplicated policy. Respect the three-attempt-per-PR cap, revalidate exact
candidates and stop with evidence when blocked; never merge or weaken gates.
