# Family Quest identity, authorization and API (D02/#249, request queue #259)

Status: **local synthetic implementation and tests only — no live identity
provider, invitations, credentials, cloud resources or live writes.** Real
provider sign-in and access-denial evidence remain deferred to `#258`/ADR-001.

## Shared API composition root

`ts-libs/family-quest-api` (`@peterjokumsen/family-quest/api`) is the single
framework-independent Node/Functions-compatible API composition root. It reuses
`@peterjokumsen/family-quest/domain` contracts and an injected
`FamilyQuestRepository` (synthetic for local tests, canonical Sheets adapter
for staging). No production composition falls back to a synthetic admin
identity, and no route directly mutates canonical family content.

### Verified platform identity

- Reads only the platform-supplied `x-ms-client-principal` header
  (case-insensitive); supported providers are `github` and `microsoft-entra`.
  Missing, blank, malformed/tampered, unsupported-provider or missing-field
  headers return `401 unauthenticated`.
- The verified identity is `(identityProvider, userId)` only. Client roles,
  claims, member IDs or email strings never authorize a request.
- Server-owned bindings map verified identities to members via explicit
  `identityProvider` + `identitySubject`; legacy `identityProviderSubject` is
  preserved provenance and is never trusted for authentication. Unknown
  identities return `401`; revoked members return `403`; active members have
  authenticated read/request permissions; both synthetic admins have equal
  admin rights.
- `POST /api/auth/logout` returns the provider logout URL (`/.auth/logout` by
  default). Every request re-verifies principal and active membership; no
  long-lived server session token is issued.

### Invitation lifecycle (security-only write exception)

Invitations remain the only non-request write path; they update only
`Members`/`Invitations`, never canonical content tabs or `Requests`.

- Admin-only routes list, create and revoke invitations. Non-admins receive
  `403`; both active admins have equal permissions.
- Creation validates recipient label, recipient identity provider/subject,
  expiry timestamp and idempotency key. Raw tokens are generated from 32 random
  bytes (base64url, 16–256 chars); only lowercase SHA-256 hex is stored. The
  raw token is returned once to the creating admin and never in listings.
- Invitation IDs are deterministic from admin actor + idempotency key so exact
  retries reconcile without minting another invitation; conflicting payloads
  return `409 idempotency-conflict`.
- Claims are recipient-bound to the verified `(provider, subject)`, require the
  raw token and a pending unexpired invitation, and create a new active member
  with that explicit identity binding. Exact retries return the original
  result; reuse, wrong recipient/token, revoked/expired/accepted invitations,
  duplicate member IDs and duplicate identity bindings fail with typed errors.
- Revocation records `revokedAt`; repeating revocation on an already-revoked
  invitation returns the revoked invitation idempotently.
- **Default-deny role decision:** `allowedInvitationRoles` defaults to
  `['member']`; admin-role invitations remain disabled pending explicit owner
  authorization.

## Routes

| Method | Path                          | Authorization          | Effect                                                              |
| ------ | ----------------------------- | ---------------------- | ------------------------------------------------------------------- |
| GET    | `/api/me`                     | active member          | Current member profile                                              |
| GET    | `/api/guild`                  | active member          | Members and characters                                              |
| GET    | `/api/quests`                 | active member          | Canonical quests (read-only)                                        |
| GET    | `/api/quests/:id/revisions`   | active member          | Revision history with `revertible` flag                             |
| GET    | `/api/requests`               | active member          | Request queue views (pending/processing/completed/failed/cancelled) |
| POST   | `/api/requests`               | active member          | Submit one validated family-content request                         |
| GET    | `/api/invitations`            | active admin           | Invitations without token hashes                                    |
| POST   | `/api/invitations`            | active admin           | Create recipient-bound invitation                                   |
| POST   | `/api/invitations/:id/revoke` | active admin           | Revoke pending invitation                                           |
| POST   | `/api/invitations/claim`      | verified platform user | Claim bound invitation and create member                            |
| POST   | `/api/auth/logout`            | active member          | Provider logout URL                                                 |

There are intentionally no direct content mutation routes (`POST/PATCH/PUT/
DELETE /api/quests...` return `404 not-found`). Unknown routes return typed
`404`; unexpected failures return generic `500 internal-error` without
leaking internal details. Errors serialize through shared `toApiError`.

## Request submission contract

`POST /api/requests` accepts:

```json
{
  "idempotencyKey": "client-generated-stable-key",
  "type": "quest.start",
  "targetEntityId": "quest-example",
  "targetVersion": 1,
  "payload": {}
}
```

Supported types and payloads are documented in
[sheets-repository.md](sheets-repository.md#request-queue-contract). The
server ignores any requester/member identity supplied by the client and uses
the verified authenticated member. Success returns `201` with a safe request
view; submission means queued, never applied. Idempotent replay returns the
existing request; reusing a key for a different request returns `409
idempotency-conflict`; stale/unsupported/missing targets fail with `400` or are
recorded as `failed` by manual processing depending on when detected. The
application never exposes a route for ChatGPT manual processing.

## Validation

`pnpm exec nx run family-quest-domain:test --configuration=ci`,
`pnpm exec nx run family-quest-api:test --configuration=ci`,
`pnpm exec nx run-many -t lint build --projects=family-quest-domain,family-quest-api,family-quest-sheets`
and affected workspace checks validate this layer. Tests cover anonymous/
malformed/tampered headers, unknown/revoked identities, forged roles, equal
admins, default-disabled admin invitations, token hashing, expiry/binding
errors, idempotency/conflict handling, all request types, processing/refresh
and proof that no direct content mutation routes exist.
