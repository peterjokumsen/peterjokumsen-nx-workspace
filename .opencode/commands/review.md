---
description: Review a PR or issue candidate read-only against acceptance criteria and repository rules
argument-hint: '#PR|#issue'
---

# Review Command

Follow the canonical playbook at `.agents/workflows/review.md` with these
arguments:

$ARGUMENTS

Read the playbook before acting; this adapter intentionally contains no
duplicated policy. Remain read-only unless the user explicitly asks to publish
the review or update tracker state; never merge or approve on the owner's
behalf.
