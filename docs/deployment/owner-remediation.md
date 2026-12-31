# Owner remediation and cutover checklist

All commands below require explicit owner approval and an authorized operator
context. They are idempotent and read-only where stated; none are executed by
CI or by the audit agent. They preserve Family Quest isolation/live-disabled
behavior, existing security gates, Free-tier/near-R0 resources and all
environment protection rules.

## 1. Enable the scoped `pull_request_target` policy

Complete the review in
[pull-request-target-review.md](pull-request-target-review.md) first. This
creates or updates one repository Actions policy scoped only to
`.github/workflows/deploy.yml`, allowing only `workflow_run` and
`pull_request_target`:

```bash
set -euo pipefail
REPO=peterjokumsen/peterjokumsen-nx-workspace
POLICY_NAME='allow-cd-pull-request-target'
POLICY_BODY=$(cat <<'JSON'
{
  "name": "allow-cd-pull-request-target",
  "enforcement": "active",
  "conditions": {
    "workflow_path": {
      "include": [".github/workflows/deploy.yml"],
      "exclude": []
    }
  },
  "rules": [
    {
      "type": "restrict_action_events",
      "parameters": {
        "allowed_events": ["workflow_run", "pull_request_target"]
      }
    }
  ]
}
JSON
)
PID=$(gh api -H 'X-GitHub-Api-Version: 2026-03-10' \
  "repos/$REPO/actions/policies?per_page=100" \
  --jq ".policies[]? | select(.name==\"$POLICY_NAME\") | .id" | head -n1)
if [ -n "$PID" ]; then
  printf '%s' "$POLICY_BODY" | gh api -X PUT \
    -H 'X-GitHub-Api-Version: 2026-03-10' \
    "repos/$REPO/actions/policies/$PID" --input - >/dev/null
else
  printf '%s' "$POLICY_BODY" | gh api -X POST \
    -H 'X-GitHub-Api-Version: 2026-03-10' \
    "repos/$REPO/actions/policies" --input - >/dev/null
fi
gh api -H 'X-GitHub-Api-Version: 2026-03-10' \
  "repos/$REPO/actions/policies?per_page=100" \
  --jq ".policies[] | select(.name==\"$POLICY_NAME\")"
```

## 2. Reconcile Azure RBAC against the canonical identity matrix

The canonical matrix is `.github/deployment/apps.json` plus
`node scripts/deployment/identities.mjs matrix`. The reconciler uses the
documented Azure CLI response contract (`roleType: "CustomRole"`,
`type: "Microsoft.Authorization/roleDefinitions"` and full `permissions`
blocks) and only reconciles explicitly owned roles and identities:

- Managed roles must be uniquely matched by immutable role definition ID
  (`roleType` custom, exact subscription path, exact assignable scope). An
  existing role with a non-canonical GUID is adopted only when its managed
  description marker matches exactly; otherwise reconciliation fails closed as
  unowned. No mutation is based on role name alone.
- All 12 canonical identities must resolve to exactly one app registration,
  exactly one service principal and exactly one federated credential matching
  the canonical issuer, exact environment subject and audience. Missing,
  duplicate or extra credential state fails closed.
- Assignment reconciliation is bidirectional against the canonical identity
  matrix: every one of the 12 managed identities must have its exact mandatory
  assignment (immutable assignment ID, principal ID, role definition ID and
  resource scope). Missing mandatory assignments fail closed and are never
  repaired automatically.
- The read-only inventory requests `--all --include-inherited`; unexpected
  additional roles or inherited/broader-scope grants on managed identities or
  managed roles (for example Contributor, token-read/cross-app permissions or
  unauthorized infrastructure privileges) fail closed and are never removed
  automatically. Incomplete, duplicate-ID or malformed inventories fail closed.
- The four `azure-provisioning-provider-*` assignments are distinguished as
  optional provisioning assignments: `explicitly-authorized-optional` when
  `--authorize-provider-permissions` is supplied (planned creates are allowed
  only for missing optional provider assignments), or
  `existing-canonical-optional` when present and verified from prior owner
  authorization without that flag. Any other grant is unauthorized.
- Every permission block's `actions`, `notActions`, `dataActions` and
  `notDataActions` are compared. `--live` reports exact current/proposed
  permissions and added/removed entries, including extra blocks and exclusions.
- Family Quest protection: a genuinely unchanged (`no-op`) shared role may
  coexist with its expected Family Quest assignment. Any role create/update
  that would affect Family Quest, or any Family Quest assignment change,
  fails closed.

Preview the credential-free plan first:

```bash
SUB=$(az group show --name blog-swa-rg --query id -o tsv | cut -d/ -f3)
TENANT=$(az account show --subscription "$SUB" --query tenantId -o tsv)
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT"
```

Review the read-only live reconciliation and record its deterministic
`planFingerprint` (the command performs Azure read calls only and rejects
tenant/subscription mismatch before reading):

```bash
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" --live
# Add --authorize-provider-permissions only after separate owner approval of
# target-RG provider writes (Family Quest remains excluded):
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" \
  --authorize-provider-permissions --live
```

Inspect `planFingerprint`, exact role changes (`create`/`update`/`no-op`,
immutable `roleDefinitionGuid`, `ownership`, current/proposed permissions and
`permissionDiff`), resolved identity IDs/federations, complete
`assignmentInventory` (all unchanged mandatory assignments plus verified
optional provisioning entries and their authorization category), assignment
changes and `affectedAssignments`. Apply only with the exact fingerprint from
the reviewed `--live` output (and only with `--authorize-provider-permissions`
if that provider plan was reviewed):

```bash
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" \
  --apply --plan-fingerprint "<reviewed-sha256>"
# Provider roles are a separately reviewed owner gate:
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" \
  --authorize-provider-permissions \
  --apply --plan-fingerprint "<reviewed-provider-sha256>"
```

`--apply` immediately re-reads account, role definitions, all identity
metadata/federations and the complete subscription+inherited assignment
inventory, then recomputes the fingerprint. Any drift in tenant/subscription,
immutable IDs, ownership, permissions, mandatory or optional assignments,
identities or targets fails closed before the first mutation. The fingerprint
includes every unchanged mandatory assignment and its immutable assignment ID,
so adding, removing, replacing or otherwise changing even an unchanged
mandatory assignment after review invalidates approval.

**Partial-failure recovery and safe retries:** mutations are ordered
(role definitions first, then provider assignments) and the tool prints a
JSON `partial-failure` result with `applied`, `failedChange` and
`remainingChanges` if a write fails. It never automatically retries a failed
write. Re-run `--live` to inspect the remaining changes and review a fresh
`planFingerprint`; re-run `--apply` with that new fingerprint. Completed role
updates and created assignments become verified no-ops/present on the retry,
so retries are idempotent and do not duplicate roles or assignments. Do not
reuse the stale fingerprint.

The script never deletes roles or assignments, never modifies unrelated roles
or identities, and leaves no-op roles/assignments untouched. Verify afterward:

```bash
az role definition list --custom-role-only true --subscription "$SUB" \
  --query '[].{id:id,name:name,roleName:roleName,roleType:roleType,permissions:permissions,scopes:assignableScopes}'
az role assignment list --all --subscription "$SUB" \
  --query '[].{id:id,principalId:principalId,roleDefinitionId:roleDefinitionId,scope:scope}'
node scripts/deployment/route-deployment.mjs preflight
node scripts/deployment/route-deployment.mjs preflight-provisioning
```

## 3. Provisioning approval restriction

`azure-provisioning` has exact-`main` custom branch policy and required
reviewer `peterjokumsen`, but `prevent_self_review=true` with a sole reviewer
blocks an owner-dispatched run from self-approval. Recommended: keep
`prevent_self_review=true`, add a second trusted reviewer, and verify
admin-bypass/self-review policy manually in Settings → Environments (not
exposed by the API):

```bash
set -euo pipefail
REPO=peterjokumsen/peterjokumsen-nx-workspace
SECOND_LOGIN='<second-trusted-github-login>'
SECOND_ID=$(gh api "users/$SECOND_LOGIN" --jq .id)
REVIEWERS=$(jq -n --argjson owner 7055026 --argjson second "$SECOND_ID" \
  '[{type:"User",id:$owner},{type:"User",id:$second}] | unique_by(.id)')
gh api -X PUT -H 'Accept: application/vnd.github+json' \
  "repos/$REPO/environments/azure-provisioning" --input - <<JSON
{"wait_timer":0,"prevent_self_review":true,"reviewers":$REVIEWERS,
 "deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
JSON
```

If the owner explicitly chooses a sole-owner exception, document that policy
decision and set the same payload with `"prevent_self_review":false` while
retaining the required reviewer and exact-`main` branch policy. Do not remove
the reviewer requirement or branch policy.

## 4. Shared plan integrity key verification

`INFRASTRUCTURE_PLAN_INTEGRITY_KEY` exists in both `azure-what-if` and
`azure-provisioning` environment secret stores (verified by secret-name
metadata only; timestamps `2026-12-30T08:34:31Z`/`08:34:32Z`). GitHub secrets
are write-only; no API can read back values. Do not print, commit or rotate
the key to verify it.

Safe no-mutation verification after the approval reviewer is configured:

1. Have the owner obtain a trusted-main infrastructure plan that is
   `verified-no-op` (no changes/drift, no destructive operations).
2. Dispatch the existing protected `provision-infrastructure.yml` for that
   plan and approve it in `azure-provisioning`. The post-approval plan
   validation uses the provisioning environment key to verify the HMAC plan
   fingerprint/integrity before any Azure login or mutation. If the keys
   differ, it fails closed before Azure; if they match and the plan is a
   verified no-op, provisioning takes no Azure action.
3. Retain the redacted run evidence. Never re-set/rotate secrets merely to
   test matching; if rotation is later required, update both environments from
   the same locally generated high-entropy value without logging it.

## 5. Legacy credential removal — only after successful cutover

Do not run these commands until the controlled live acceptance in
[live-acceptance.md](live-acceptance.md) passes, the new environment-scoped
workflow has been validated, and the owner gives explicit authorization.
Keep all current production credentials until that point.

```bash
set -euo pipefail
[ "${CONFIRM_LEGACY_REMOVAL:-}" = "yes-authorized" ] || {
  echo 'Set CONFIRM_LEGACY_REMOVAL=yes-authorized only after cutover acceptance.' >&2
  exit 1
}
REPO=peterjokumsen/peterjokumsen-nx-workspace

# Remove legacy repository-level Azure fallback secrets (idempotent)
for secret in AZURE_CLIENT_ID AZURE_TENANT_ID AZURE_SUBSCRIPTION_ID; do
  if gh secret list --repo "$REPO" --json name --jq '.[].name' | grep -qx "$secret"; then
    gh secret delete "$secret" --repo "$REPO"
  fi
done

# Remove legacy Family Quest environment secret names only after confirming
# FAMILY_QUEST_PRODUCTION_AZURE_* remains intact; never remove the new names.
for secret in FAMILY_QUEST_AZURE_CLIENT_ID FAMILY_QUEST_AZURE_TENANT_ID FAMILY_QUEST_AZURE_SUBSCRIPTION_ID; do
  if gh secret list --repo "$REPO" --env family-quest-production --json name --jq '.[].name' | grep -qx "$secret"; then
    gh secret delete "$secret" --repo "$REPO" --env family-quest-production
  fi
done

# Optional legacy Family Quest Contributor assignment cleanup (owner review;
# do not remove the new family-quest-production-deployer production role).
# Guarded by immutable app/principal IDs, exact legacy scope and the built-in
# Contributor role GUID; refuse ambiguous/duplicate legacy identity state.
SUB=$(az group show --name blog-swa-rg --query id -o tsv | cut -d/ -f3)
FQ_LEGACY_APP_ID=$(az ad app list --display-name family-quest-production-deploy --query '[].appId' -o tsv)
FQ_LEGACY_APP_COUNT=$(printf '%s\n' "$FQ_LEGACY_APP_ID" | grep -c . || true)
if [ "$FQ_LEGACY_APP_COUNT" -gt 1 ]; then
  echo 'Refusing ambiguous legacy Family Quest app registration state.' >&2
  exit 1
fi
if [ "$FQ_LEGACY_APP_COUNT" -eq 1 ]; then
  FQ_LEGACY_SP_ID=$(az ad sp list --filter "appId eq '$FQ_LEGACY_APP_ID'" --query '[].id' -o tsv)
  FQ_LEGACY_SP_COUNT=$(printf '%s\n' "$FQ_LEGACY_SP_ID" | grep -c . || true)
  [ "$FQ_LEGACY_SP_COUNT" -eq 1 ] || {
    echo 'Refusing ambiguous legacy Family Quest service principal state.' >&2
    exit 1
  }
  FQ_SCOPE="/subscriptions/$SUB/resourceGroups/family-quest-swa-rg"
  CONTRIBUTOR_ROLE_ID="/subscriptions/$SUB/providers/Microsoft.Authorization/roleDefinitions/b24988ac-6180-42a0-ab88-20f7382dd24c"
  for assignment in $(az role assignment list --all --subscription "$SUB" \
    --query "[?principalId=='$FQ_LEGACY_SP_ID' && scope=='$FQ_SCOPE' && roleDefinitionId=='$CONTRIBUTOR_ROLE_ID'].id" \
    -o tsv); do
    [ -n "$assignment" ] && az role assignment delete --ids "$assignment"
  done
fi
unset CONFIRM_LEGACY_REMOVAL
```

Do not delete SWAs, resource groups, DNS records or existing valid previews;
do not set `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED` or change Family Quest
authorization as part of cleanup.
