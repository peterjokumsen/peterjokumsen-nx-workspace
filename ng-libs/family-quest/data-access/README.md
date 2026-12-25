# @peterjokumsen/family-quest/data-access

Angular repository adapter for Family Quest. Preserves the existing
`FAMILY_QUEST_REPOSITORY` injection token, `QuestRepository` read view,
`QuestSummary`, deterministic `SYNTHETIC_QUESTS` view data and
`SyntheticQuestRepository` provider while re-exporting the framework-independent
contracts from `@peterjokumsen/family-quest/domain`.

The adapter only maps domain quests to the Angular read view and delegates to the
shared deterministic synthetic mock; domain transitions, authorization, schema
validation, revisions, conflicts and idempotency live in
`ts-libs/family-quest-domain` (see
`docs/family-quest/domain-contracts.md`). Synthetic data only — no live Google
or authentication integration.
