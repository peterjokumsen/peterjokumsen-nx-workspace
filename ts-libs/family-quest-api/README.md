# @peterjokumsen/family-quest/api

Pure TypeScript Family Quest API composition root for Node.js 22 managed
Functions or local tests. It verifies platform-supplied principals, resolves
server-owned member bindings and enforces invitation-only authorization using
shared domain contracts.

Routes read canonical content (`/api/me`, `/api/guild`, `/api/quests`,
`/api/quests/:id/revisions`) and expose the authenticated request queue
(`GET/POST /api/requests`) plus narrow invitation/lifecycle routes. There are
no direct content mutation routes. Request submission means queued, never
applied; manual ChatGPT processing updates canonical content and request status.

This package contains synthetic/local test infrastructure only: no live cloud
configuration, provider secrets or credentials are included.
