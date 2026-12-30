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
`node scripts/deployment/identities.mjs matrix`. Current live drift found by
the audit:

- The canonical preview/cleanup action set previously included the unsupported
  `Microsoft.Web/staticSites/builds/operationResults/read`; the provider only
  supports `Microsoft.Web/staticSites/builds/read` and
  `Microsoft.Web/staticSites/builds/delete`. The canonical matrix/script now
  uses only supported actions.
- `PJ Nx Infra what-if 2b50374b v1` and `PJ Nx Infra provisioning 2b50374b v1`
  use wildcard `*/read` instead of the explicit canonical read action lists.
- `nx-azure-provisioning` has no separately authorized provider roles on the
  three public app resource groups or `peterjokumsen-dns-rg`.
- Other 12-identity federation, scope, cross-app isolation and cleanup
  no-`listSecrets` checks already pass.

Preview the credential-free plan first:

```bash
SUB=$(az group show --name blog-swa-rg --query id -o tsv | cut -d/ -f3)
TENANT=$(az account show --subscription "$SUB" --query tenantId -o tsv)
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT"
```

Review exact proposed role actions, immutable role/identity IDs and existing
assignments before approval with the read-only live reconciliation mode. This
performs Azure read calls only: it validates that the active subscription and
tenant match `--subscription` and `--tenant`, rejects duplicate role
definitions or identities, rejects collisions with unrelated roles, and lists
the existing assignments that a role definition update would affect (including
existing deployment identities; Family Quest assignments fail closed):

```bash
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" --live
# Add --authorize-provider-permissions only after separate owner approval of
# target-RG provider writes (Family Quest remains excluded):
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" \
  --authorize-provider-permissions --live
```

Apply only after owner review of the live reconciliation output; add
`--authorize-provider-permissions` only if the owner separately authorizes
those target-RG provider write roles (Family Quest is excluded and remains
live-disabled):

```bash
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" --apply
# Provider roles are a separately reviewed owner gate:
pnpm run deployment:reconcile-rbac \
  --subscription "$SUB" --tenant "$TENANT" \
  --authorize-provider-permissions --apply
```

The script validates the complete live plan and target tenant/subscription
before any mutation. It is idempotent: it only updates drifted managed custom
role definitions by immutable role ID, creates missing managed roles, and
creates missing assignments for `nx-azure-provisioning` using the resolved
immutable role definition ID. Unrelated roles, existing deployment identity
assignments and Family Quest are never modified or deleted. No-op roles and
assignments are left untouched. Verify afterward:

```bash
az role definition list --custom-role --subscription "$SUB" \
  --query '[].{id:id,name:name,roleName:roleName,actions:permissions[0].actions,scopes:assignableScopes}'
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
SUB=$(az group show --name blog-swa-rg --query id -o tsv | cut -d/ -f3)
FQ_LEGACY_APP_ID=$(az ad app list --display-name family-quest-production-deploy --query '[0].appId' -o tsv)
if [ -n "$FQ_LEGACY_APP_ID" ]; then
  FQ_LEGACY_SP_ID=$(az ad sp list --filter "appId eq '$FQ_LEGACY_APP_ID'" --query '[0].id' -o tsv)
  for assignment in $(az role assignment list --assignee "$FQ_LEGACY_SP_ID" \
    --role Contributor --scope "/subscriptions/$SUB/resourceGroups/family-quest-swa-rg" \
    --query '[].id' -o tsv); do
    [ -n "$assignment" ] && az role assignment delete --ids "$assignment"
  done
fi
unset CONFIRM_LEGACY_REMOVAL
```

Do not delete SWAs, resource groups, DNS records or existing valid previews;
do not set `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED` or change Family Quest
authorization as part of cleanup.
