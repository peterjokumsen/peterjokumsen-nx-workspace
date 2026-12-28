# Canonical schema reconciliation plan (staging and production)

This is the owner/ChatGPT handoff for bringing the existing staging and
production Family Quest workbooks to canonical schema version 3. No live
spreadsheet, Drive file, credential or deployment was modified by the
repository work. ChatGPT performs the actual workbook and Drive mirror updates
under owner authorization.

## Target contract

- Canonical repository bytes:
  `ts-libs/family-quest-sheets/schema.json` (SHA-256
  `69cb9edba5f519527f436b933ed17eb7fd18fc477c162814b1acff7c58b003e9`).
- Identical reviewed copies must be placed at each environment's private
  Drive `assets/schema.json` mirror. The backend verifies exact bytes/digest.
- Workbook layout: existing 17 tabs in existing order plus new `Meta` tab
  (`key`, `value`). Existing columns remain in their original order; only the
  additions below are appended. No existing column is renamed or removed.
- `Meta` values: `schemaVersion=3`, `layoutName=family-quest`,
  `schemaDigest=69cb9edba5f519527f436b933ed17eb7fd18fc477c162814b1acff7c58b003e9`,
  and `initializedAt` set to the actual UTC reconciliation timestamp in
  RFC3339 milliseconds format.

## Exact header reconciliation diff

Both workbooks currently share the 17-tab baseline. Apply only these additive
header changes (append to the right of each listed tab's existing headers):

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

1. Preserve every existing row, stable ID, creative field and real provenance.
2. New columns start blank for historical rows unless a value is verified from
   an exact existing source. Never fabricate identities, member bindings,
   actors, timestamps, snapshots, revocation times or completion history.
3. Unambiguous casing differences in enum columns may be normalized to the
   canonical lowercase values (`role`, `status`, `intendedRole`, `purpose`,
   `style`, `theme`, event/status fields) after a backup and before validation.
   Do not guess ambiguous values; leave them for owner review rather than
   silently coercing.
4. `Members.identityProvider`/`identitySubject`:
   - Production: leave historical rows blank unless an explicit verified
     provider+subject pair is already recorded. `identityProviderSubject` is
     preserved legacy provenance only and is not trusted for authentication.
   - Staging: verified staging-only synthetic identities may be populated where
     they match the approved staging-only identity records, separate from
     production.
5. `Invitations`: leave missing recipient identity fields blank; pending
   historical invitations without explicit recipient bindings remain
   unclaimable. Keep existing status values; only record `revokedAt` when an
   actual revocation timestamp is known.
6. `Revisions`: leave `schemaVersion`/`snapshot` blank for historical rows that
   have no reliable full snapshot. Such rows remain visible as history and are
   not revertible; never reconstruct snapshots.
7. `Requests`: preserve existing rows and values. Historical rows are not
   retroactively fabricated into a different format; new app submissions write
   the canonical request fields. `processorId`/`processedAt` are set by ChatGPT
   when processing.
8. `Characters.memberId` remains `null` unless an existing verified account
   link is known; never infer membership from names. A character/pet may remain
   unlinked.
9. `Assets`: keep existing metadata and private Drive file IDs; no new metadata
   columns are needed. Enabled assets must still resolve inside the configured
   private assets folder with matching file name/type and `sha256` integrity
   when provided.
10. Remove nothing and do not rewrite historical `Revisions`, `Requests` or
    content tabs during reconciliation.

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
3. Verify the backup opens and contains all 17 existing tabs and rows. Keep the
   backup until post-reconciliation acceptance is complete.

### Step 2 — Staging first (dry-run/validation before production)

1. Update only the staging workbook:
   - add the exact appended headers above and the `Meta` tab;
   - populate/reconcile only verified staging-only identity values according to
     the preservation rules;
   - set `Meta` values with the exact staging schema digest and an actual UTC
     `initializedAt` timestamp;
   - write `Meta` last, after all tabs/headers/rows are ready.
2. Update the staging environment-local Drive `schema.json` mirror with the
   exact canonical bytes and verify its SHA-256 equals the digest.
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
2. Apply the identical additive header/Meta/verified-identity reconciliation to
   the production workbook, preserving all historical values and leaving
   unknown provenance blank. Do not copy staging-only synthetic identities into
   production.
3. Update the production Drive `schema.json` mirror with the exact same
   canonical bytes and verify the digest.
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
