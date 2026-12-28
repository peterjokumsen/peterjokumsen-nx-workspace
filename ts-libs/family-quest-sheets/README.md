# @peterjokumsen/family-quest/sheets

Canonical Google Sheets/Drive adapter for Family Quest using one current
schema (`schemaVersion: 3`, `schema.json`, 18 tabs). ChatGPT owns canonical
family content; the application reads canonical content and submits changes
only to the `Requests` queue.

The package provides:

- canonical schema loader/digest validation, strict header/cell/table checks and
  tolerant historical decoding for genuinely unknown provenance;
- a read-only canonical content repository with append-only `Requests` writes
  and a narrow security-only invitation/member write path (disabled unless
  `writeEnabled: true`);
- environment-bound runtime verification of Drive `schema.json` mirror bytes,
  Meta version/digest, canonical tables and enabled private Drive assets, with
  bounded caching/fail-closed generic errors;
- deterministic fake Google Sheets/Drive transports and synthetic tests. No
  live credentials, spreadsheet writes, migration/backup writer or
  `MutationJournal` exist.

See
[`docs/family-quest/sheets-repository.md`](../../docs/family-quest/sheets-repository.md)
and
[`docs/family-quest/schema-reconciliation.md`](../../docs/family-quest/schema-reconciliation.md).
