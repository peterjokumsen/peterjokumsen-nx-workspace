# Local SonarCloud preflight and isolated analysis

`pnpm sonar:local` is a thin repository wrapper around the standalone
`sonar-local` CLI released by `ci-reporting` at the exact tag
[`v0.7.0`](https://github.com/peterjokumsen/ci-reporting/releases/tag/v0.7.0)
(commit `c2014d80f5bc549ba07cd660356cb2de6ef3c029`). The wrapper preserves the
CLI's arguments, stdout JSON, stderr diagnostics and numeric exit code. All
scanner/runtime pinning, tool cache, coverage validation, snapshot/provenance,
SonarCloud API capability checks, isolated target handling, task polling,
quality gate and paginated findings logic lives in the released shared binary;
this repository does not carry a custom scanner, API client or tool installer.
Results are always **advisory**: existing required checks (`Repository checks 🔎`,
`Nx project checks 🧪`) and exact-head CI/Sonar checks remain authoritative.

## Released pin and verification

The pin is tracked in
[`config/sonar-local-release.json`](../config/sonar-local-release.json). The
wrapper rejects floating refs, wrong versions, wrong asset names and checksum
mismatches; cached binaries are checksum- and version-verified on every run.

| Asset                              | Archive SHA-256                                                    |
| ---------------------------------- | ------------------------------------------------------------------ |
| `sonar-local-v0.7.0-linux-amd64`   | `23124c57f95a35481383629581b7bc206b70e9727e1ec24151bfa2bd515c1fe8` |
| `sonar-local-v0.7.0-linux-arm64`   | `97bf9e67d978b6ada3ebefd97ec0fac41b1721fcc6b88a322896fe54341c0d52` |
| `sonar-local-v0.7.0-darwin-amd64`  | `c888d1705acfbff2cadd953c701f8190f0a2bd032c8253bc4c315ab9e42a97be` |
| `sonar-local-v0.7.0-darwin-arm64`  | `376275ebfdadfa19b8e9d3a63057625afd453a12dad6696b79a7a668d8cc0351` |
| `sonar-local-v0.7.0-windows-amd64` | `f33942068cc95fe6a45c111246e77afa4e00b631c1b4373ece09c00b6c0d8416` |

The wrapper also verifies the extracted binary SHA-256 and requires
`sonar-local --version` to print exactly `sonar-local v0.7.0`. The canonical
result schema is vendored unmodified at
[`schemas/sonar-local/v1/result.schema.json`](../schemas/sonar-local/v1/result.schema.json)
with its tagged examples, fixtures and `SHA256SUMS` manifest; the schema digest
is `6eb3077a184098e0c6155ca8b6e12188e979164142269e1774a08dfa373d5294`.

The installer downloads the exact archive and `.sha256` sidecar from the same
tagged release, verifies both checksums, rejects tampered or extra archive
entries, verifies the extracted binary digest and exact version, and only then
writes the verified binary under ignored `.cache/sonar-local/v0.7.0/`.
Packaged binaries need no `ci-reporting` checkout, Go compiler or network
credential. Default preflight itself performs no download and no SonarCloud API
call:

```bash
pnpm sonar:local:install
pnpm sonar:local --version   # prints sonar-local v0.7.0
```

`SONAR_LOCAL_BIN` can point to an already-installed binary for the same exact
version; the wrapper still verifies its version. Cached binaries are rejected
if their SHA-256 or version differs from the pin.

## Prerequisites and configuration

- Git, Node.js 24+, pnpm 10 and installed workspace dependencies
  (`pnpm install --frozen-lockfile`).
- Canonical configuration: [`sonar-project.properties`](../sonar-project.properties),
  [`sonar-local.json`](../sonar-local.json) and the pinned CI scanner action in
  [`config/sonar-scanner.json`](../config/sonar-scanner.json).
- `sonar-local.json` declares the native full-scope coverage command and its
  single merged report path. Its language/format (`javascript`/`lcov`) and path
  (`coverage/sonar/lcov.info`) match `sonar.javascript.lcov.reportPaths`
  exactly; per-project LCOV files are intermediate inputs and are not declared
  twice.
- Explicit `--submit` requires a clean committed candidate, an explicit
  isolated target `local-<candidate-sha12>-<unique-run-id>` and a
  developer-supplied `SONAR_TOKEN` in the environment (never a CLI argument,
  tracked file, output or log). The pinned CLI validates plan, project,
  visibility, analysis mode and target collision immediately before upload.
- The current SonarCloud organization plan is `FREE`, which cannot isolate
  local branch analysis. Expect `blocked` (`plan-isolation-unavailable`) and
  use IDE Connected Mode as the fallback. Automatic analysis remains active
  and the CI scanner job remains disabled until owner cutover.

## Usage

Default invocation is read-only preflight. The shared CLI validates the clean
committed candidate, proposes a unique isolated target, runs fresh full-scope
coverage through `sonar-local.json`, validates the declared report, and
writes/prints the canonical v1 JSON result:

```bash
pnpm sonar:local
pnpm sonar:local --result dist/sonar-local/preflight.json
```

Explicit cloud submission uploads source and coverage/analysis data to
SonarCloud. Run only with explicit authorization:

```bash
SONAR_TOKEN=... pnpm sonar:local \
  --submit \
  --target local-<candidate-sha12>-<unique-run-id> \
  --result dist/sonar-local/submit.json
```

Supported flags are owned by the shared CLI: `--repo-root`, `--config`,
`--result`, `--version`, `--submit`, `--target`, `--scan-timeout`,
`--task-timeout`, `--poll-interval`, `--max-poll-attempts` and `--help`.
Offline preflight records capability as `not-evaluated` and never claims cloud
analysis.

## Coverage and scope

Coverage preparation remains repository-native in
[`scripts/sonar/prepare-coverage.mjs`](../scripts/sonar/prepare-coverage.mjs)
(shared with CI via `pnpm sonar:coverage`):

1. Discovers every Nx project with a Jest config (17 projects; `ci-contracts`
   is intentionally excluded).
2. Removes prior coverage output and runs full-scope tests without Nx cache
   reuse (`nx run-many --target=test --configuration=ci --skip-nx-cache`).
3. Verifies each `coverage/<project-root>/lcov.info` exists, is fresh for this
   run, is non-empty and contains valid LCOV source/line/end records.
4. Rewrites project-relative `SF:` paths to repository-relative paths, verifies
   every source path is a regular file inside the workspace, and merges them
   into `coverage/sonar/lcov.info`.
5. Writes `coverage/sonar/coverage-summary.json` with report status, byte size
   and SHA-256 digests; missing, stale, empty, invalid, unsafe or partial
   coverage fails closed.

Affected-only coverage from `Unit checks & coverage 🧪` is never treated as
full-scope parity. Coverage subprocesses receive a sanitized environment from
the shared CLI without credential-like variables.

## Result contract and validation

The canonical released contract is
[`schemas/sonar-local/v1/result.schema.json`](../schemas/sonar-local/v1/result.schema.json)
(`schemaVersion: 1`, `contract: "sonar-local-result"`, `advisory: true`) with
the exact tagged examples, conformance fixtures and `SHA256SUMS`. There is no
v2 or legacy parser.

| Exit | Status        | Meaning                                                                                                         |
| ---- | ------------- | --------------------------------------------------------------------------------------------------------------- |
| 0    | `passed`      | Preflight ready, or submitted analysis passed the quality gate with no actionable findings.                     |
| 1    | `invalid`     | Invalid CLI arguments, configuration, contract or scanner argument construction.                                |
| 2    | `blocked`     | Dirty candidate, missing/rejected auth, invalid/colliding target, wrong host/project or plan without isolation. |
| 3    | `unavailable` | Missing/invalid/stale/partial coverage, tool/scanner/API/timeout failure, failed task or stale/racing evidence. |
| 4    | `gate-failed` | Exact-analysis quality gate failed/warning (not `OK`); findings may also be present.                            |
| 5    | `findings`    | Quality gate passed but actionable analyzer findings were returned for the target.                              |

Failure precedence is `invalid` > `blocked` > `unavailable` > `gate-failed` >
`findings` > `passed`. Offline preflight `passed` means `preflight-ready` only:
`task` is null, `gate` and `findings` are `not-evaluated`, and capability is
`not-evaluated`. Validate results with the released
`agent-skills sonar-scan/v1.0.1` evaluator (vendored test copy at
`scripts/sonar/fixtures/sonar-scan-v1.0.1/sonar_result.py`, digest
`1f7d58cccf163fc15c4e8118faaffb9a96b2ca8fd101c0f69b7c1e3d5281087f`):

```bash
python3 scripts/sonar/fixtures/sonar-scan-v1.0.1/sonar_result.py \
  --repo-root . \
  --result dist/sonar-local/preflight.json \
  --runner-exit-code "$?"
```

Repository tests cover pin/tamper rejection, exact stdout/stderr/exit
forwarding, canonical `SHA256SUMS`, consumer fixtures, multiple same-language
reports, duplicate report paths/findings, malformed enums, incomplete coverage,
and blocked/unavailable/racing evidence.

## Isolation, safety and limitations

- The shared CLI owns snapshot/provenance revalidation, target collision
  locking, API redirect/host controls, credential redaction and bounded
  timeouts/retries. Default preflight is read-only; only explicit `--submit`
  uploads source/coverage data.
- The CLI never fabricates a PR or SCM revision and validates capability and
  analysis mode immediately before upload. It never creates projects, changes
  settings or plans, deletes branches/analyses or changes authentication.
- Local analysis is advisory and does not establish PR parity (no PR
  decoration; new-code/reference/coverage semantics may differ). Always verify
  authoritative exact-head CI and SonarCloud checks after publishing.
- When branch isolation is unavailable, use SonarQube for IDE Connected Mode
  (the workspace recommends `SonarSource.sonarqube` in
  `.vscode/extensions.json`): install the extension, bind to the configured
  organization/project with a token stored in the IDE secret store, and analyze
  changed files locally. Never commit tokens or IDE connection files.

## Developer and agent remediation loop

1. Install the pinned CLI once (`pnpm sonar:local:install`), then run
   `pnpm sonar:local` before publishing when local preflight is available and
   authorized. It needs no live credential.
2. Read `status`, `diagnostics`, `scope`, `capability`, `gate` and `findings`.
   `blocked` requires fixing the prerequisite or using Connected Mode;
   `unavailable` requires restoring coverage/tool/API evidence;
   `findings`/`gate-failed` require fixing the reported rule/file/line items.
3. Commit fixes and re-run preflight without pushing. Only use `--submit` with
   explicit authorization for a clean candidate and isolated target.
4. After publishing, verify exact-head required CI checks and SonarCloud
   results; never report an advisory local pass as authoritative evidence.
5. Keep full scans out of commit hooks; offline contract tests run with
   `pnpm run test:ci-contracts`.
