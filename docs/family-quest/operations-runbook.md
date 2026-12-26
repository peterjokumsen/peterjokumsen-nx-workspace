# Family Quest operational runbook (#258)

## Secure setup

- Store `GOOGLE_SERVICE_ACCOUNT_JSON` only in backend configuration (SWA app settings / local `.env`, never committed).
- Set `GOOGLE_SERVICE_ACCOUNT_ENV` to `staging` or `production` matching the account.
- Default repository mode remains `mock` for development and CI.

## Staging-only local integration

- Set `FAMILY_QUEST_REPOSITORY=google-staging` with valid staging credentials.
- Never use production credentials locally.

## Credential rotation

1. Generate new key in Google Cloud.
2. Update backend setting.
3. Redeploy; verify generic 500 no longer occurs.
4. Revoke old key.

## Backup and recovery

- Use Sheets revision history and `family-quest-sheets` backup helpers.
- Restore from backup transport before re-running migrations.

## Azure

- Provision staging and production as separate SWA Free resources via `main.bicep` with distinct `appName` (`family-quest-staging`, `family-quest`).
- Separate provisioning from deployment; app settings are configured manually and preserved across redeployments.
