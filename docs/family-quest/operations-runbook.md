# Family Quest operational runbook (#258, #314)

## Secure setup

- Store `GOOGLE_SERVICE_ACCOUNT_JSON` only in backend configuration (SWA app
  settings / local backend-only files; never committed, never in Angular or
  browser configuration).
- Set `GOOGLE_SERVICE_ACCOUNT_ENV` to `staging` or `production` matching the
  account.
- Default repository mode remains `mock` for development and CI. No ordinary
  local test or CI command needs credentials or network access.

## One-time local staging setup (#314)

This is an explicit staging-only local workflow. It never accepts production
credentials or production targets. Keep the existing staging JSON key outside
the worktree, for example at
`~/.config/family-quest/staging-service-account.json`, with restricted
permissions:

```sh
chmod 600 ~/.config/family-quest/staging-service-account.json
```

### Guided setup

```sh
pnpm family-quest:setup:staging
```

The helper prompts for the key path, staging spreadsheet ID, staging
environment-local `schema.json` Drive file/folder IDs, optional private assets
folder ID, and the local-only simulated identity. It writes:

- `.env.local` in the workspace root (explicitly gitignored, mode `0600`,
  backend-only). It references the key path and contains no key material.
- `~/.config/family-quest/staging-trust.json` (outside the worktree, mode
  `0600`), the trusted staging allowlist pinning the staging service-account
  email/project and the allowed staging resource targets. Keep this trusted
  policy separate from `.env.local` so a caller-controlled environment label
  or edited local setting cannot silently point at production resources.

The prompts do not ask for key contents, and values are not written to the
repository, browser configuration, command arguments or logs.

### Manual alternative

Copy the committed placeholder `.env.local.example` to `.env.local`, replace
the placeholders (including the absolute key path outside the worktree), and
`chmod 600 .env.local`. Create
`~/.config/family-quest/staging-trust.json` using the placeholder-only shape
in [`staging-trust.example.json`](staging-trust.example.json): `environment:
"staging"`, `serviceAccountEmail`, `projectId`, and the allowlisted
`spreadsheetIds`, `schemaAssetFileIds`, `schemaAssetFolderIds` and
`assetsFolderIds`. Do not paste credential JSON into either file.

Validate the offline configuration and trust binding without contacting
Google:

```sh
pnpm family-quest:check:staging
```

The check verifies the gitignored config file, staging-only repository/env
values, key path outside the worktree, restricted key permissions, malformed
or wrong-type key detection, private-key parse/signability, trusted policy
identity/resource allowlists and absence of production or inline credential
configuration. It cannot detect a revoked/invalid key, missing Google API
enablement, or remote permission changes offline; those are only observed when
a live staging request is attempted after separate owner authorization.

### Start and stop

```sh
pnpm family-quest:dev:staging
```

This single command builds/starts the local backend through the Nx target and
starts the Angular dev server bound to `http://127.0.0.1:4200` with `/api`
proxied same-origin to the loopback backend at `http://127.0.0.1:3333`. The
terminal prints the usable localhost URL when both services are ready. Stop
both processes together with `Ctrl+C` (or `SIGTERM`); the launcher also stops
the other service if either process exits unexpectedly.

Characteristics and guardrails:

- **Loopback-only:** Angular binds `127.0.0.1`; the backend listens on
  `127.0.0.1` and rejects non-loopback socket peers.
- **Non-cacheable:** backend responses use `Cache-Control: no-store`,
  browser fetches use `cache: 'no-store'`, the local build has no service
  worker, and the dev server revalidates the dev shell (`no-cache`). Angular
  receives only authorized API responses, never Google credentials.
- **Explicit staging only:** local config requires
  `FAMILY_QUEST_REPOSITORY=google-staging` and
  `GOOGLE_SERVICE_ACCOUNT_ENV=staging`; production, mock or inline-key
  configurations fail closed with no silent mock/production fallback.
- **Server-side local identity simulation:** the backend injects the
  configured simulated staging member principal only for loopback requests
  (overwriting any browser-supplied principal) and still runs the existing
  invitation/member authorization contract. It is unavailable to deployed
  builds.
- **Real read adapters, mutations disabled:** the backend reuses the real
  `GoogleSheetsHttpTransport` / `GoogleDriveHttpTransport` with
  `spreadsheets.readonly` / `drive.readonly` scopes, the existing runtime
  schema/digest/asset verifier and the verified v2 repository. No write
  serializer is supplied in local staging mode, so all mutation routes remain
  fail-closed.
- **No migration:** if the staging workbook is legacy 17-tab or otherwise
  incompatible with the target v2 contract, startup fails closed with a
  generic redacted message; no schema initialization, migration or
  fabrication is attempted.
- **Redacted failures:** startup errors are actionable but do not echo key
  material, private IDs, service-account email/project or provider bodies.
  Runtime configuration/provider failures return the existing generic HTTP 500
  `internal-error` response with no credential details.

## Staging-only live acceptance boundary

Existing staging resources were seeded with a legacy 17-tab layout that does
not match the v2 runtime contract. Until the owner separately authorizes and
completes staging reconciliation/migration (and the required staging-only live
credential/permission verification under #248/#258), `pnpm
family-quest:dev:staging` is expected to fail closed at startup verification.
Offline tests cover configuration, launcher, routing, authorization,
read-only gates, provider selection and redaction with synthetic credentials
and fake transports; they are **not** live Google acceptance evidence.

After separate owner authorization and a compatible staging workbook, the
owner can opt into staging-only smoke tests by:

1. Running `pnpm family-quest:check:staging`.
2. Starting `pnpm family-quest:dev:staging` with the real staging key.
3. Confirming startup succeeds and `http://127.0.0.1:4200/api/quests` returns
   authorized staging data through the browser/proxy (and that a mutation
   request is denied while writes are disabled).

Do not run these live steps in CI, ordinary tests, or against production.

## Troubleshooting

| Symptom                                                                                                       | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Staging local configuration file is missing or unreadable`                                                   | Copy `.env.local.example` to `.env.local` or run `pnpm family-quest:setup:staging` in the workspace root.                                                                                                                                                                                                                                                                                                                                                            |
| `Inline service account credentials are not allowed`                                                          | Remove `GOOGLE_SERVICE_ACCOUNT_JSON` from `.env.local`; keep the JSON key in a file outside the worktree and set `GOOGLE_SERVICE_ACCOUNT_JSON_PATH`.                                                                                                                                                                                                                                                                                                                 |
| `Staging service account key file permissions must be 0600 or stricter`                                       | Run `chmod 600 <key-path>` on the external staging key file.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `... outside the workspace`                                                                                   | Move the key/trusted policy outside the repository worktree and update the referenced path.                                                                                                                                                                                                                                                                                                                                                                          |
| `... does not match the trusted staging policy`                                                               | Verify the key is the staging service account and that `~/.config/family-quest/staging-trust.json` allowlists the staging spreadsheet/schema/assets IDs.                                                                                                                                                                                                                                                                                                             |
| `FAMILY_QUEST_REPOSITORY` / `GOOGLE_SERVICE_ACCOUNT_ENV` error                                                | Use only `FAMILY_QUEST_REPOSITORY=google-staging` and `GOOGLE_SERVICE_ACCOUNT_ENV=staging`; production is rejected locally.                                                                                                                                                                                                                                                                                                                                          |
| `... failed startup verification at the environment-local Drive schema.json mirror`                           | Check the configured staging schema file/folder IDs, Drive viewer permission and that the Drive file bytes exactly match the canonical `schema.json` digest.                                                                                                                                                                                                                                                                                                         |
| `... failed startup verification at spreadsheet metadata`                                                     | Check the configured staging spreadsheet ID, sharing/read permission and Google Sheets API enablement.                                                                                                                                                                                                                                                                                                                                                               |
| `... failed startup verification: the staging spreadsheet is incompatible with the target v2 schema contract` | The staging workbook is not target-v2 compatible (commonly the legacy 17-tab layout or missing/extra tabs, headers, Meta values, rows or relationships). Startup also appends a safe detected layout summary (for example `Detected spreadsheet layout: legacy-live-17-tab. Meta issues: missing.`) without listing row values or private IDs. No migration/data change was attempted; staging reconciliation requires separate owner authorization under #248/#258. |
| `... failed startup verification for enabled Drive assets`                                                    | Check enabled asset metadata, private assets folder membership, byte size and SHA-256 digest.                                                                                                                                                                                                                                                                                                                                                                        |
| `... failed startup verification while reading Google resources`                                              | Check staging credential validity/revocation, API enablement/network access and configured targets. Offline checks cannot detect invalid/revoked keys or effective remote permissions.                                                                                                                                                                                                                                                                               |
| `Staging local backend port is already in use`                                                                | Stop any existing process using `127.0.0.1:3333`, then retry.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `backend/frontend process exited before readiness`                                                            | Read the redacted process output above the launcher message; the launcher terminates the other process group on failure.                                                                                                                                                                                                                                                                                                                                             |
| Browser requests return 401/403                                                                               | The configured `FAMILY_QUEST_LOCAL_IDENTITY_*` must match an active staging member of the intended role; authorization and invitation protections still apply.                                                                                                                                                                                                                                                                                                       |
| Browser requests return generic HTTP 500                                                                      | Live provider/runtime failure. Check staging credentials, network/API enablement and schema compatibility; details are intentionally redacted.                                                                                                                                                                                                                                                                                                                       |

## Credential rotation

1. Generate a new key in Google Cloud (owner action only).
2. Update the backend setting (or local key file path outside the worktree).
3. Restart/redeploy; verify the generic 500 no longer occurs.
4. Revoke the old key.

If a key may have been exposed, stop local processes, revoke/rotate the key,
remove any accidental local artifact and follow the incident checks in
`AGENTS.md`/repository secret scanning.

## Backup and recovery

- Use Sheets revision history and `family-quest-sheets` backup helpers.
- Restore from backup transport before re-running explicitly authorized
  migrations.

## Azure

- Provision staging and production as separate SWA Free resources via
  `main.bicep` with distinct `appName` (`family-quest-staging`, `family-quest`).
- Separate provisioning from deployment; app settings are configured manually
  and preserved across redeployments.

## Live deployment status (2026-12-27)

- Production: <https://family-quest.peterjokumsen.com> (custom domain Ready);
  resource group `family-quest-swa-rg`, SWA `family-quest-static-web-app`.
- Staging: <https://gentle-stone-051566003.6.azurestaticapps.net> (default
  hostname); resource group `family-quest-staging-swa-rg`.
- Fractional quota: `dailyQuotaGb=0.05`, `appInsightsSamplingPercentage=50`.
- Protected environment `family-quest-production` with required reviewer;
  `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED=true`.
- Real API not yet deployed (0 API bytes); Google Sheets + identity integration
  remains in progress under #248/#249/#314.
