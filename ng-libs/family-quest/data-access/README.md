# @peterjokumsen/family-quest/data-access

Angular adapter and `FAMILY_QUEST_REPOSITORY` seam for Family Quest. Re-exports
shared domain contracts and exposes read views (`QuestSummary`,
`GuildProfile`), revision summaries and request summaries.

`SyntheticQuestRepository` delegates to the deterministic synthetic domain
repository and persists non-completed synthetic requests in localStorage for
credential-free reload/pending testing without storing private data.
`HttpQuestRepository` uses same-origin `no-store` API calls for reads,
revisions, request listing and request submission; it never sends provider
credentials and has no direct content update method.
