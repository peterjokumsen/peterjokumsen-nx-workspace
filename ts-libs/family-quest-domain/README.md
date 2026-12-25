# @peterjokumsen/family-quest/domain

Framework-independent Family Quest domain contracts shared by the Angular
application and the future Node API. Pure TypeScript with no Angular or cloud
SDK imports.

## Contents

- Branded stable IDs, distinct member/character IDs and deterministic model
  validation.
- Quest lifecycle models with completion attribution, distinct `Disputed`
  state, dispute/resolution attribution, original completion history and stale
  revision conflict errors.
- Provider-neutral `FamilyQuestRepository` contract, typed API error contract
  and backend-owned authorization policy.
- Deterministic synthetic fixtures and `SyntheticFamilyQuestRepository` test
  double using an injected deterministic clock. No live Google, Sheets or
  identity integration.

## Commands

- `pnpm exec nx build family-quest-domain`
- `pnpm exec nx lint family-quest-domain`
- `pnpm exec nx test family-quest-domain`

See [`docs/family-quest/domain-contracts.md`](../../../docs/family-quest/domain-contracts.md)
for contract boundaries, proposed transition rules and unresolved decisions.
