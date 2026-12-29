# Family Quest UI Design Decisions

## Shell and navigation (#338)

- Mobile uses a fixed bottom navigation bar with icon + label links for Home,
  Quests, Guild and Settings, `safe-area-inset-bottom` padding and matching
  bottom content padding so pages are never obscured.
- At `48rem` (768px) and above the shell switches to a sticky sidebar rail with
  the same semantic navigation. The tablet breakpoint is exercised by the
  visual baseline at `768x1024`.
- The skip link, `aria-label="Primary"` navigation, `aria-current="page"` active
  state and keyboard focus ring are preserved across both shell modes.
- The shell exposes the user's display preferences through
  `DisplayPreferencesService` and the document root `data-theme` /
  `data-art-style` attributes.

## Shared theme tokens

`apps/family-quest/src/styles.scss` defines reusable spacing, surface, elevation,
status and typography tokens (`.fq-eyebrow`, `.fq-hint`, `.fq-section-banner`,
`.fq-banner-art`, `.fq-banner-copy`, `.fq-panel`, `.fq-card`, `.fq-state`) so
screens compose the same visual language without duplicating structural CSS.

Light/dark themes and RPG/cartoon/pixel artwork styles remain independently
configurable. Status and navigation token contrast ratios are at least 7.7:1
against their paired backgrounds (WCAG AA requires 4.5:1 for body text), and
`box-sizing: border-box`, `min-width: 0`, `max-width: 100%` plus
`overflow-x: clip` prevent horizontal overflow at narrow viewports.

## Responsive forms and cards

Shared cards, panels and inputs use `min-width: 0`, `max-width: 100%` and
44px minimum touch targets. The guild profile editor and quest request panels
use responsive grids that collapse cleanly below `48rem`.

## Visual regression evidence

The deterministic baseline (`apps/family-quest/e2e/visual-baseline.spec.ts`)
captures mobile, tablet, desktop and narrow viewports across light/dark/system
themes and all artwork styles. Screenshots and expected coverage follow the
generic `ci-reporting` `v0.4.1` contract documented in
[`docs/ci-e2e-reporting.md`](../ci-e2e-reporting.md); baseline-vs-after
comparisons run through the reusable reporting workflow after merge to `main`.
No new UI framework, external font, paid image service or private imagery is
introduced.

## Screen decisions and deferred work (#339)

- **Home:** hearth artwork sits beside the intro rather than dominating it;
  summary cards show active/completed quests, active members and pending
  requests, with an explicit empty-quest note and loading/error/retry states.
- **Quests:** canonical quest cards keep status pills distinct from pending
  request and failed request badges; create/start/complete/dispute/resolve/edit/
  revert remain request-only workflows with no canonical mutation.
- **Guild:** cards keep consistent heights with a synthetic crest badge,
  visible role/status pills, non-overflowing profile editing and pending/failed
  request feedback. Private avatars remain behind the authenticated asset
  resolver (#253/#256).
- **Settings:** theme and artwork style remain independent, labelled radio
  groups with a live preview image using the same bundled artwork and persisted
  local-only preferences.

Deferred: live private asset resolution/fallback beyond bundled synthetic
placeholders (#253/#256), additional synthetic fixture states (disputed quest,
applied requests, unavailable asset) for E2E screenshots, and production UI
verification against a deployed staging environment while deployment remains
gated by #258.
