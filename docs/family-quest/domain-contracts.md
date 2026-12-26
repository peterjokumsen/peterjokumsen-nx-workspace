# Family Quest domain contracts (D01 / #246)

Status: **implemented local synthetic contracts — proposed domain rules, no live
Google/Sheets/auth integration and no provisioning.** Prepared on 2026-12-25 for
issue [#246](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/246)
(parent epic [#240](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/240)).
Items marked **Open decision** are not agreed owner policy and must not be
silently enabled.

## Boundary and dependency direction

- **Framework-independent contracts:** `ts-libs/family-quest-domain`
  (`@peterjokumsen/family-quest/domain`) is pure TypeScript with no Angular,
  Google, Azure or Node-only runtime imports. It owns stable IDs, model schema
  validation, quest transition rules, backend authorization policy, typed API
  errors, the `FamilyQuestRepository` interface, deterministic synthetic
  fixtures and `SyntheticFamilyQuestRepository`.
- **Angular adapter seam:** `ng-libs/family-quest/data-access` keeps the
  existing `FAMILY_QUEST_REPOSITORY` injection token, `QuestRepository` view
  interface and `SyntheticQuestRepository` provider. The adapter only maps
  domain quests to the existing `QuestSummary` view and delegates reads to the
  shared synthetic mock; it does not duplicate domain rules. Shared contract
  types are re-exported from this package.
- **Future API/provider adapters (#248/#249/#251/#253):** must implement
  `FamilyQuestRepository`, supply an authenticated actor derived from a verified
  identity and own authorization on every call. Provider adapters translate
  storage errors into the typed error contract below and must not leak raw
  Sheets/Drive/credential details.

## Stable IDs, entities and versioning

- IDs are branded stable strings (`member-*`, `character-*`, `quest-*`,
  `progress-*`, `invitation-*`, `revision-*`, `asset-*`) matching
  `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`, max 80 characters. Member IDs and
  character IDs are distinct branded types and are never interchangeable.
- Timestamps are ISO-8601 UTC timestamps with milliseconds (`...Z`). The mock
  repository uses an injected `Clock` (`createDeterministicClock` by default:
  fixed start `2026-01-10T00:00:00.000Z`, one-minute deterministic steps).
- `FAMILY_QUEST_SCHEMA_VERSION = 1`; every `QuestRevision` carries
  `schemaVersion` and validates snapshot identity/revision consistency.
- **Members/characters:** active/revoked member with `member | admin` role;
  characters reference a member but have their own stable ID, name and title.
- **Quest:** title, description, status, revision, created/updated attribution,
  current `completion`, append-only `completionHistory`, current `dispute` and
  latest `disputeResolution`.
- **Completion attribution:** `completedByMemberId` + `completedAt` (+ optional
  bounded note). **Dispute attribution:** `disputedByMemberId` + `disputedAt` +
  reason + `originalCompletion`. **Resolution attribution:**
  `resolvedByMemberId` + `resolvedAt` + reason + outcome
  (`upheld-completion | reopened`).
- **ProgressEvent:** append-only event ID, quest ID, revision, event type
  (`started | completed | disputed | dispute-resolved | reopened`), actor,
  occurredAt and optional note/reason. **QuestRevision:** immutable full quest
  snapshot for each revision, actor, recordedAt, action and schema version.
- **Invitation metadata:** recipient label, recipient identity provider/subject
  binding, role, SHA-256 token hash (never a raw token), issuer, issue/expiry
  timestamps and status (`pending | accepted | revoked`), optional
  acceptor/revocation timestamp. Invitation token exchange, claim and revocation
  lifecycle live in #249 (`ts-libs/family-quest-api`); see
  [identity-api.md](identity-api.md).
- **Asset metadata:** private visibility only, owner, optional quest, kind
  (`image`), media type, positive byte size, SHA-256 checksum, provider-neutral
  `storageProvider` (`google-drive | synthetic`) and opaque `storageKey`.
  Asset delivery and content controls belong to #253/#255.

## Quest statuses and transition rules (proposed)

Statuses are exactly `open | in-progress | completed | disputed`. The mock and
pure transition function enforce the following minimal proposed path:

| From          | Action                                  | To            | Required attribution / history                                               |
| ------------- | --------------------------------------- | ------------- | ---------------------------------------------------------------------------- |
| `open`        | `start`                                 | `in-progress` | authenticated actor + timestamp                                              |
| `in-progress` | `complete`                              | `completed`   | actor + timestamp + optional note; append completion to `completionHistory`  |
| `completed`   | `dispute`                               | `disputed`    | actor + timestamp + reason; preserve `originalCompletion` and history        |
| `disputed`    | `resolve-dispute` (`upheld-completion`) | `completed`   | resolver + timestamp + reason; keep original completion/history              |
| `disputed`    | `resolve-dispute` (`reopened`)          | `open`        | resolver + timestamp + reason; clear active completion, keep history/dispute |

Invalid transitions fail with `InvalidTransitionError` (`invalid-transition`,
409), including direct `open -> completed`, any status transitioning into
`disputed` except `completed`, and all other unlisted edges. State invariants
are validated on every write: `completed`/`disputed` requires completion,
`disputed` requires a dispute and no resolution, and resolutions must match
their resulting state.

**Open decisions (intentionally not enabled):** optional transitions such as
direct `open -> completed`, `disputed -> in-progress`, cancellation/archival or
reopening a completed quest without dispute; who may define/reassign quests;
whether dispute resolution (or disputes) requires admin rather than any active
member; and whether a reopened quest keeps old dispute/resolution metadata in
its current snapshot (revision snapshots preserve all history either way). These
require owner confirmation against the private Living Specification before
adding contract/action support.

## Backend authorization policy (proposed)

- Callers pass only an `AuthenticatedActor` containing a verified member ID;
  the repository loads membership/role/status from backend-owned data. Client
  supplied roles or membership flags are never trusted.
- Unknown actor -> `AuthenticationError` (401). Revoked actor -> `Authorization`
  error (403). Malformed IDs/timestamps/fields -> `DomainValidationError` (400).
- Active members can read members, characters, quests, revisions, progress
  events and asset metadata, and can perform the quest transitions above in the
  deterministic mock. Admin-only proposed operations are listing and creating
  invitations; non-admins receive 403. Both fixture admins have equal admin
  rights.
- **Open decision:** confirm role permissions for quest transitions (especially
  dispute resolution), invitation creation/acceptance roles and any future
  administrative actions before enabling optional actions or live identity in
  #249.

## Revision conflicts, idempotency and error contract

Every mutating contract call requires an `expectedRevision` and an
`IdempotencyKey` (`^[A-Za-z0-9][A-Za-z0-9._:-]*$`, 3–128 chars).

- A write with `expectedRevision !== quest.revision` fails with
  `RevisionConflictError` (`revision-conflict`, 409, details include entity,
  expected and actual revision) and leaves state unchanged.
- Repeating the same idempotency key with the same operation/payload returns the
  original stored result without appending revisions/events or advancing the
  state. Reusing a key for a different operation or payload fails with
  `IdempotencyConflictError` (`idempotency-conflict`, 409).
- The mock keeps idempotency records in memory and does **not** assert Sheets
  transactions, CAS or atomic multi-row behavior. Durable idempotency/audit
  storage is a #248/#251 design responsibility.

Typed errors serialize through `toApiError()` / `toApiError(error)`:

| Code                   | HTTP | Meaning                                                   |
| ---------------------- | ---- | --------------------------------------------------------- |
| `validation-error`     | 400  | malformed schema/ID/timestamp/key or invalid model fields |
| `unauthenticated`      | 401  | missing/unknown authenticated actor                       |
| `forbidden`            | 403  | revoked actor or missing admin role                       |
| `not-found`            | 404  | unknown quest/entity                                      |
| `revision-conflict`    | 409  | stale `expectedRevision`                                  |
| `invalid-transition`   | 409  | disallowed status/action edge                             |
| `idempotency-conflict` | 409  | key reused for a different request                        |
| `internal-error`       | 500  | unexpected failure; generic message, no internal details  |

## Mock repository contract

`SyntheticFamilyQuestRepository` serves deterministic synthetic fixtures only
(three quests spanning open/in-progress/completed, two equal admins, active
members, synthetic characters/invitation/asset, initial revisions and progress
events). It implements the provider-neutral `FamilyQuestRepository` reads,
`transitionQuest`, admin-only `createInvitation`/`revokeInvitation`,
identity binding resolution and idempotent recipient-bound `claimInvitation`.
Contract tests exercise
real transition rules, invalid transitions, stale revisions, retry idempotency
and authorization without claiming provider transaction semantics. No live
Google credentials, private family data or network calls are present.

## Validation

`pnpm exec nx run-many -t lint test build --projects=family-quest-domain,family-quest-data-access,family-quest-feature-quests`
plus affected lint/test/build and `family-quest:e2e` validate this layer.
