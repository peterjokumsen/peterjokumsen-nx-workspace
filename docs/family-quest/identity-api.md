# Family Quest identity, authorization and invitation API (D02 / #249)

Status: **local synthetic implementation and tests only — no live identity
provider, invitations, credentials or cloud resources.** Prepared on 2026-12-25
for issue
[#249](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/249)
(parent epic [#240](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/240)).
Real provider sign-in and live access-denial evidence remain deferred to
`#258`/ADR-001.

## Shared API composition root

`ts-libs/family-quest-api` (`@peterjokumsen/family-quest/api`) is the single
framework-independent Node/Functions-compatible API composition root shared
with #248. It reuses `@peterjokumsen/family-quest/domain` contracts and accepts
an injected `FamilyQuestRepository` (synthetic for local tests, Google Sheets
adapter in #248). No production composition falls back to a synthetic admin
identity.

### Verified platform identity

- The API reads only the platform-supplied `x-ms-client-principal` header
  (case-insensitive); SWA preconfigured providers in ADR-001 are `github` and
  `microsoft-entra`. Missing, blank, malformed/tampered, unsupported-provider or
  missing-field headers return `401 unauthenticated`.
- The verified identity is `(identityProvider, userId)` only. Client-supplied
  roles (`userRoles` inside the principal or any custom header/body field),
  claims, member IDs or email strings never authorize a request.
- Server-owned bindings map verified identities to member IDs in the
  repository. Unknown identities return `401`; revoked members return `403`;
  active members receive equal role-based permissions (`member` vs `admin`).
  Both synthetic admins (Robin and Sage) have equivalent admin rights.
- `POST /api/auth/logout` returns the provider logout URL (`/.auth/logout` by
  default, configurable for tests). Because every request re-verifies the
  platform principal and active membership, provider logout and membership
  revocation immediately deny subsequent API access; no long-lived server
  session token is issued.

### Invitation lifecycle

- Admin-only routes list, create and revoke invitations. Non-admins receive
  `403`. Both active admins have equal permissions.
- Creation validates recipient label, recipient identity provider/subject,
  expiry timestamp and idempotency key. Raw tokens are generated from 32 random
  bytes (base64url, validated length 16–256); only the lowercase SHA-256 hex
  hash is stored. The raw token is returned once to the creating admin and is
  never included in invitation listing responses.
- Invitations are recipient-bound to a verified `(provider, subject)`. Claiming
  requires a verified platform identity matching that binding, the exact raw
  token, a pending unexpired invitation, and a new unused member ID/display
  name. Claims are single-use; repo-level idempotency returns the original
  result for identical retries and rejects reuse or conflicts.
- Revocation records `revokedAt` and blocks claims. Claiming revoked, expired,
  already-accepted, wrong-recipient, tampered-token, already-bound identity or
  duplicate member IDs fails with typed errors.
- **Default-deny role decision:** `allowedInvitationRoles` defaults to
  `['member']`; admin-role invitations are disabled by default pending owner
  confirmation. A deployment must explicitly authorize additional roles before
  they are enabled; no extra non-admin capabilities are added here.

## Routes

| Method | Path                          | Authorization          |
| ------ | ----------------------------- | ---------------------- |
| GET    | `/api/me`                     | active member          |
| GET    | `/api/guild`                  | active member          |
| GET    | `/api/quests`                 | active member          |
| GET    | `/api/invitations`            | active admin           |
| POST   | `/api/invitations`            | active admin           |
| POST   | `/api/invitations/:id/revoke` | active admin           |
| POST   | `/api/invitations/claim`      | verified platform user |
| POST   | `/api/auth/logout`            | active member          |

Unknown routes return typed `404 not-found`; unexpected failures return a
generic `500 internal-error` without leaking internal details. Errors serialize
through the shared domain `toApiError` contract.

## Domain contract extensions

- `Invitation` now carries `recipientIdentityProvider` and
  `recipientIdentitySubject`; `assertValidInvitation` validates both.
- `FamilyQuestRepository` adds `resolveMemberByIdentity`, `claimInvitation` and
  `revokeInvitation`; `CreateInvitationInput` carries recipient binding fields.
- The deterministic `SyntheticFamilyQuestRepository` binds synthetic identities
  for fixtures, creates accepted members, supports idempotent claims/revocations
  and preserves all authorization/error semantics. It remains synthetic only.

## Open owner decisions (not silently enabled)

- Confirm both intended admins can use Free preconfigured GitHub/Microsoft
  Entra ID providers; other providers or tenant restrictions require Standard
  or an approved alternate architecture (ADR-001).
- Confirm the app-managed invitation model (hashed/revocable recipient-bound
  tokens) and whether admin-role invitations should ever be enabled.
- Confirm optional quest-transition/dispute permissions and any new
  non-admin/admin capabilities before adding them (including whether dispute
  resolution requires admin).
- Confirm production secret isolation and real provider/session verification at
  #258; no Google credentials or production identity configuration are present
  here.

## Validation

`pnpm exec nx run family-quest-domain:test --configuration=ci`,
`pnpm exec nx run family-quest-api:test --configuration=ci`,
`pnpm exec nx run-many -t lint build --projects=family-quest-domain,family-quest-api`
and affected workspace checks validate this layer. Tests cover anonymous,
malformed/tampered headers, unknown/revoked identities, forged admin roles,
equal admins, default-disabled admin invitations, token hashing, expiration,
wrong recipient/token, idempotent claim replays, reuse/revocation conflicts and
safe error serialization.
