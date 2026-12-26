# @peterjokumsen/family-quest/sheets

Versioned Google Sheets repository adapter seam for Family Quest, reusing
`@peterjokumsen/family-quest/domain` and the shared API composition root from
`@peterjokumsen/family-quest/api`.

The adapter ships with an in-memory fake Google Sheets transport and synthetic
fixtures only. Live Google credentials, service-account setup and writable
production deployment remain disabled pending owner authorization under #258;
see `docs/family-quest/sheets-repository.md`.
