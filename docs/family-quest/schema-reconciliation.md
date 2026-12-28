# Canonical schema reconciliation plan (staging and production)

This is the owner/ChatGPT handoff for bringing the existing staging and
production Family Quest workbooks to canonical schema version 3. No live
spreadsheet, Drive file, credential or deployment was modified by the
repository work. ChatGPT performs the actual workbook and Drive mirror updates
under owner authorization.

## Target contract

- Canonical repository bytes:
  `ts-libs/family-quest-sheets/schema.json` (SHA-256
  `43ad6d61d07cd7c501c337f4eb7ddc734612dd34085be35cd028e681afb05925`).
  This is the production-compatibility revision of the single canonical V3
  contract: `schemaVersion=3`, `layoutName=family-quest`, 18 tabs and the same
  headers. No V4, adapter, migration or automatic rewrite exists.
- Identical reviewed copies must be placed at each environment's private
  Drive `assets/schema.json` mirror. The backend verifies exact bytes/digest.
- Workbook layout: existing 17 tabs in existing order plus `Meta` tab
  (`key`, `value`). Existing columns remain in their original order; only the
  additive columns below were added in the first V3 reconciliation. No existing
  column is renamed or removed.
- `Meta` values: `schemaVersion=3`, `layoutName=family-quest`,
  `schemaDigest=43ad6d61d07cd7c501c337f4eb7ddc734612dd34085be35cd028e681afb05925`,
  and `initializedAt` preserved from the actual reconciliation timestamp in
  RFC3339 milliseconds format (or the actual timestamp when first reconciled).

### Revised V3 compatibility semantics (no header changes)

These production-compatibility changes are value-level compatibility extensions only; they do
not add columns, tabs or runtime versions:

- Content IDs on `Characters`, `Abilities`, `Quests`, `QuestProgress`,
  `QuestMilestones`, `Adventures`, `Inventory`, `Locations`, `Villains`,
  `Prompts`, `Campaign` and `Assets` are bounded stable lowercase slugs
  (`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`). Existing production IDs are preserved
  exactly and may omit the entity prefix. `Members`, `Invitations`,
  `Revisions` and `Requests` keep their required prefixes.
- Historical date-only `YYYY-MM-DD` values are preserved on
  `Characters.updatedAt`, `Quests.updatedAt`, `QuestProgress.occurredAt` and
  `Adventures.updatedAt`. Do not invent `T00:00:00.000Z` or an actor. New
  events, requests and security records still require exact RFC3339 UTC
  timestamps.
- Historical quests may have blank `description` cells when a valid objective
  is present; preserve the blank (do not invent description text) and keep the
  objective for the UI display fallback. New `quest.create` requests still
  require a non-blank description.
- `Adventures.episode` is a zero-padded numeric label string (for example
  `007`); preserve leading zeros. Existing non-negative integer cells remain
  accepted as decimal labels without coercion.
- `QuestProgress.eventType=imported-completion` is preserved historical
  provenance only, never a new executable request action or invented
  transition.
- `Prompts.style` and `Assets.style` may contain `pixel-art`; `Assets.style`
  may also contain `any`. `Assets.purpose` may contain `crest`, `map` and
  `card`. Preserve these values; presentation treats `pixel-art` as `pixel`
  and `any` as a deterministic fallback after exact/alias matches. Never
  substitute avatar/cover/background or weaken private folder/type/hash checks.

## Exact header reconciliation diff

For a workbook still on the 17-tab baseline (production), apply only these
additive header changes (append to the right of each listed tab's existing
headers); already-reconciled V3 staging already has them:

| Tab             | Append columns in this order                                         |
| --------------- | -------------------------------------------------------------------- |
| `Characters`    | `memberId`                                                           |
| `QuestProgress` | `note`                                                               |
| `Members`       | `identityProvider`, `identitySubject`                                |
| `Invitations`   | `recipientIdentityProvider`, `recipientIdentitySubject`, `revokedAt` |
| `Revisions`     | `schemaVersion`, `snapshot`                                          |
| `Requests`      | `processorId`, `processedAt`                                         |
| `Meta`          | New tab with headers `key`, `value`                                  |

All other tabs (`Abilities`, `Quests`, `QuestMilestones`, `Adventures`,
`Inventory`, `Locations`, `Villains`, `Prompts`, `Campaign`, `Assets`,
`GuideBlocks`) keep their existing headers and order unchanged.

## Value preservation rules

1. Preserve every existing row, stable ID (including IDs without an entity
   prefix), creative field, zero-padded episode label, asset style/purpose and
   real provenance. Never rename IDs or repair references by rewriting them.
2. New columns start blank for historical rows unless a value is verified from
   an exact existing source. Never fabricate identities, member bindings,
   actors, timestamps, snapshots, revocation times or completion history.
3. Preserve historical date-only values exactly in `Characters.updatedAt`,
   `Quests.updatedAt`, `QuestProgress.occurredAt` and `Adventures.updatedAt`;
   do not convert them to invented UTC timestamps.
4. Unambiguous casing differences in enum columns may be normalized to the
   canonical lowercase values (`role`, `status`, `intendedRole`, `purpose`,
   `style`, `theme`, event/status fields) after a backup and before validation.
   Do not guess ambiguous values; leave them for owner review rather than
   silently coercing. Preserve `imported-completion` and all accepted
   style/purpose vocabulary; no unknown-value coercion.
5. `Members.identityProvider`/`identitySubject`:
   - Production: leave historical rows blank unless an explicit verified
     provider+subject pair is already recorded. `identityProviderSubject` is
     preserved legacy provenance only and is not trusted for authentication.
   - Staging: verified staging-only synthetic identities may be populated where
     they match the approved staging-only identity records, separate from
     production.
6. `Invitations`: leave missing recipient identity fields blank; pending
   historical invitations without explicit recipient bindings remain
   unclaimable. Keep existing status values; only record `revokedAt` when an
   actual revocation timestamp is known.
7. `Revisions`: leave `schemaVersion`/`snapshot` blank for historical rows that
   have no reliable full snapshot. Such rows remain visible as history and are
   not revertible; never reconstruct snapshots.
8. `Requests`: preserve existing rows and values. Historical rows are not
   retroactively fabricated into a different format; new app submissions write
   the canonical request fields. `processorId`/`processedAt` are set by ChatGPT
   when processing.
9. `Characters.memberId` remains `null` unless an existing verified account
   link is known; never infer membership from names. A character/pet may remain
   unlinked.
10. `Assets`: keep existing metadata and private Drive file IDs; no new metadata
    columns are needed. Preserve purposes/styles exactly (including `crest`,
    `map`, `card`, `pixel-art`, `any`). Enabled assets must still resolve inside
    the configured private assets folder with matching file name/type and
    `sha256` integrity when provided.
11. Remove nothing and do not rewrite historical `Revisions`, `Requests` or
    content tabs during reconciliation.

## Staging compatibility fixture additions (data-free, staging only)

After updating the staging Drive mirror and Meta digest, add or retain the
staging-only synthetic rows below to exercise the production compatibility
contract. The exact full rows (all columns) are defined in
`ts-libs/family-quest-sheets/src/lib/production-shaped-fixtures.ts`; if a
primary key already exists in staging, keep that existing row instead of
creating a duplicate. Do not copy these synthetic rows into production.

| Tab               | Exact synthetic primary key and compatibility values                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Characters`      | `luna` (`updatedAt=2025-11-02`, `memberId=member-robin`); `bramble-2` (unprefixed numeric suffix)                                                                            |
| `Abilities`       | `ember-spark` (`characterId=luna`)                                                                                                                                           |
| `Quests`          | `lantern-hollow` (`updatedAt=2025-11-03`); `picnic-2` (unprefixed numeric suffix)                                                                                            |
| `QuestProgress`   | `lantern-event-1` (`questId=lantern-hollow`, `eventType=imported-completion`, `occurredAt=2025-11-01`)                                                                       |
| `QuestMilestones` | `lantern-milestone-1` (`questId=lantern-hollow`)                                                                                                                             |
| `Adventures`      | `ember-tale-01` (`episode=007`, `updatedAt=2025-11-05`, `questId=lantern-hollow`, `locationId=ember-hollow`)                                                                 |
| `Inventory`       | `lantern-charm` (`characterId=luna`)                                                                                                                                         |
| `Locations`       | `ember-hollow` (`questId=lantern-hollow`)                                                                                                                                    |
| `Villains`        | `shadow-fox`                                                                                                                                                                 |
| `Prompts`         | `lantern-scene` (`style=pixel-art`)                                                                                                                                          |
| `Campaign`        | `ember-arc`                                                                                                                                                                  |
| `Revisions`       | `revision-lantern-hollow-1` (`entityId=lantern-hollow`, `schemaVersion=3`, snapshot with date-only `updatedAt`)                                                              |
| `Assets`          | `lantern-crest` (`purpose=crest`, `style=any`, disabled); `lantern-map` (`purpose=map`, `style=pixel-art`, disabled); `lantern-card` (`purpose=card`, `style=rpg`, disabled) |

The fixture also includes synthetic `Members` (`member-robin`,
`member-sage`), historical `Invitations` (`invitation-prod-1`, no recipient
binding), `GuideBlocks` (`guide-block-1`) and exact `Meta` values (with the
new schema digest). All fixture rows are synthetic and data-free; enabled
assets are intentionally absent so no private Drive file or URL is implied.

## Environment workflow

### Common prerequisites

- Work in a private owner-controlled context; never place spreadsheet IDs,
  private data, service-account keys or Drive file IDs in public repository
  artifacts, command logs or screenshots.
- Confirm the environment service account/project and trusted staging policy
  remain environment-isolated (`staging` vs `production`).
- Agree a change window/documentation entry for ChatGPT's manual operations.
- Do not enable live application writes or deployment as part of this work.

### Step 1 — Private backup

For each environment separately:

1. Create a private copy/export of the workbook (Drive copy or Sheets version
   snapshot) before any edit; retain it in private storage outside the
   repository with access restricted to the owner/ChatGPT maintainer.
2. Record backup timestamp, workbook identity and a checksum/manifest of the
   pre-change tables in private notes.
3. Verify the backup opens and contains all existing tabs and rows (17 for a
   production baseline workbook, 18 for already-reconciled V3 staging). Keep
   the backup until post-reconciliation acceptance is complete.

### Step 2 — Staging first (dry-run/validation before production)

1. Staging already has the 18-tab header/Meta structure from the initial V3
   reconciliation. After a fresh private backup:
   - verify the existing headers/Meta structure is unchanged;
   - add only the staging-only synthetic compatibility rows above (or confirm
     equivalent existing rows) without rewriting existing values;
   - preserve historical date-only values and accepted content vocabulary;
   - update `Meta.schemaDigest` to the new digest above using the exact
     unchanged `schemaVersion=3` and `layoutName=family-quest`, preserving
     `initializedAt` (or recording the actual reconciliation timestamp).
2. Replace the staging environment-local Drive `schema.json` mirror with the
   exact new canonical bytes and verify its SHA-256 equals the digest above.
3. Validate the staging workbook with the released runtime verifier/schema
   validator (for example an explicitly authorized staging-only run of
   `pnpm family-quest:dev:staging` after owner-approved staging credentials are
   configured, or an offline copy checked with the same bundled validator).
   Startup must pass environment binding, mirror bytes, Meta version/digest,
   exact 18 tabs/headers, row types, duplicate primary keys and enabled-asset
   checks. The local staging backend remains read-only; request/invitation
   writes stay disabled.
4. Review staging readback (quests, members, characters, requests, revisions)
   and record validation evidence. Do not proceed if any validation fails.
5. Exercise request-queue review on staging only after separate owner
   authorization for live staging operations: confirm a submitted request
   remains pending with canonical content unchanged, then practice the manual
   processor procedure below against disposable/synthetic staging records only.

### Step 3 — Production only after staging evidence

1. Repeat the backup step for production independently.
2. Apply the additive header/Meta reconciliation and revised V3 compatibility
   rules to the production workbook, preserving all production IDs,
   relationships, historical date-only values, episodes, event vocabulary,
   asset metadata and unknown provenance blanks. Do not copy staging-only
   synthetic identities or fixture rows into production.
3. Update the production Drive `schema.json` mirror with the exact same new
   canonical bytes and verify the digest above.
4. Validate production with the same runtime verifier in a separately
   authorized production-only check and review readback evidence. No
   application live writes are enabled by this reconciliation.
5. Record owner approval/evidence in the tracking issues. Keep backups until
   acceptance is complete.

### Rollback

If validation or readback fails, stop, do not enable further changes, and
restore the affected environment workbook from its private pre-change backup
(or revert the additive changes in reverse order) and restore its previous
Drive mirror. Never delete unrelated workbook tabs or rewrite canonical content
to force validation to pass.

## Manual request-processing procedure for ChatGPT

Process `Requests` rows in order (oldest `requestedAt` first), one at a time.
ChatGPT is the only processor; no application-side processor or automated
worker exists.

1. Select a `pending` request; verify `requesterId` is an active member and the
   type is in the supported allowlist. Do not rely on client-supplied roles.
2. Validate payload shape and target against current canonical rows:
   - quest actions follow `open -> in-progress -> completed -> disputed`, then
     `upheld-completion -> completed` or `reopened -> open`;
   - `targetVersion`, when present, must equal the current quest revision;
   - `content.edit` may change only allowlisted fields for the target entity;
   - `content.revert` requires a quest revision row with a valid snapshot;
     historical snapshots that are blank/unsupported fail rather than inventing
     history;
   - `profile.edit` targets the requester and updates the member display name
     and linked character title when provided;
   - stale, invalid-transition, missing-target and unsupported requests fail
     with a clear safe `errorSummary` and no canonical changes.
3. Prepare every write for the request before sending anything. A valid
   request is applied as **one atomic Sheets `spreadsheets.values:batchUpdate`
   call** containing all of:
   - the updated canonical row(s) in `Quests`, `Characters` or `Members` with
     the next revision and processing timestamp;
   - the matching `Revisions` row(s) (with `schemaVersion=3` and full snapshot
     for new quest revisions) and `QuestProgress` history row(s) for quest
     actions;
   - the same-request `Requests` row update marking it `completed` with
     `processorId`, `processedAt`, `resultReferences`, incremented `revision`,
     `updatedAt`, and blank `errorSummary`.
     A stable new quest ID is created for `quest.create`; old rows/snapshots are
     never rewritten. For a failure/unsupported request, the single atomic batch
     contains only the `Requests` row update to `failed` with safe
     `errorSummary`, `processorId`, `processedAt`, `updatedAt` and incremented
     `revision`; no canonical content or history rows are included.
4. Verify readback after the batch response: read back every changed canonical
   row, `Revisions`/`QuestProgress` row and the `Requests` row, and validate
   relationships and expected values/revisions. Only readback-confirmed
   completion counts as applied.
5. **Ambiguous failure recovery:** if the batch request times out, returns a
   transport/5xx error, or otherwise has an uncertain outcome, do not blindly
   resubmit content changes:
   - Read back the affected canonical row(s), history row(s) and the `Requests`
     row first.
   - If all intended content/history updates and the `completed`/`failed`
     request update are present and valid, the atomic batch was applied; accept
     readback and do not write anything again.
   - If none of the intended changes are present and the request row is still
     unchanged `pending` (with the target revision unchanged), the batch did
     not apply. Recheck validation and retry the same prepared atomic batch.
   - If readback shows a partial or inconsistent state (for example content
     changed without matching history/request completion, or completion without
     the expected content/history), do not apply the content changes or append
     history again. Halt that request for owner-safe reconciliation; never
     compute a second revision or duplicate records.
6. Retrying a request must never apply it twice. Before preparing a batch,
   never process a request already marked `completed` or `failed`. For a
   `pending` request, if readback shows its intended content/history changes
   are already present, verify they match the prepared outcome exactly and only
   complete the missing `Requests` status if needed; do not re-apply content or
   append duplicate history. A failed/completed request is never reprocessed.
   After processing, the app refreshes canonical content and the pending
   indicator clears; if canonical readback does not reflect the change, do not
   mark the request completed.
