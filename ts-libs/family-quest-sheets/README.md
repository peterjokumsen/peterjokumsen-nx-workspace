# @peterjokumsen/family-quest/sheets

Versioned Google Sheets repository adapter seam for Family Quest, reusing
`@peterjokumsen/family-quest/domain` and the shared API composition root from
`@peterjokumsen/family-quest/api`.

The adapter ships with an in-memory fake Google Sheets transport and synthetic
fixtures only. Live Google credentials, service-account setup and writable
production deployment remain disabled pending owner authorization under #258;
see `docs/family-quest/sheets-repository.md`.

The canonical v2 `schema.json` contract has complete strict codecs for all 19
tabs, full-range report-only version detection, offline dry-run/durable
backup/state/apply/verify/rollback migration, runtime environment, digest and
enabled-asset verification, relationship integrity checks, a verified
repository guard and a functional `SheetsFamilyQuestRepositoryV2` adapter with
durable `MutationJournal` recovery and migrated-journal replay. The v2
adapter is disabled by default (`activation: 'disabled'`) and all v2 paths
remain offline only; they are not activated against staging or production
spreadsheets and the existing repository-v1 runtime remains the default.
