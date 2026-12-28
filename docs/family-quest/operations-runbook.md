# Family Quest operational runbook (#258, #314)

## Secure setup

- Store `GOOGLE_SERVICE_ACCOUNT_JSON` only in backend configuration (SWA app
  settings / local backend-only files; never committed, never in Angular or
  browser configuration).
- Set `GOOGLE_SERVICE_ACCOUNT_ENV` to `staging` or `production` matching the
  account.
- Default repository mode remains `mock` for development and CI. No ordinary
  local test or CI command needs credentials or network access.
- Canonical family content is owned by ChatGPT in Google Sheets/Drive. The
  application reads canonical tabs and submits changes only to `Requests`;
  live application writes are not activated by this repository work.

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
  email/project and allowed staging resource targets. Keep this trusted policy
  separate from `.env.local` so a caller-controlled environment label or edited
  local setting cannot silently point at production resources.

The prompts do not ask for key contents, and values are not written to the
repository, browser configuration, command arguments or logs.

### Manual alternative

Copy the committed placeholder `.env.local.example` to `.env.local`, replace
the placeholders (including the absolute key path outside the worktree), and
`chmod 600 .env.local`. Create
`~/.config/family-quest/staging-trust.json` using the placeholder-only shape in
[`staging-trust.example.json`](staging-trust.example.json): `environment:
"staging"`, `serviceAccountEmail`, `projectId`, and allowlisted `spreadsheetIds`,
`schemaAssetFileIds`, `schemaAssetFolderIds`, and `assetsFolderIds`. Do not
paste credential JSON into either file.

Validate the offline configuration and trust binding without contacting Google:

```sh
pnpm family-quest:check:staging
```

The check verifies the gitignored config file, staging-only repository/env
values, key path outside the worktree, restricted key permissions, malformed or
wrong-type key detection, private-key parse/signability, trusted policy
identity/resource allowlists and absence of production or inline credential
configuration. It cannot detect a revoked/invalid key, missing Google API
enablement or remote permission changes offline; those are only observed when
a live staging request is attempted after separate owner authorization.

### Start and stop

```sh
pnpm family-quest:dev:staging
```

This single command builds/starts the local backend through the Nx target and
starts the Angular dev server bound to `http://127.0.0.1:4200` with `/api`
proxied same-origin to the loopback backend at `http://127.0.0.1:3333`. Stop
both processes together with `Ctrl+C` (or `SIGTERM`); the launcher also stops
the other service if either process exits unexpectedly.

Runtime characteristics:

- **Loopback-only:** Angular binds `127.0.0.1`; the backend listens on
  `127.0.0.1` and rejects non-loopback socket peers.
- **Non-cacheable:** backend responses use `Cache-Control: no-store`, browser
  fetches use `cache: 'no-store'`, the local build has no service worker, and
  the dev server revalidates the dev shell (`no-cache`). Angular receives only
  authorized API responses, never Google credentials.
- **Explicit staging only:** local config requires
  `FAMILY_QUEST_REPOSITORY=google-staging` and
  `GOOGLE_SERVICE_ACCOUNT_ENV=staging`; production, mock or inline-key
  configurations fail closed with no silent mock/production fallback.
- **Server-side local identity simulation:** the backend injects the configured
  simulated staging member principal only for loopback requests (overwriting
  any browser-supplied principal) and still runs the existing
  invitation/member authorization contract. It is unavailable to deployed
  builds.
- **Read-only local backend:** the backend reuses
  `GoogleSheetsHttpTransport` / `GoogleDriveHttpTransport` with
  `spreadsheets.readonly` / `drive.readonly` scopes, the canonical v3 runtime
  schema/digest/asset verifier and the verified read repository. Request
  submission and invitation writes fail closed (`writeEnabled: false`); no
  mutation journal or write serializer is present. Canonical content tabs are
  read-only everywhere in the application; all content changes are submitted
  through `Requests` when live writes are separately authorized.
- **No migration:** if the staging workbook is the legacy 17-tab layout or
  otherwise incompatible with canonical schema v3, startup fails closed with a
  generic redacted message; no schema initialization, migration or data
  fabrication is attempted. Reconciliation is performed by ChatGPT using
  [`schema-reconciliation.md`](schema-reconciliation.md).

Both environment workbooks and environment-local Drive `schema.json` mirrors
must match the reviewed canonical schema v3 bytes and digest. Staging was
previously reconciled to the initial v3 digest; the production-compatibility
revision changes the canonical contract bytes/digest and requires coordinated
mirror/Meta updates for both environments per
[`schema-reconciliation.md`](schema-reconciliation.md). Until those updates
are applied, runtime verification fails closed at startup. Offline tests use
synthetic credentials/transports and are **not** live Google acceptance
evidence.

After separate owner authorization and a compatible staging workbook, the
owner can opt into staging-only smoke tests by running
`pnpm family-quest:check:staging`, starting `pnpm family-quest:dev:staging`,
and confirming authorized reads plus fail-closed write behavior. Do not run
these live steps in CI, ordinary tests, or against production.

## Troubleshooting

| Symptom                                                                                                                 | Action                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Staging local configuration file is missing or unreadable`                                                             | Copy `.env.local.example` to `.env.local` or run `pnpm family-quest:setup:staging` in the workspace root.                                                                                                                   |
| `Inline service account credentials are not allowed`                                                                    | Remove `GOOGLE_SERVICE_ACCOUNT_JSON` from `.env.local`; keep the JSON key in a file outside the worktree and set `GOOGLE_SERVICE_ACCOUNT_JSON_PATH`.                                                                        |
| `Staging service account key file permissions must be 0600 or stricter`                                                 | Run `chmod 600 <key-path>` on the external staging key file.                                                                                                                                                                |
| `... outside the workspace`                                                                                             | Move the key/trusted policy outside the repository worktree and update the referenced path.                                                                                                                                 |
| `... does not match the trusted staging policy`                                                                         | Verify the key is the staging service account and that `~/.config/family-quest/staging-trust.json` allowlists the staging spreadsheet/schema/assets IDs.                                                                    |
| `FAMILY_QUEST_REPOSITORY` / `GOOGLE_SERVICE_ACCOUNT_ENV` error                                                          | Use only `FAMILY_QUEST_REPOSITORY=google-staging` and `GOOGLE_SERVICE_ACCOUNT_ENV=staging`; production is rejected locally.                                                                                                 |
| `... failed startup verification at the environment-local Drive schema.json mirror`                                     | Check configured staging schema file/folder IDs, Drive viewer permission and exact canonical schema bytes (`schema.json` digest).                                                                                           |
| `... failed startup verification at spreadsheet metadata`                                                               | Check the configured staging spreadsheet ID, sharing/read permission and Google Sheets API enablement.                                                                                                                      |
| `... failed startup verification: the staging spreadsheet is incompatible with the canonical schema version 3 contract` | Follow [`schema-reconciliation.md`](schema-reconciliation.md) with owner approval; do not add Meta or headers just to silence startup. Safe detected layout details may include missing tabs/header issue sheet names only. |
| `... failed startup verification for enabled Drive assets`                                                              | Check enabled asset metadata, private assets folder membership, file name/type and SHA-256 integrity.                                                                                                                       |
| `... failed startup verification while reading Google resources`                                                        | Check staging credential validity/revocation, API enablement/network access and configured targets. Offline checks cannot detect invalid/revoked keys or effective remote permissions.                                      |
| `Staging local backend port is already in use`                                                                          | Stop any existing process using `127.0.0.1:3333`, then retry.                                                                                                                                                               |
| `backend/frontend process exited before readiness`                                                                      | Read the redacted output above the launcher message; the launcher terminates the other process group on failure.                                                                                                            |
| Browser requests return `401`/`403`                                                                                     | Ensure `FAMILY_QUEST_LOCAL_IDENTITY_*` matches an active staging member; authorization and invitation protections still apply.                                                                                              |
| Browser requests return generic HTTP `500`                                                                              | Live provider/runtime failure; check staging credentials, API enablement and schema compatibility. Details are intentionally redacted.                                                                                      |

## Manual request processing (MVP)

ChatGPT manually processes pending `Requests` in order on owner-authorized
schedules; no automated worker, paid API or live app write is required. Follow
the exact validation/apply/readback/status procedure in
[`schema-reconciliation.md`](schema-reconciliation.md#manual-request-processing-procedure-for-chatgpt).
Processing records the actual processor/time separately from requester/time,
never applies completed/failed rows twice, and fails stale/unsupported requests
with a safe error summary. Do not mark a request completed until canonical
readback verifies the change.

## Credential rotation

1. Generate a new key in Google Cloud (owner action only).
2. Update the backend setting (or local key file path outside the worktree).
3. Restart/redeploy; verify the generic 500 no longer occurs.
4. Revoke the old key.

If a key may have been exposed, stop local processes, revoke/rotate the key,
remove any accidental local artifact and follow the incident checks in
`AGENTS.md`/repository secret scanning.

## Backup and recovery

- Canonical workbooks are maintained in Google Sheets/Drive by ChatGPT; use
  Sheets version history and private Drive copies before any authorized
  reconciliation. The repository intentionally ships no live backup/migration
  writer.
- Restore from the private pre-change backup if reconciliation validation or
  readback fails; never delete unrelated tabs or rewrite historical content to
  force validation.

## Azure

- Provision staging and production as separate SWA Free resources via
  `main.bicep` with distinct `appName` (`family-quest-staging`, `family-quest`).
- Separate provisioning from deployment; app settings are configured manually
  and preserved across redeployments.

## Live deployment status (2026-12-27, unchanged)

- Production: <https://family-quest.peterjokumsen.com> (custom domain Ready);
  resource group `family-quest-swa-rg`, SWA `family-quest-static-web-app`.
- Staging: <https://gentle-stone-051566003.6.azurestaticapps.net> (default
  hostname); resource group `family-quest-staging-swa-rg`.
- Fractional quota: `dailyQuotaGb=0.05`, `appInsightsSamplingPercentage=50`.
- Protected environment `family-quest-production` with required reviewer and
  `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED=true`.
- Real API not yet deployed (0 API bytes). Application request writes remain
  disabled; canonical schema reconciliation and supported identity/Google
  integration remain pending owner/ChatGPT actions.
