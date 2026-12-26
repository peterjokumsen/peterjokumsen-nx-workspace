# Family Quest MVP UI shell, guild profiles and display preferences (M01 / #250)

Status: **local synthetic UI implementation and tests only — no live family
accounts, private assets, API or cloud resources.** Prepared on 2026-12-25 for
issue
[#250](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/250)
(parent epic [#242](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/242)).
The app remains deterministic synthetic data only.

## Implemented views and navigation

- Responsive mobile-first shell with primary navigation for **Home**, **Quests**,
  **Guild** and **Settings**, active-page semantics (`aria-current`), a skip
  link and 44px minimum touch targets. No Journal navigation or route remains;
  unknown paths resolve to Home.
- **Home** summarizes active/completed quests and active guild members loaded
  through the existing `FAMILY_QUEST_REPOSITORY` injection token, with
  loading/error/retry states and links to Quests, Guild and Settings.
- **Quests** keeps the lazy synthetic quest list with loading/empty/error
  states and responsive cards.
- **Guild** lists synthetic guild profiles with linked characters, loading/
  empty/error/retry states, and self-service profile editing (display name and
  guild title) for the synthetic preview member. Saves show accessibility
  status/error messages and handle revision conflicts by reloading latest
  profiles.

## Focused guild profile port and mock

`ng-libs/family-quest/data-access` adds a focused `GuildProfileRepository`
port and `SyntheticGuildProfileRepository` built from shared domain `Member`,
`Character`, validation, authorization and error contracts (no parallel domain
model and no direct fixture mutation). Updates are actor-bound (active member
may update only their own profile), validate trimmed display name/title,
enforce expected revision with `RevisionConflictError`, support actor-bound
idempotent retries/`IdempotencyConflictError`, and preserve character/title
defaults. The Angular `SyntheticQuestRepository` adapter delegates guild reads
and profile updates through this port.

## Accessible themes and independent artwork styles

`DisplayPreferencesService` persists only non-sensitive display preferences
(`theme`: `system | light | dark`; `artStyle`: `rpg | cartoon | pixel`) in
`localStorage` under `family-quest.display-preferences`, validates stored
values with safe fallbacks, reacts to system color-scheme changes and sets
`data-theme`, `data-art-style` and `color-scheme` on the document root. Theme
and artwork-style choices are independent and available in Settings; the
Material light/dark tokens and bundled neutral system-font/CSS fallbacks provide
high-contrast light and dark appearances without external or private assets.
Global styles include visible focus outlines and reduced-motion handling.

## Synthetic-only privacy and R0 guardrails

- Only synthetic fixtures and local preferences are used; no private family
  data, images, analytics, paid services, credentials or new dependencies are
  added.
- No private API/service-worker caching was added; the service worker continues
  to cache only the app shell and neutral icons.

## Validation

- `pnpm exec nx run-many -t lint test build --projects=family-quest-domain,family-quest-data-access,family-quest-feature-shell,family-quest-feature-quests,family-quest --configuration=ci`
  — passed (100% coverage thresholds for data-access, feature-shell,
  feature-quests and app).
- `CI=true pnpm exec nx run family-quest:e2e` — mobile journey covers
  Home/Quests/Guild/Settings navigation, guild profile edit, all theme/style
  options and reload persistence; additional desktop viewport check ensures no
  horizontal overflow.
- `pnpm run format:check`, `lint:markdown`, `lint:spell`, `lint:copy-paste` —
  passed.
