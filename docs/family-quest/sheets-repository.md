# Family Quest canonical Google Sheets repository (schema v3)

Status: **current canonical contract; offline implementation and synthetic tests
only — no live spreadsheet writes, credentials, migration or deployment were
performed.** ChatGPT is the sole maintainer of canonical family content in
Google Sheets and Drive. The application reads canonical tabs and submits
changes only to the `Requests` queue.

## Ownership boundary

- **Canonical content owner:** ChatGPT updates family content, quest progress,
  revisions/history and Drive assets in the private environment workbooks.
- **Application reader:** `@peterjokumsen/family-quest/sheets` reads canonical
  tabs through a narrowly scoped transport and validates the environment-bound
  schema, Drive `schema.json` mirror, Meta digest and enabled private assets.
- **Application request writer:** the only family-content write exposed by the
  application is appending a new `pending` row to `Requests` via
  `POST /api/requests`. The repository has no quest/content mutation methods,
  no backup/migration writers, no mutation journal and no public
  `transitionQuest`/content update API.
- **Security-only exception:** invitation creation, revocation and claim remain
  narrow identity operations that update only `Invitations` and `Members`
  (member creation on claim). They never modify canonical content tabs or
  `Requests`, require `writeEnabled: true` plus server-side authorization, and
  are fail-closed in read-only local staging mode.
- **Manual processor:** ChatGPT processes pending requests in order for the MVP.
  No automated worker, paid AI integration or background sync is implemented or
  implied by the UI.

## Canonical schema contract (`schemaVersion: 3`)

The single current contract is `ts-libs/family-quest-sheets/schema.json` with
SHA-256
`43ad6d61d07cd7c501c337f4eb7ddc734612dd34085be35cd028e681afb05925`.
There is one active layout (`layoutName: family-quest`, 18 tabs: the existing
17 workbook tabs plus `Meta`). Old V1/V2 runtime layouts, migration code and
`MutationJournal` are removed. Both environment-local Drive `assets/schema.json`
mirrors and both spreadsheets must be reconciled to these exact bytes and Meta
values before live validation succeeds; see
[Schema reconciliation](schema-reconciliation.md).

| Tab               | Columns (ordered)                                                                                                                                                                                                                                                       | App reads | App writes          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------- |
| `Characters`      | `id`, `name`, `title`, `class`, `summary`, `signatureAbility`, `equipment`, `comicWeakness`, `visualContinuity`, `personalQuest`, `canonStatus`, `revision`, `updatedAt`, `sourceBlockId`, `memberId`                                                                   | yes       | never               |
| `Abilities`       | `id`, `characterId`, `name`, `description`, `isUltimate`, `isSignature`, `sortOrder`, `revision`                                                                                                                                                                        | schema    | never               |
| `Quests`          | `id`, `title`, `objective`, `description`, `dueDate`, `status`, `reward`, `completedDate`, `completedByMemberId`, `revision`, `updatedAt`, `sourceBlockId`, `sourceNote`                                                                                                | yes       | never               |
| `QuestProgress`   | `id`, `questId`, `eventType`, `actorId`, `occurredAt`, `previousStatus`, `newStatus`, `reason`, `relatedEventId`, `revision`, `sourceBlockId`, `note`                                                                                                                   | yes       | never               |
| `QuestMilestones` | `id`, `questId`, `title`, `description`, `dueDate`, `isCompleted`, `sortOrder`, `sourceBlockId`                                                                                                                                                                         | schema    | never               |
| `Adventures`      | `id`, `episode`, `title`, `questId`, `locationId`, `occurredDate`, `description`, `newCanon`, `xp`, `status`, `revision`, `updatedAt`, `sourceBlockId`                                                                                                                  | schema    | never               |
| `Inventory`       | `id`, `name`, `rarity`, `effect`, `characterId`, `revision`, `sourceBlockId`                                                                                                                                                                                            | schema    | never               |
| `Locations`       | `id`, `name`, `description`, `status`, `questId`, `revision`, `sourceBlockId`                                                                                                                                                                                           | schema    | never               |
| `Villains`        | `id`, `name`, `description`, `revision`, `sourceBlockId`                                                                                                                                                                                                                | schema    | never               |
| `Prompts`         | `id`, `name`, `style`, `prompt`, `sourceBlockId`                                                                                                                                                                                                                        | schema    | never               |
| `Campaign`        | `id`, `title`, `content`, `revision`, `sourceBlockId`                                                                                                                                                                                                                   | schema    | never               |
| `Members`         | `id`, `identityProviderSubject`, `displayName`, `role`, `status`, `createdAt`, `updatedAt`, `identityProvider`, `identitySubject`                                                                                                                                       | yes       | claim only          |
| `Invitations`     | `id`, `recipientReference`, `tokenHash`, `intendedRole`, `expiresAt`, `status`, `issuerId`, `claimedBy`, `createdAt`, `claimedAt`, `recipientIdentityProvider`, `recipientIdentitySubject`, `revokedAt`                                                                 | yes       | security ops        |
| `Revisions`       | `id`, `entityType`, `entityId`, `actorId`, `occurredAt`, `operation`, `previousVersion`, `newVersion`, `reason`, `idempotencyKey`, `schemaVersion`, `snapshot`                                                                                                          | yes       | never               |
| `Requests`        | `id`, `type`, `payload`, `requesterId`, `requestedAt`, `targetEntityId`, `targetVersion`, `status`, `attemptId`, `attemptCount`, `claimedAt`, `leaseUntil`, `resultReferences`, `errorSummary`, `updatedAt`, `revision`, `idempotencyKey`, `processorId`, `processedAt` | yes       | append pending only |
| `Assets`          | `id`, `entityType`, `entityId`, `screen`, `purpose`, `style`, `theme`, `driveFileId`, `version`, `altText`, `sortOrder`, `enabled`, `fileName`, `folder`, `sourceBlockId`, `sourceReference`, `sha256`                                                                  | yes       | never               |
| `GuideBlocks`     | `blockId`, `sortOrder`, `markdown`, `sourcePage`, `sourceSequence`                                                                                                                                                                                                      | schema    | never               |
| `Meta`            | `key`, `value`                                                                                                                                                                                                                                                          | yes       | never               |

Validation details:

- Exact ordered headers are required; duplicate, missing, unexpected, reordered
  or extra populated columns fail closed. Wholly blank rows are ignored and
  omitted trailing cells are padded; extra populated cells are rejected.
- Present values are validated against column types (string, integer, boolean,
  date, datetime, JSON); JSON is parsed and bounded. Native Sheets values or
  canonical text representations are accepted only where unambiguous (`true`/
  `false`, safe integers, RFC3339 UTC timestamps, `YYYY-MM-DD` dates).
- Content IDs on `Characters`, `Abilities`, `Quests`, `QuestProgress`,
  `QuestMilestones`, `Adventures`, `Inventory`, `Locations`, `Villains`,
  `Prompts`, `Campaign` and `Assets` are bounded stable lowercase slugs
  (`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`). Existing production IDs are preserved
  exactly even when they do not carry an entity prefix; generated content IDs
  remain typed. Security/identity IDs (`Members`, `Invitations`, `Revisions`,
  `Requests`) keep their required prefixes.
- Historical date-only `YYYY-MM-DD` values are accepted and preserved on
  `Characters.updatedAt`, `Quests.updatedAt`, `QuestProgress.occurredAt` and
  `Adventures.updatedAt`; no time-of-day is invented. New events, requests and
  security records continue to require exact RFC3339 UTC timestamps.
- `Adventures.episode` is a zero-padded numeric label string (for example
  `007`); leading zeros are preserved. Existing non-negative integer cells are
  accepted as decimal labels without coercing stored zero-padded text.
- `QuestProgress.eventType` accepts `imported-completion` as historical
  provenance only; it is not a request action or a new transition.
- `Assets.purpose` accepts `avatar`, `cover`, `comic`, `background`, `crest`,
  `map` and `card`. `Assets.style` accepts `rpg`, `cartoon`, `pixel`,
  `pixel-art` and `any`; `Prompts.style` accepts `rpg`, `cartoon`, `pixel` and
  `pixel-art`. `pixel-art` presents as `pixel`, `any` is a deterministic
  fallback after exact/alias matches, and selection never serves disabled,
  unverified or arbitrary assets.
- Historical rows may omit fields that are genuinely unknown (for example
  legacy actor, timestamp, identity binding, revision snapshot, explicit
  revocation time or a historical quest description with a preserved
  objective). Missing values are preserved as blank and never fabricated.
  Blank historical quest descriptions decode as absent and the UI displays the
  objective as a fallback; new `quest.create` requests still require a
  non-blank description. Missing explicit identity bindings deny
  authentication; revisions without a snapshot are listed as non-revertible.
  Historical references remain preserved rather than rewritten.
- `Meta` requires exactly `schemaVersion=3`, `layoutName=family-quest`,
  `schemaDigest=<sha256 of exact schema.json bytes>` and a valid RFC3339 UTC
  `initializedAt` timestamp.
- Runtime verification fails closed with a generic HTTP 500 for missing/
  malformed credentials, environment mismatch, Drive schema mirror byte/digest
  drift, spreadsheet metadata/schema mismatch or enabled-asset verification
  failure. Diagnostics are redacted. Verification is cached at most 300 seconds
  and invalidated after writes; member authorization reads remain fresh.
- Enabled assets require a private environment-local Drive file inside the
  configured assets folder tree (directly or in nested subfolders), supported
  image MIME/extension, matching file name and verified SHA-256 when the sheet
  provides one. The app never serves public asset URLs and never writes asset
  metadata.

## Request queue contract

`Requests` is the single durable queue for every family-content change. A
request row records the stable request ID (deterministically derived from
requester + idempotency key), server-verified requester, action type, optional
target entity/version, bounded JSON payload, `requestedAt` UTC, status, safe
result references, safe error summary, `updatedAt`/`revision`, `idempotencyKey`,
and (after manual processing) `processorId` and `processedAt`.

Supported request types and payloads:

| Type                    | Target                          | Payload                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quest.create`          | none                            | `title`, `description`, optional `objective`, `dueDate`, `reward`, `sourceBlockId`, `sourceNote`                                                                                                                                                                             |
| `content.edit`          | entity ID (`quest`/`character`) | `entityType`, non-empty `changes` allowlist (`quest`: title/objective/description/dueDate/reward/sourceBlockId/sourceNote; `character`: name/title/class/summary/signatureAbility/equipment/comicWeakness/visualContinuity/personalQuest/canonStatus/sourceBlockId/memberId) |
| `content.revert`        | quest ID                        | `entityType: "quest"`, `revisionId` (must reference a snapshot-backed revision)                                                                                                                                                                                              |
| `quest.start`           | quest ID                        | `{}`                                                                                                                                                                                                                                                                         |
| `quest.complete`        | quest ID                        | optional `note`                                                                                                                                                                                                                                                              |
| `quest.dispute`         | quest ID                        | `reason`                                                                                                                                                                                                                                                                     |
| `quest.resolve-dispute` | quest ID                        | `reason`, `outcome` (`upheld-completion` or `reopened`)                                                                                                                                                                                                                      |
| `profile.edit`          | authenticated member ID         | `displayName`, optional `title` (linked character)                                                                                                                                                                                                                           |

Lifecycle:

1. The app validates the authenticated actor, supported action, target pattern
   and bounded payload. For a new request it appends one `pending` row to
   `Requests` using Google Sheets' native `values.append` operation with a
   deterministic request ID/idempotency key and post-append duplicate/readback
   reconciliation; simultaneous submissions cannot overwrite each other and it
   never updates canonical content tabs.
2. Duplicate submission with the same actor and idempotency key returns the
   existing request (no second row). Concurrent identical submissions rely on
   native append plus deterministic request IDs and post-append readback
   reconciliation, collapsing duplicate rows to the earliest record; ambiguous
   append failures are reconciled by request-ID readback before retry so a
   retry does not create another row. Reusing the key for a different
   type/target/version/payload fails with `409 idempotency-conflict`.
3. The UI shows pending/processing/failed status on the affected entity and in
   the request inbox until canonical data is refreshed after processing.
   Submission success means submitted, not applied.
4. ChatGPT manually processes pending rows in order: verify the requester and
   current canonical state, validate target revision/state, then apply
   canonical rows/progress/revisions/history and the `Requests` completion row
   update (`processorId`, `processedAt`, `resultReferences`, blank
   `errorSummary`, incremented `revision`, `updatedAt`) in one atomic Sheets
   `values:batchUpdate` call. Read back all changed ranges and validate before
   accepting completion; recover ambiguous failures by readback without
   reapplying changes (see
   [`schema-reconciliation.md`](schema-reconciliation.md#manual-request-processing-procedure-for-chatgpt)).
5. Stale targets, invalid transitions, unsupported request types and historical
   reverts without snapshots are not applied; ChatGPT records `status=failed`
   with a safe `errorSummary`, timestamp and processor in a single request-row
   update batch, leaving canonical content unchanged. A failed or completed
   request is never applied twice.
6. New requests always start `pending`; `processing`/`completed`/`failed`/
   `cancelled` are processor-controlled states. No lease/worker orchestration
   is required for the manual MVP.

## Implementation map

- `ts-libs/family-quest-domain`: canonical models/validators, request
  validation and deterministic synthetic regression state/processor.
- `ts-libs/family-quest-sheets`: schema loader/validator, canonical row codecs,
  read-only canonical repository plus narrow request/identity writes,
  environment/runtime verifier and verified repository guard.
- `ts-libs/family-quest-api`: authenticated `/api/requests`,
  `/api/quests/:id/revisions`, reads and invitation routes; no direct content
  mutation routes.
- `ts-libs/family-quest-local-dev`: loopback staging-only read mode using
  read-only Google scopes, runtime verification and write-disabled repository.
- `ng-libs/family-quest/*`: request queue UI, pending/failed indicators and
  synthetic pending-request persistence across reloads.

## Validation

`pnpm exec nx run-many -t lint test --projects=family-quest-domain,family-quest-sheets,family-quest-api,family-quest-local-dev --configuration=ci`,
affected Angular lint/test/build,
`CI=true pnpm exec nx run family-quest:e2e` and repository lint checks validate
this layer. Tests cover canonical schema/version/digest and malformed tables,
historical omissions, runtime verifier caching/fail-closed stages, enabled asset
verification, read-only canonical guarantees, every supported request type,
duplicate/conflicting submissions, pending persistence and UI behavior, all
processor outcomes/failures (stale, invalid transition, unsupported, legacy
revert), identity authorization/invitations and synthetic/local-staging
redaction/read-only boundaries.
