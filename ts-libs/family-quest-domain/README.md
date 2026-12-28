# @peterjokumsen/family-quest/domain

Framework-independent Family Quest domain contracts shared by the API, Sheets
adapter and Angular application. Pure TypeScript with no Angular, Google or
cloud SDK imports.

## Contents

- Branded stable IDs and canonical schema v3 models/validators with historical
  omission tolerance (no fabricated provenance).
- Request queue validation for every supported family-content action, bounded
  payload/target checks and idempotency matching.
- Provider-neutral read/request/identity repository ports, typed error contract
  and backend-owned authorization policy.
- Deterministic synthetic fixtures, repository and a separate synthetic manual
  processor used by tests to prove exactly-once apply/failure/refresh behavior.

## Commands

- `pnpm exec nx build family-quest-domain`
- `pnpm exec nx lint family-quest-domain`
- `pnpm exec nx test family-quest-domain`

See
[`docs/family-quest/domain-contracts.md`](../../docs/family-quest/domain-contracts.md)
and
[`docs/family-quest/sheets-repository.md`](../../docs/family-quest/sheets-repository.md).
