# @peterjokumsen/family-quest/sheets

Versioned Google Sheets repository adapter seam for Family Quest, reusing
`@peterjokumsen/family-quest/domain` and the shared API composition root from
`@peterjokumsen/family-quest/api`.

The adapter ships with an in-memory fake Google Sheets transport and synthetic
fixtures only. Live Google credentials, service-account setup and writable
production deployment remain disabled pending owner authorization under #258;
see `docs/family-quest/sheets-repository.md`.

The canonical v2 `schema.json` contract has complete strict codecs for all 19
tabs, report-only version detection, offline dry-run/backup/apply/verify/
rollback migration, runtime environment and digest verification, relationship
integrity checks and a verified repository guard. These v2 paths are offline
only and are not activated against staging or production spreadsheets; the
existing repository-v1 runtime remains the default.
