# Family Quest domain contracts (schemas v3, request-only changes)

Status: **implemented local synthetic contracts — no live Google/Sheets/auth
integration and no provisioning.** Canonical family content is maintained by
ChatGPT in Google Sheets/Drive; the application is a private authenticated
reader and request submission interface. See
[sheets-repository.md](sheets-repository.md) for the canonical schema and
[schema-reconciliation.md](schema-reconciliation.md) for the workbook handoff.

## Boundaries and dependency direction

- `@peterjokumsen/family-quest/domain` is pure TypeScript: stable branded IDs,
  canonical models/validators, request validation, typed API errors,
  authorization policy, repository ports, deterministic fixtures and a
  synthetic request queue/processor test double.
- `@peterjokumsen/family-quest/sheets` implements the ports against the single
  canonical schema v3: read-only canonical content, append-only `Requests`
  writes and a narrow security-only invitation/member write path, with
  environment-bound runtime verification.
- `@peterjokumsen/family-quest/api` is the single authenticated composition
  root (`API` routes below). It never exposes direct content mutation.
- Angular `data-access` and feature libraries consume `QuestRepository` for
  reads and request submission; they never mutate canonical content directly.

## Canonical models (schema version 3)

IDs are branded stable strings matching
`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`, max 80 characters. Content IDs
(`characters`, `abilities`, `quests`, `progress`, `milestones`, `adventures`,
`inventory`, `locations`, `villains`, `prompts`, `campaign`, `assets`) accept
existing production slugs without requiring an entity prefix; generated IDs
keep typed prefixes. Security/identity IDs (`Members`, `Invitations`,
`Revisions`, `Requests`) retain their required `member-*`, `invitation-*`,
`revision-*` and `request-*` prefixes.

- **Member:** `id`, `displayName`, `role` (`member|admin`), `status`
  (`active|revoked`), optional `createdAt`, `updatedAt`,
  `identityProviderSubject` (legacy provenance), explicit
  `identityProvider` (`github|microsoft-entra`) and `identitySubject`.
  Authentication requires a unique explicit provider+subject pair; missing or
  ambiguous historical bindings are denied.
- **Character:** `id`, nullable `memberId`, `name`, optional `title`, RPG
  profile fields, optional `revision`/`updatedAt`/`sourceBlockId`. A character
  or pet need not be an authenticated member. Historical `updatedAt` may be a
  date-only `YYYY-MM-DD` value (`RecordedTimestamp`); the UI marks date-only
  values explicitly instead of inventing time-of-day.
- **Quest:** `id`, `title`, optional `objective`, optional historical
  `description` (blank historical descriptions decode as absent and render
  with the objective as a display fallback), optional `dueDate`, `status`
  (`open|in-progress|completed|disputed`), optional
  `reward`/`completedDate`/`completedByMemberId`, `revision`, `updatedAt`
  (`RecordedTimestamp`, historical date-only preserved), optional source
  fields. Nested completion/dispute completion objects are no longer stored;
  provenance/history lives in `QuestProgress` and `Revisions`. New
  `quest.create` request validation still requires a non-blank description.
- **ProgressEvent:** append-only `id`, `questId`, optional `revision`, `type`
  (`started|completed|disputed|dispute-resolved|reopened|imported-completion`),
  optional `actorMemberId`, `occurredAt` (`RecordedTimestamp`), previous/new
  status, reason, related event, source block and note. Historical omissions
  are preserved. `imported-completion` is read-only historical provenance, not
  an executable request action or invented transition.
- **Invitation:** `id`, optional `recipientLabel`, explicit optional recipient
  identity binding, `role`, SHA-256 `tokenHash`, optional issuer/issuedAt,
  `expiresAt`, `status` (`pending|accepted|revoked`), optional acceptor,
  claimed/revoked timestamps. Historical invitations without explicit binding
  remain unclaimable.
- **RevisionRecord:** generic `id`, `entityType`, `entityId`, optional
  `actorId`/`occurredAt`, `operation`, optional previous/new versions,
  `reason`, `idempotencyKey`, optional `schemaVersion` and nullable `snapshot`.
  Historical rows without snapshots are visible but non-revertible.
- **AssetMetadata:** baseline workbook fields (`id`, optional entity/screen,
  purpose/style/theme, optional Drive id/metadata/hash, version, sortOrder,
  `enabled`). Purposes include `crest`, `map` and `card`; styles include
  `pixel-art` (presentation alias for `pixel`) and `any` (deterministic
  fallback). Assets are private only; no public URLs. Selection requires an
  enabled row with a Drive file and never serves arbitrary assets.
- **Schema-only content:** `Adventures.episode` is a zero-padded numeric label
  string (for example `007`), preserving leading zeros; existing integer cells
  are accepted as labels without coercion. Historical date-only values in
  `Adventures.updatedAt` are preserved.
- **FamilyQuestRequest:** `id`, `type`, bounded JSON `payload`, requester,
  `requestedAt`, optional target entity/version, `status`
  (`pending|processing|completed|failed|cancelled`), result references, error
  summary, timestamps/revision/idempotency key and optional processor fields.

Historical content may omit unknown fields; validation never fabricates them or
enforces operational fields on historical rows unnecessarily.

## Request-only family-content changes

All quest and content changes are submitted to the `Requests` queue:

| Request type            | Target             | Purpose                                                     |
| ----------------------- | ------------------ | ----------------------------------------------------------- |
| `quest.create`          | none               | Create a quest through manual processing                    |
| `content.edit`          | quest or character | Edit allowlisted content fields                             |
| `content.revert`        | quest              | Revert to a snapshot-backed revision; legacy snapshots fail |
| `quest.start`           | quest              | Request `open -> in-progress`                               |
| `quest.complete`        | quest              | Request `in-progress -> completed` with optional note       |
| `quest.dispute`         | quest              | Request `completed -> disputed` with reason                 |
| `quest.resolve-dispute` | quest              | Request `disputed -> completed` or `reopened` with reason   |
| `profile.edit`          | own member ID      | Request display-name/linked guild-title update              |

The server derives a small stable request ID from the authenticated actor and
idempotency key. Repeating the same submission returns the existing request;
reusing a key for a different action/target/payload returns
`409 idempotency-conflict`. Supported payloads are bounded and strictly
allowlisted; unsupported request types are rejected for new submissions and
preserved as non-executable history if already present in the workbook.

Request status transitions are manually driven by ChatGPT (`pending ->
processing -> completed|failed`, or `cancelled` if supported operationally).
The application only submits `pending` rows, lists requests and displays
pending/failed indicators; it never applies a request itself. Stale target
revisions, invalid transitions and missing/unsupported targets fail with a safe
message and no canonical mutation.

## Authorization and error contract

- Callers pass only an `AuthenticatedActor` with a verified member ID; the
  backend loads membership/role/status from canonical data. Client roles,
  headers or body member IDs are never trusted.
- Unknown identity -> `401 unauthenticated`; revoked or role-less access ->
  `403 forbidden`; malformed input -> `400 validation-error`; missing entity ->
  `404 not-found`; idempotency key reuse with different payload ->
  `409 idempotency-conflict`; unexpected failures -> generic
  `500 internal-error` without internal details.
- Both active admins have equal rights. Invitations remain admin-managed;
  invitation claim binds the verified recipient identity to a new member and
  rejects revoked/expired/accepted/wrong-recipient/tampered/duplicate bindings.

## Synthetic queue and processor

`SyntheticFamilyQuestRepository` implements reads, request submission/lists
and invitation contracts with an injected deterministic clock.
`createSyntheticFamilyQuestEnvironment()` also exposes a separate
`SyntheticFamilyQuestProcessor` used only by tests/local verification to
simulate manual ChatGPT processing exactly once: it validates current state,
stale revisions and transitions, applies changes/history or records safe
failures, and never exposes app content mutation APIs. Pending synthetic
requests can persist in browser `localStorage` for reload UX testing; no
private data is stored client-side.

## Validation

Domain tests cover primitives/models, historical omissions, request validation
for every supported type, duplicate/conflict handling, authorization, all
processor outcomes (create/edit/revert/start/complete/dispute/resolve both
ways/profile edit), failed stale/invalid/unsupported requests and invitation
lifecycle/idempotency.
