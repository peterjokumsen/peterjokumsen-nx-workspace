# Family Quest Google Sheets repository adapter (D03 / #248)

Status: **local synthetic implementation with fake Google Sheets transport
only — no live Google credentials, service-account setup, real sheet writes or
provisioning.** Prepared on 2026-12-25 for issue
[#248](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/248)
(parent epic [#240](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/240)),
stacked on #249. Real integration/contract evidence, service-account setup,
backup storage and live write activation remain blocked by owner approval and
`#258`/ADR-001.

## Shared API architecture and boundary

- `ts-libs/family-quest-sheets`
  (`@peterjokumsen/family-quest/sheets`) implements the shared
  `FamilyQuestRepository`/identity ports from `@peterjokumsen/family-quest/domain`
  and the composition-root contract from `@peterjokumsen/family-quest/api`
  (from #249). It can be injected directly into
  `createFamilyQuestApi({ repository })`; there is no parallel API or domain
  model.
- The adapter reads/writes the versioned logical Google Sheets schema below
  through a narrow `GoogleSheetsTransport` port
  (`getSpreadsheet`, `batchGetValues`, `batchUpdateValues`,
  `batchUpdateSpreadsheet`). `FakeGoogleSheetsTransport` models realistic API
  response shapes (missing values for empty ranges, metadata/grid properties,
  batch ranges) and injectable before/partial/after write failures.
- No Google SDK dependency, paid API, workspace changes to R0 hosting or
  credentials were added. The adapter is Node 22-compatible TypeScript.

## Versioned sheet schema (schema version 1)

`Meta` stores `schemaVersion` and `initializedAt`. All rows use stable IDs from
the shared domain and are validated on read/write through domain validators.
`initializeFamilyQuestSchema` and `migrateFamilyQuestSchema` are explicit,
serialized operations; reads fail closed if the schema is missing, empty,
corrupt or not current.

| Sheet           | Columns (in order)                                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Meta`          | `key`, `value`                                                                                                                                                                                 |
| `Members`       | `id`, `displayName`, `role`, `status`, `createdAt`, `identityProvider`, `identitySubject`                                                                                                      |
| `Characters`    | `id`, `memberId`, `name`, `title`                                                                                                                                                              |
| `Quests`        | `id`, `title`, `description`, `status`, `revision`, `createdAt`, `updatedAt`, `createdByMemberId`, `completion`, `completionHistory`, `dispute`, `disputeResolution`                           |
| `QuestProgress` | `id`, `questId`, `revision`, `type`, `actorMemberId`, `occurredAt`, `note`                                                                                                                     |
| `Revisions`     | `id`, `schemaVersion`, `questId`, `revision`, `action`, `actorMemberId`, `recordedAt`, `snapshot`                                                                                              |
| `Invitations`   | `id`, `recipientLabel`, `recipientIdentityProvider`, `recipientIdentitySubject`, `role`, `tokenHash`, `issuedByMemberId`, `issuedAt`, `expiresAt`, `status`, `acceptedByMemberId`, `revokedAt` |
| `Assets`        | `id`, `questId`, `ownerMemberId`, `kind`, `mediaType`, `byteSize`, `checksumSha256`, `storageProvider`, `storageKey`, `visibility`, `createdAt`                                                |
| `Requests`      | `requestKey`, `actorKey`, `idempotencyKey`, `operation`, `fingerprint`, `status`, `createdAt`, `updatedAt`, `result`                                                                           |

- Nested quest fields (`completion`, `completionHistory`, `dispute`,
  `disputeResolution`, revisions `snapshot`) are JSON cells validated through
  domain validators after parsing; malformed JSON fails with
  `DomainValidationError`.
- Legacy schema version 0 (unversioned/Meta version 0) migrates explicitly to
  version 1 by adding missing sheets/headers and updating `Meta` while
  preserving existing rows. Initializing an older schema requires explicit
  migration; newer or malformed versions fail closed.
- Generated progress/revision IDs use bounded deterministic helpers from the
  domain (`buildProgressEventId`/`buildRevisionId`) so maximum-length valid quest
  IDs still produce valid stable IDs <=80 characters instead of overflowing.

## Durable idempotency, conflict handling and partial-write recovery

- Every mutation runs inside an injected `WriteSerializer` single-writer
  boundary. Without a serializer, mutations fail closed with
  `AuthorizationError`; reads remain available. The process-local
  `createInMemoryWriteSerializer` is for local/tests. **Google Sheets provides no
  compare-and-swap/transaction primitive and no proven distributed mutual
  exclusion here; multi-instance live writes remain disabled until the owner
  approves a distributed single-writer/lock architecture.**
- With serialization, concurrent transition attempts conflict on revision
  (`RevisionConflictError`) rather than silently overwriting; tested with two
  repository instances sharing a serializer.
- Actor-bound durable idempotency records live in `Requests`, keyed by
  `(actorKey, idempotencyKey)` with an operation/payload fingerprint. Repeating
  the same request returns the stored result (including pending/completed
  status); reusing the key for a different payload fails with
  `IdempotencyConflictError`; cross-actor keys are isolated.
- Write flow persists a `pending` request record with the planned result before
  entity sheet writes, writes entity rows in a batch, verifies by reconciliation
  on retry, then marks the request `completed`. On an ambiguous failure or
  partial write, retrying from a fresh repository instance reconciles the
  pending record: matching rows are accepted, missing rows are repaired, older
  quest/revision or pending invitation updates may be completed, and unexpected
  concurrent edits fail closed with a recovery conflict error.
- Quests remain append-only for revisions/progress and revision-checked for
  updates; invitation acceptance/revocation is single-use/pending-only.

## Backup/export, restore and direct-edit recovery

- `exportFamilyQuestBackup` exports all schema tables with `schemaVersion`,
  `exportedAt` and a SHA-256 checksum. `restoreFamilyQuestBackup` requires the
  serializer, validates version/checksum/headers/row widths, requires a current
  initialized destination schema and writes the full backup.
- Direct manual edits are not trusted: headers/schema/data are validated on
  every read, so invalid rows fail closed. Recovery procedure: stop writes,
  export/backup if valid, repair invalid rows or restore the last validated
  backup, then verify reads and domain invariants. Tests corrupt a direct edit
  and restore from backup.
- Backups can contain private family data and hashed invitation tokens (never
  raw tokens or credentials); store them only in owner-approved private storage
  during authorized integration. No backup storage is provisioned here.

## Canonical v2 offline implementation (not activated)

The reviewed `ts-libs/family-quest-sheets/schema.json` contract (SHA-256
`85d33707b60a60e8fd12d6be5f32458130141ecee0f6e2bb63a3ab81b0fcf351`) defines
the 19-tab target layout with strict column order and types. The offline
implementation includes:

- **Complete v2 codecs:** strict encode/decode for every target tab, including
  Members/Characters/Quests/Revisions, QuestProgress with status/reason/source
  provenance, all content tabs, Invitations, Assets, editorial Requests, Meta
  and MutationJournal reused from the durable request record type. Historic
  repository-v1 codecs and schemaVersion 1 quest revisions remain supported.
- **Version-aware detection and validation:** `detectFamilyQuestSchemaLayout`
  reports `empty`, `legacy-live-17-tab`, `repository-v1`, `target-v2` or
  `unknown` with tab/header/Meta issues without mutating data.
  `validateFamilyQuestV2Schema` reads the full used range (no A–Z bound),
  detects unexpected populated columns across the sheet, accepts native
  Google Sheets booleans/integers alongside canonical strings without unsafe
  coercion, enforces exact 19-tab/column sets, unique primary keys, required
  Meta keys/digest and relationship integrity (including same-quest progress
  links and accepted-invitation recipient identity matching).
- **Offline migration:** `planFamilyQuestMigration` is a read-only dry run
  with deterministic mapping from legacy-live or repository-v1, full
  relationship validation before mutation, unresolved row reporting (never
  fabricating historical authors/timestamps) and checksum-protected output.
  `migrateFamilyQuestToV2` requires a serializer, environment binding,
  durable private `FileFamilyQuestMigrationBackupStore` and
  `FileFamilyQuestMigrationStateStore`, persists and verifies a
  checksum-protected backup bound to the environment/spreadsheet before the first
  mutation, updates target tabs, verifies readback, writes Meta last,
  revalidates the schema and recovers interrupted or failed migrations.
  `rollbackFamilyQuestMigration` validates backup identity/checksum, restores
  the exact original layout, safely removes only migration-created tabs and
  refuses to overwrite unrelated tabs or subsequent edits. No live migration
  is authorized or executed here.
- **Runtime verification:** `verifyFamilyQuestRuntime` and the bounded-TTL
  `createFamilyQuestRuntimeVerifier` (maximum 300,000 ms) verify
  environment-bound transport configuration, the environment-local Drive
  `schema.json` mirror bytes and digest, Meta digest/version/layout, all
  tab/row/relationship invariants and every enabled asset against its
  authorized environment-local Drive metadata, bytes, size and SHA-256.
  Concurrent verification cannot repopulate stale cache entries after
  invalidation or reuse a pre-write request after a write. Failures return a
  generic internal configuration error without private values, clear the
  cache and never fall back to mocks.
- **Verified repository guard and v2 adapter:** `VerifiedFamilyQuestRepository`
  binds repository, verifier, environment and spreadsheet identities, rejects
  mismatches, invalidates verification after every attempted mutation
  (including failed/ambiguous writes), revalidates after successful writes and
  keeps member authorization reads fresh so revoked grants fail closed even
  while schema metadata is cached. `SheetsFamilyQuestRepositoryV2` implements
  the canonical 19-tab repository operations with authorization, quest
  transitions/disputes/revisions, invitations, assets and durable
  `MutationJournal` idempotency, including safe replay of migrated pending
  and completed journal records across fresh instances.
  `createVerifiedFamilyQuestRepositoryV2` wires the actual v2 adapter to the
  runtime verifier. V2 activation remains explicitly disabled by default
  (`activation: 'enabled'` is required); repository-v1 remains the default.

All v1 and v2 tooling is synthetic/offline only. No staging or production
spreadsheet migration, v2 activation, real Google credentials, or live backup
storage is performed; #258 gates remain in force.

## Live Google integration prerequisites (deferred, owner action required)

Before any real Google integration or live write activation under #258:

- Owner approves the write-serialization architecture (single trusted writer
  or proven distributed lock/serialization) and identity/invitation decisions
  from #249/ADR-001.
- Create a **dedicated Google service account** only at authorized integration
  time, least privilege: Google Sheets editor on the single intended private
  sheet (and Drive viewer only on approved folders if needed later). Keep
  service-account keys out of git, client bundles, logs, previews and public
  artifacts; store only in owner-approved production secret storage; document
  rotation/revocation and revocation runbook. Do not enable Google credentials
  in SWA application settings while public/untrusted PR previews can run API
  code (ADR-001 preview-isolation blocker).
- Use a disposable synthetic test sheet/range and run real contract tests
  (reads/writes, stale revisions, ambiguous retries, partial recovery, backup/
  restore, limits); verify actual Google Sheets API quotas/CAS behavior and
  billing/Google storage headroom. Until then live integration remains
  disabled and no live verification is claimed from mocks.

## Validation

`pnpm exec nx run family-quest-sheets:test --configuration=ci`,
`pnpm exec nx run-many -t lint build --projects=family-quest-domain,family-quest-api,family-quest-sheets`
and affected workspace checks validate this layer. Tests cover schema
initialization/migration/validation, fake provider response shapes, full
repository contract parity, authorization, stale revisions, actor-bound
idempotency, serialized concurrency, partial/ambiguous write recovery across
fresh instances, recovery conflicts, bounded IDs, backup/checksum/restore and
direct-edit corruption recovery. Phase 2 regression coverage adds the full
19-tab v2 contract round-trip and malformed-input matrix, layout detection,
dry-run/apply/idempotent/rollback migration with durable backup/state stores,
environment/digest runtime verification with cache invalidation and
fail-closed drift, enabled-asset verification, relationship integrity,
field preservation across all 19 tabs, v2 repository reads/writes against
the same migrated fake spreadsheet, fresh-instance mutation recovery,
authorization/environment isolation, stale-grant rejection and migrated
pending/completed mutation-journal replay.
