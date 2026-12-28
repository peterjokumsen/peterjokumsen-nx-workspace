# Family Quest MVP UI (schema v3 / request queue)

Status: **local synthetic UI and tests only — no live family accounts, private
assets, API or cloud resources.** Canonical family content is read-only in the
UI; every content or quest change is submitted through the request queue for
manual ChatGPT processing.

## Views and navigation

- Responsive mobile-first shell with **Home**, **Quests**, **Guild** and
  **Settings**, active-page semantics (`aria-current`), skip link and 44px
  minimum touch targets. Unknown paths resolve to Home; no Journal route.
- **Home** summarizes active/completed quests, active guild members and pending
  requests from the repository seam, with loading/error/retry states.
- **Quests** lists canonical quests and statuses with pending/failed request
  indicators on affected quests. Historical date-only `updatedAt` values are
  displayed explicitly as `(date only)` without inventing a time-of-day,
  existing unprefixed production content IDs are used unchanged in requests and
  revision links, and historical blank descriptions display the quest's
  objective as fallback. Users can request a new quest (`quest.create`) with a
  required non-blank description,
  start (`quest.start`), complete with optional note (`quest.complete`),
  dispute with reason (`quest.dispute`), resolve with outcome/reason
  (`quest.resolve-dispute`), edit title/description (`content.edit`) and revert
  to snapshot-backed revisions (`content.revert`). Conflicting action forms
  disable while a pending/processing request exists for that quest.
- **Guild** lists profiles and linked characters with pending/failed request
  indicators. Historical date-only character update values are marked
  `(date only)`. Editing your own profile submits a `profile.edit` request
  instead of mutating canonical data; the canonical name/title remain unchanged
  while pending.
- **Settings** retains accessible `system|light|dark` themes and independent
  `rpg|cartoon|pixel` artwork styles stored in localStorage under
  `family-quest.display-preferences` with validation, system color-scheme
  reaction and no private data.
- **Request inbox** on Quests lists submitted requests with type, status, target
  and safe error summary. **Refresh** buttons reload canonical reads and
  request status after external/manual processing; nothing in the UI implies
  ChatGPT has run or is running when refreshed.

## Submission and refresh semantics

- Submission success displays “Request submitted (pending)” and never changes
  canonical content optimistically; canonical state remains unchanged until
  ChatGPT processes the request and the app refreshes.
- Pending/failed badges are derived from the request list filtered by target
  entity. Failed requests display the safe `errorSummary`; users can resubmit a
  new request after reviewing the error (server-side idempotency still prevents
  accidental duplicate requests with the same key/payload).
- Credential-free synthetic mode persists non-completed synthetic requests in
  browser localStorage (`family-quest.synthetic.requests`) so pending indicators
  survive reloads without storing private family data. HTTP/staging mode loads
  request status from the authenticated backend with `no-store` caching and
  credentials same-origin; no provider credentials reach the browser.
- Revision history shows supported/revertible versus historical non-revertible
  entries; unsupported legacy reverts are disabled with a clear label.

## Privacy, accessibility and R0 guardrails

- Only synthetic fixtures and local non-sensitive settings/requests are used in
  credential-free development; no private family data, public asset URLs,
  analytics, paid services, credentials or new runtime dependencies are added.
  Asset purposes `crest`/`map`/`card` and styles `pixel-art`/`any` are accepted
  metadata values with deterministic presentation/selection semantics; no
  asset UI serves arbitrary or unverified files, and unsupported display
  contexts use a safe fallback.
- Service worker caching remains app-shell/neutral icons only; private API
  responses and assets are never cached offline.
- Loading/error states use accessible `role="status"`/`role="alert"` semantics,
  responsive layouts avoid horizontal overflow, and touch targets remain at
  least 44px.

## Validation

- `pnpm exec nx run-many -t lint test build --projects=family-quest-domain,family-quest-data-access,family-quest-feature-shell,family-quest-feature-quests,family-quest --configuration=ci`
  passes with 80% coverage thresholds.
- `CI=true pnpm exec nx run family-quest:e2e` covers mobile/desktop navigation,
  request submission for quest start and profile edit, unchanged canonical
  display, pending indicators surviving reload, request inbox, display
  preference persistence/accessibility and responsive bounds.
- Repository format/lint/spell/copy-paste checks pass.
