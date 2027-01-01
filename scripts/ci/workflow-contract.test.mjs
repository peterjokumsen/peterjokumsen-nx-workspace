import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getEnvironmentSecretNames } from '../deployment/identities.mjs';
import {
  CI_WORKFLOW_PATH,
  MANIFEST_ARTIFACT_NAME,
} from './affected-manifest.mjs';
import { jobBlock } from './workflow-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const ci = readFileSync(join(workspaceRoot, CI_WORKFLOW_PATH), 'utf8');
const deploy = readFileSync(
  join(workspaceRoot, '.github/workflows/deploy.yml'),
  'utf8',
);
const deployProject = readFileSync(
  join(workspaceRoot, '.github/workflows/_deploy-project.yml'),
  'utf8',
);
const infrastructureWorkflow = readFileSync(
  join(workspaceRoot, '.github/workflows/_infrastructure.yml'),
  'utf8',
);
const provisionWorkflow = readFileSync(
  join(workspaceRoot, '.github/workflows/provision-infrastructure.yml'),
  'utf8',
);
const registry = JSON.parse(
  readFileSync(join(workspaceRoot, '.github/deployment/apps.json'), 'utf8'),
);
const packageJson = JSON.parse(
  readFileSync(join(workspaceRoot, 'package.json'), 'utf8'),
);
const ciContractsProject = JSON.parse(
  readFileSync(join(workspaceRoot, 'tools', 'ci', 'project.json'), 'utf8'),
);

function parseJobPermissions(block) {
  const match = block.match(
    /^    permissions:\n((?:      [a-z-]+: [a-z]+\n)+)/m,
  );
  if (!match) {
    return {};
  }
  return Object.fromEntries(
    match[1]
      .trimEnd()
      .split('\n')
      .map((line) => line.trim().split(': ')),
  );
}

function permissionRank(level) {
  return { none: 0, read: 1, write: 2 }[level] ?? -1;
}

function parseCallerSecrets(block) {
  const match = block.match(/^    secrets:\n((?:      [A-Z0-9_]+: .*\n)+)/m);
  if (!match) {
    return {};
  }
  return Object.fromEntries(
    match[1]
      .trimEnd()
      .split('\n')
      .map((line) => line.trim().split(': ')),
  );
}

function parseWorkflowCallSecrets(workflow) {
  const match = workflow.match(
    /\n    secrets:\n((?:      [A-Z0-9_]+:\n        required: false\n)+)/,
  );
  if (!match) {
    return [];
  }
  return [...match[1].matchAll(/^      ([A-Z0-9_]+):$/gm)]
    .map((entry) => entry[1])
    .sort();
}

function expectedAppSecretNames(appConfig, operations) {
  return operations
    .flatMap((operation) =>
      Object.values(
        getEnvironmentSecretNames(appConfig.environments[operation]),
      ),
    )
    .sort();
}

test('CI preserves required check identities and exactly seven repository lint checks', () => {
  assert.match(ci, /name: 'Repository checks 🔎'/);
  assert.match(ci, /name: 'Nx project checks 🧪'/);
  assert.doesNotMatch(ci, /editorconfig/i);
  assert.doesNotMatch(packageJson.scripts['lint:repo'], /editorconfig/i);

  const lint = jobBlock(ci, 'lint');
  for (const id of [
    'markdown',
    'spell',
    'copy_paste',
    'shell',
    'actions',
    'yaml',
    'secrets',
  ]) {
    assert.match(lint, new RegExp(`id: ${id}\\n`));
    assert.match(lint, /continue-on-error: true/);
  }
  assert.equal(
    (lint.match(/continue-on-error: true/g) ?? []).length,
    7,
    'Exactly seven repository checks should be executed with independent outcomes.',
  );
  assert.match(lint, /GITHUB_STEP_SUMMARY/);
  assert.match(lint, /::error title=Repository check failed::/);
  assert.match(lint, /No secret-scan details are copied into this summary/);
  assert.match(
    ci,
    /ACTIONLINT_COMMIT: '644076a59742c2d1540ebd4686eab3c308f0e562'/,
  );
  assert.match(
    ci,
    /actions\/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5/,
  );
  assert.match(ci, /codeload\.github\.com\/[a-z]+\/actionlint\/tar\.gz/);
  assert.doesNotMatch(
    ci,
    /actionlint\/releases\/download\/v\$\{ACTIONLINT_VERSION\}/,
  );
});

test('affected discovery is fail-closed, calculated once and CI opt-in E2E is target-driven', () => {
  const prepare = jobBlock(ci, 'prepare_affected');
  const unitChecks = jobBlock(ci, 'unit_checks');
  const e2eAffected = jobBlock(ci, 'e2e_affected');
  const gate = jobBlock(ci, 'test_and_lint');
  assert.equal((ci.match(/nx show projects --affected/g) ?? []).length, 1);
  assert.match(
    prepare,
    /nx show projects --affected --base="\$BASE_SHA" --head="\$HEAD_SHA"/,
  );
  assert.doesNotMatch(ci, /2>\/dev\/null \|\| true/);
  assert.match(prepare, /nx show projects --with-target ci-e2e/);
  assert.match(e2eAffected, /max-parallel: 3/);
  assert.match(
    e2eAffected,
    /pnpm exec nx run "\$\{\{ matrix\.project \}\}:ci-e2e"/,
  );
  assert.match(e2eAffected, /name: e2e-evidence-\$\{\{ matrix\.project \}\}/);
  assert.match(e2eAffected, /if: always\(\) && !cancelled\(\)/);
  assert.match(e2eAffected, /if-no-files-found: warn/);
  assert.match(e2eAffected, /retention-days: 7/);
  assert.match(e2eAffected, /scripts\/ci\/e2e-evidence\.mjs stage/);
  assert.match(e2eAffected, /Propagate E2E outcome/);
  assert.match(gate, /needs: \[prepare_affected, unit_checks, e2e_affected\]/);
  assert.match(gate, /scripts\/ci\/e2e-evidence\.mjs gate/);
  assert.doesNotMatch(ci, /family-quest/);
  assert.doesNotMatch(ci, /bb-score/);
  assert.doesNotMatch(ci, /bullet-journal/);
  assert.match(unitChecks, /pnpm exec nx format:check/);
  assert.match(unitChecks, /--configuration=ci/);
});

test('only the family-quest project opts in to CI E2E', () => {
  const apps = ['blog', 'bb-score', 'bullet-journal', 'family-quest'];
  for (const app of apps) {
    const project = JSON.parse(
      readFileSync(join(workspaceRoot, 'apps', app, 'project.json'), 'utf8'),
    );
    const hasCiE2e = Object.hasOwn(project.targets ?? {}, 'ci-e2e');
    assert.equal(hasCiE2e, app === 'family-quest');
    if (hasCiE2e) {
      assert.match(
        project.targets['ci-e2e'].options.command,
        /google-chrome --version/,
      );
      assert.match(
        project.targets['ci-e2e'].options.command,
        /family-quest:e2e/,
      );
      assert.doesNotMatch(
        project.targets['ci-e2e'].options.command,
        /playwright install/,
      );
    }
  }
});

test('CI publishes a versioned manifest only after successful checks', () => {
  const publish = jobBlock(ci, 'publish_manifest');
  assert.match(
    publish,
    /needs: \[lint, test_and_lint, prepare_affected, build_artifacts\]/,
  );
  const condition = publish
    .split('    if: |\n')[1]
    .split('    runs-on:')[0]
    .trim()
    .replace(/\s+/g, ' ');
  assert.equal(
    condition,
    "always() && !cancelled() && needs.lint.result == 'success' && " +
      "needs.test_and_lint.result == 'success' && " +
      "needs.prepare_affected.result == 'success' && " +
      "(needs.build_artifacts.result == 'success' || " +
      "(needs.build_artifacts.result == 'skipped' && " +
      "needs.prepare_affected.outputs.deployable_candidates == '[]'))",
  );
  assert.match(publish, /scripts\/ci\/affected-manifest\.mjs create/);
  assert.match(
    publish,
    /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7/,
  );
  assert.match(publish, new RegExp(`name: ${MANIFEST_ARTIFACT_NAME}`));
  assert.match(publish, /if-no-files-found: error/);
  assert.match(publish, /GITHUB_STEP_SUMMARY/);
});

test('generic Nx CI contract target runs deployment and workflow contract suites', () => {
  assert.equal(ciContractsProject.name, 'ci-contracts');
  assert.equal(ciContractsProject.targets.test.executor, 'nx:run-commands');
  const inputs = ciContractsProject.targets.test.inputs.join(' ');
  assert.match(inputs, /scripts\/\*\*\/\*/);
  assert.match(inputs, /\.biceps\/\*\*\/\*/);
  assert.match(inputs, /\.github\/workflows\/\*\*\/\*/);
  assert.match(inputs, /apps\/\*\/project\.json/);

  const script = packageJson.scripts['test:ci-contracts'];
  assert.match(script, /scripts\/ci\/\*\.test\.mjs/);
  assert.match(script, /family-quest-deployment-gate\.test\.mjs/);
  assert.match(script, /family-quest-swa-artifact\.test\.mjs/);
  assert.match(script, /family-quest-workflow\.test\.mjs/);
});

test('CD trigger uses the exact stable CI workflow name, not a trigger pattern', () => {
  const name = ci.match(/^name: ([A-Za-z0-9 -]+)$/m)?.[1];
  assert.ok(
    name,
    'CI workflow name must not contain trigger-pattern punctuation.',
  );
  assert.ok(deploy.includes(`workflows: [${name}]`));
  assert.match(deploy, /types: \[completed\]/);
  const prepare = jobBlock(deploy, 'prepare_deployment');
  assert.match(prepare, /github.event.workflow_run.conclusion == 'success'/);
  assert.match(prepare, /head_repository.full_name == github.repository/);
  assert.match(prepare, /run-id: \$\{\{ github.event.workflow_run.id \}\}/);
  assert.match(
    deploy,
    /pull_request_target:\n    types: \[closed\]\n    branches:\n      - main/,
  );
  assert.doesNotMatch(deploy, /^  pull_request:\n/m);
  assert.doesNotMatch(deploy, /cleanup-previews/);
});

test('CD run names identify the originating CI run and cleanup event', () => {
  assert.match(deploy, /^name: CD$/m);
  assert.match(deploy, /^run-name: >-/m);
  assert.match(deploy, /github\.event\.workflow_run\.display_title/);
  assert.match(
    deploy,
    /format\('\(CI #\{0\}\)', github\.event\.workflow_run\.run_number\)/,
  );
  assert.match(deploy, /Cleanup: PR #/);
});

test('CD calls one reusable project group per registry application without matrices', () => {
  const projects = [
    ['deploy_blog', 'blog', 'Blog', 'shared', 'project_blog'],
    [
      'deploy_bb_score',
      'bb-score',
      'Baseball Score',
      'shared',
      'project_bb_score',
    ],
    [
      'deploy_bullet_journal',
      'bullet-journal',
      'Bullet Journal',
      'shared',
      'project_bullet_journal',
    ],
    [
      'deploy_family_quest',
      'family-quest',
      'Family Quest',
      'isolated',
      'project_family_quest',
    ],
  ];
  assert.doesNotMatch(deploy, /^    strategy:/m);
  assert.doesNotMatch(deploy, /matrix\./);
  for (const [jobId, app, label, profile, output] of projects) {
    const caller = jobBlock(deploy, jobId);
    assert.match(caller, new RegExp(`^    name: '${label}'$`, 'm'));
    assert.match(caller, /uses: \.\/\.github\/workflows\/_deploy-project\.yml/);
    assert.match(caller, new RegExp(`app: ${app}\n`));
    assert.match(caller, new RegExp(`label: ${label}\n`));
    assert.match(caller, new RegExp(`credential_profile: ${profile}\n`));
    assert.ok(
      caller.includes(
        `binding: \${{ needs.prepare_deployment.outputs.${output} }}`,
      ),
    );
    assert.match(
      caller,
      /needs\.prepare_deployment\.outputs\.validated == 'true'/,
    );
    assert.doesNotMatch(caller, /^    (?:runs-on|environment|steps):/m);
    assert.doesNotMatch(caller, /^\s+secrets: inherit$/m);
    const appConfig = registry.applications.find((entry) => entry.name === app);
    const operations =
      profile === 'isolated'
        ? ['production']
        : ['preview', 'cleanup', 'production'];
    for (const operation of operations) {
      const environment = appConfig.environments[operation];
      const names = getEnvironmentSecretNames(environment);
      const prefix = `${operation}_azure`;
      assert.match(
        caller,
        new RegExp(`${prefix}_client_id_secret: ${names.clientId}(?=\n)`),
      );
      assert.match(
        caller,
        new RegExp(`${prefix}_tenant_id_secret: ${names.tenantId}(?=\n)`),
      );
      assert.match(
        caller,
        new RegExp(
          `${prefix}_subscription_id_secret: ${names.subscriptionId}(?=\n)`,
        ),
      );
    }
    const expectedSecrets = expectedAppSecretNames(appConfig, operations);
    const callerSecrets = parseCallerSecrets(caller);
    assert.deepEqual(Object.keys(callerSecrets).sort(), expectedSecrets);
    for (const secretName of expectedSecrets) {
      assert.equal(
        callerSecrets[secretName],
        `\${{ secrets.${secretName} }}`,
        `CD job '${jobId}' must pass environment secret '${secretName}' by name`,
      );
    }
  }
  assert.doesNotMatch(deploy, /secrets: inherit/);
  assert.doesNotMatch(
    deploy,
    /secrets\.(?:AZURE_(?:CLIENT_ID|TENANT_ID|SUBSCRIPTION_ID)|FAMILY_QUEST_AZURE_(?:CLIENT_ID|TENANT_ID|SUBSCRIPTION_ID))\b/,
  );
  const familyQuestCaller = jobBlock(deploy, 'deploy_family_quest');
  for (const jobId of [
    'deploy_blog',
    'deploy_bb_score',
    'deploy_bullet_journal',
    'deploy_family_quest',
  ]) {
    const callerPermissions = parseJobPermissions(jobBlock(deploy, jobId));
    for (const nestedJobId of ['staging_or_pr', 'cleanup', 'production']) {
      const nestedPermissions = parseJobPermissions(
        jobBlock(deployProject, nestedJobId),
      );
      for (const [scope, required] of Object.entries(nestedPermissions)) {
        const granted = callerPermissions[scope] ?? 'none';
        assert.ok(
          permissionRank(granted) >= permissionRank(required),
          `CD job '${jobId}' must allow '${scope}: ${required}' required by nested job '${nestedJobId}'.`,
        );
      }
    }
  }
  assert.match(
    familyQuestCaller,
    /production_azure_client_id_secret: FAMILY_QUEST_PRODUCTION_AZURE_CLIENT_ID(?=\n)/,
  );
  assert.match(
    familyQuestCaller,
    /production_azure_tenant_id_secret: FAMILY_QUEST_PRODUCTION_AZURE_TENANT_ID(?=\n)/,
  );
  assert.match(
    familyQuestCaller,
    /production_azure_subscription_id_secret: FAMILY_QUEST_PRODUCTION_AZURE_SUBSCRIPTION_ID(?=\n)/,
  );
  assert.doesNotMatch(familyQuestCaller, /preview_azure_|cleanup_azure_/);
  for (const jobId of [
    'deploy_blog',
    'deploy_bb_score',
    'deploy_bullet_journal',
  ]) {
    assert.doesNotMatch(jobBlock(deploy, jobId), /FAMILY_QUEST/);
  }
});

test('reusable project workflow exposes three conditional stage jobs with trusted checkout first', () => {
  assert.match(deployProject, /on:\n  workflow_call:/);
  assert.doesNotMatch(deployProject, /^\s+secrets: inherit$/m);
  assert.doesNotMatch(deployProject, /matrix:/);
  const expectedDeploySecrets = registry.applications
    .flatMap((app) => {
      const operations = ['preview', 'cleanup', 'production'].filter(
        (operation) => app[operation]?.enabled === true,
      );
      return expectedAppSecretNames(app, operations);
    })
    .sort();
  assert.deepEqual(
    parseWorkflowCallSecrets(deployProject),
    expectedDeploySecrets,
  );
  for (const prefix of ['preview', 'cleanup', 'production']) {
    for (const slot of ['client_id', 'tenant_id', 'subscription_id']) {
      const inputName = `${prefix}_azure_${slot}_secret`;
      assert.match(
        deployProject,
        new RegExp(
          `^      ${inputName}:\n        type: string\n        required: false\n        default: ''$`,
          'm',
        ),
      );
    }
  }
  const stages = [
    ['staging_or_pr', 'Staging / PR deployment', 'preview'],
    ['cleanup', 'PR cleanup', 'cleanup'],
    ['production', 'Production deployment', 'production'],
  ];
  for (const [jobId, stageName, operation] of stages) {
    const block = jobBlock(deployProject, jobId);
    assert.match(block, new RegExp(`^    name: '${stageName}'$`, 'm'));
    assert.doesNotMatch(block, /^    name:.*\$\{\{/m);
    assert.match(
      block,
      new RegExp(
        `fromJSON\\(inputs\\.binding\\)\\.${operation}\\.authorized == true`,
      ),
    );
    assert.match(
      block,
      new RegExp(
        `fromJSON\\(inputs\\.binding\\)\\.${operation}\\.credentialProfile == inputs\\.credential_profile`,
      ),
    );
    assert.match(
      block,
      new RegExp(
        `environment: \\$\\{\\{ fromJSON\\(inputs\\.binding\\)\\.${operation}\\.environmentName \\}\\}`,
      ),
    );
    assert.match(
      block,
      new RegExp(
        `group: cd-\\$\\{\\{ inputs\\.app \\}\\}-\\$\\{\\{ fromJSON\\(inputs\\.binding\\)\\.${operation}\\.concurrencyKey \\}\\}\n      cancel-in-progress: false`,
      ),
    );
    assert.match(block, /id-token: write/);
    assert.match(
      block,
      new RegExp(`secrets\\[inputs\\.${operation}_azure_client_id_secret\\]`),
    );
    assert.match(
      block,
      new RegExp(`secrets\\[inputs\\.${operation}_azure_tenant_id_secret\\]`),
    );
    assert.match(
      block,
      new RegExp(
        `secrets\\[inputs\\.${operation}_azure_subscription_id_secret\\]`,
      ),
    );
    assert.match(block, /scripts\/deployment\/credentials\.mjs/);
    assert.match(
      block,
      new RegExp(
        `binding: \\$\\{\\{ toJSON\\(fromJSON\\(inputs\\.binding\\)\\.${operation}\\) \\}\\}`,
      ),
    );
    assert.doesNotMatch(block, /binding: \$\{\{ inputs\.binding \}\}/);
    for (const other of ['preview', 'cleanup', 'production'].filter(
      (prefix) => prefix !== operation,
    )) {
      assert.doesNotMatch(
        block,
        new RegExp(`secrets\\[inputs\\.${other}_azure_`),
      );
    }
    const checkoutIndex = block.indexOf(
      "name: 'Checkout trusted workspace 📥'",
    );
    const firstLocalAction = block.indexOf('uses: ./.github/actions/');
    assert.ok(
      checkoutIndex !== -1,
      `${jobId} must check out trusted workspace`,
    );
    assert.ok(
      checkoutIndex < firstLocalAction,
      `${jobId} must check out before invoking local composite actions`,
    );
    assert.match(
      block,
      /repository: peterjokumsen\/peterjokumsen-nx-workspace\n          ref: main/,
    );
    assert.match(block, /(Revalidate route|Authorize .* lifecycle)/);
  }
  const previewJobBlock = jobBlock(deployProject, 'staging_or_pr');
  assert.match(previewJobBlock, /Authorize preview lifecycle/);
  assert.match(previewJobBlock, /preview-lifecycle/);
  assert.match(
    previewJobBlock,
    /Revalidate preview lifecycle before deployment/,
  );
  assert.match(previewJobBlock, /Reconcile preview lifecycle after deployment/);
  assert.match(previewJobBlock, /continue-on-error: true/);
  assert.match(previewJobBlock, /Revalidate cleanup lifecycle before deletion/);
  assert.match(previewJobBlock, /steps\.reconcile\.outputs\.decision/);
  assert.match(
    previewJobBlock,
    /if: steps\.deploy\.outcome == 'success' && steps\.reconcile\.outputs\.decision == 'keep_active'/,
  );
  assert.match(previewJobBlock, /Fail closed on preview lifecycle failure/);
  assert.match(previewJobBlock, /Report preview lifecycle outcome/);
  assert.match(
    jobBlock(deployProject, 'production'),
    /github\.event\.workflow_run\.head_branch == 'main'/,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /fromJSON\(inputs\.binding\)\.preview\.deployEnvironment != 'production'/,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /fromJSON\(inputs\.binding\)\.preview\.deployEnvironment == format\('\{0\}', fromJSON\(inputs\.binding\)\.preview\.prNumber\)/,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /fromJSON\(inputs\.binding\)\.preview\.swaName != ''/,
  );
  assert.match(
    jobBlock(deployProject, 'production'),
    /fromJSON\(inputs\.binding\)\.production\.deployEnvironment == 'production'/,
  );
  assert.match(
    jobBlock(deployProject, 'cleanup'),
    /fromJSON\(inputs\.binding\)\.cleanup\.deployEnvironment != 'production'/,
  );
  assert.match(
    jobBlock(deployProject, 'cleanup'),
    /fromJSON\(inputs\.binding\)\.cleanup\.deployEnvironment == format\('\{0\}', fromJSON\(inputs\.binding\)\.cleanup\.prNumber\)/,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /pull-request-number: \$\{\{ fromJSON\(inputs\.binding\)\.preview\.prNumber \}\}/,
  );
  assert.doesNotMatch(deployProject, /resource-exists: unknown/);
  assert.doesNotMatch(deployProject, /preview-static-web-app|preview-swa-rg/);
  assert.equal(
    existsSync(join(workspaceRoot, '.biceps', 'preview-swa.bicep')),
    false,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /fromJSON\(inputs\.binding\)\.preview\.headSha == github\.event\.workflow_run\.head_sha/,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /fromJSON\(inputs\.binding\)\.preview\.runAttempt == format\('\{0\}', github\.event\.workflow_run\.run_attempt\)/,
  );
  assert.match(
    jobBlock(deployProject, 'staging_or_pr'),
    /sha: \$\{\{ fromJSON\(inputs\.binding\)\.preview\.artifactSha \}\}/,
  );
  const cleanupJob = jobBlock(deployProject, 'cleanup');
  assert.match(
    cleanupJob,
    /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
  );
  assert.match(
    cleanupJob,
    /github\.event\.pull_request\.base\.repo\.full_name == github\.repository/,
  );
  assert.match(cleanupJob, /github\.event_name == 'pull_request_target'/);
  assert.match(
    cleanupJob,
    /github\.workflow_ref == format\('\{0\}\/\.github\/workflows\/deploy\.yml@refs\/heads\/main', github\.repository\)/,
  );
  assert.match(cleanupJob, /Authorize cleanup lifecycle/);
  assert.match(cleanupJob, /Revalidate cleanup lifecycle before execution/);
  assert.match(cleanupJob, /preview-lifecycle/);
  assert.match(cleanupJob, /Fail closed on cleanup lifecycle failure/);
  assert.match(
    cleanupJob,
    /steps\.recheck\.outputs\.decision == 'cleanup_closed'/,
  );
  assert.match(
    previewJobBlock,
    /group: cd-\$\{\{ inputs\.app \}\}-\$\{\{ fromJSON\(inputs\.binding\)\.preview\.concurrencyKey \}\}/,
  );
  assert.match(
    cleanupJob,
    /group: cd-\$\{\{ inputs\.app \}\}-\$\{\{ fromJSON\(inputs\.binding\)\.cleanup\.concurrencyKey \}\}/,
  );
});

test('deployment action is app-only, verifies the existing SWA and never runs Bicep', () => {
  const action = readFileSync(
    join(workspaceRoot, '.github/actions/deploy-app-artifact/action.yml'),
    'utf8',
  );
  assert.match(action, /pull-request-number:/);
  assert.doesNotMatch(action, /provisioning-authorized:/);
  assert.doesNotMatch(action, /infrastructure-changed:/);
  assert.match(action, /Verify existing SWA resource/);
  assert.match(action, /Normal application deployments are app-only/);
  assert.match(action, /Run the trusted-main infrastructure what-if plan/);
  assert.match(action, /az staticwebapp show --name "\$swa_name"/);
  assert.match(action, /az staticwebapp environment show/);
  assert.doesNotMatch(
    action,
    /az deployment sub create|az deployment sub what-if/,
  );
  assert.doesNotMatch(action, /preview-static-web-app|preview-swa-rg/);
  assert.match(action, /refusing to report a production link/);
  const provenanceStep = action.match(
    /name: 'Initialize preview provenance 📝'\n([\s\S]*?)\n    - name:/,
  );
  assert.ok(provenanceStep, 'Missing preview provenance initialization step');
  assert.match(
    provenanceStep[1],
    /PLAN: \$\{\{ runner\.temp \}\}\/app-target\.json/,
  );
  assert.doesNotMatch(action, /provision-plan\.json/);
});

test('CD wires trusted-main infrastructure what-if only for changed infrastructure with what-if secret names', () => {
  const prepare = jobBlock(deploy, 'prepare_deployment');
  assert.match(
    prepare,
    /infrastructure_changed: \$\{\{ steps\.route\.outputs\.infrastructure_changed \}\}/,
  );
  const caller = jobBlock(deploy, 'infrastructure_what_if');
  assert.match(
    caller,
    /needs\.prepare_deployment\.outputs\.infrastructure_changed == 'true'/,
  );
  assert.match(caller, /needs\.prepare_deployment\.outputs\.event == 'push'/);
  assert.match(
    caller,
    /needs\.prepare_deployment\.outputs\.validated == 'true'/,
  );
  assert.match(caller, /uses: \.\/\.github\/workflows\/_infrastructure\.yml/);
  assert.match(caller, /operation: what-if/);
  assert.match(
    caller,
    /commit_sha: \$\{\{ needs\.prepare_deployment\.outputs\.sha \}\}/,
  );
  assert.match(
    caller,
    /ci_run_id: \$\{\{ needs\.prepare_deployment\.outputs\.run_id \}\}/,
  );
  assert.match(
    caller,
    /what_if_azure_client_id_secret: AZURE_WHAT_IF_AZURE_CLIENT_ID/,
  );
  assert.match(
    caller,
    /what_if_azure_tenant_id_secret: AZURE_WHAT_IF_AZURE_TENANT_ID/,
  );
  assert.match(
    caller,
    /what_if_azure_subscription_id_secret: AZURE_WHAT_IF_AZURE_SUBSCRIPTION_ID/,
  );
  assert.match(
    caller,
    /what_if_plan_integrity_key_secret: INFRASTRUCTURE_PLAN_INTEGRITY_KEY/,
  );
  assert.match(caller, /provisioning_plan_integrity_key_secret: ''/);
  assert.doesNotMatch(caller, /AZURE_PROVISIONING_/);
  assert.doesNotMatch(caller, /secrets: inherit/);
  const callerSecrets = parseCallerSecrets(caller);
  assert.deepEqual(
    Object.keys(callerSecrets).sort(),
    [
      'AZURE_WHAT_IF_AZURE_CLIENT_ID',
      'AZURE_WHAT_IF_AZURE_TENANT_ID',
      'AZURE_WHAT_IF_AZURE_SUBSCRIPTION_ID',
      'INFRASTRUCTURE_PLAN_INTEGRITY_KEY',
    ].sort(),
  );
  for (const [name, reference] of Object.entries(callerSecrets)) {
    assert.equal(reference, `\${{ secrets.${name} }}`);
  }
});

test('reusable infrastructure workflow isolates read-only what-if and approved provisioning identities', () => {
  assert.match(infrastructureWorkflow, /on:\n  workflow_call:/);
  assert.doesNotMatch(infrastructureWorkflow, /^\s+secrets: inherit$/m);
  assert.deepEqual(parseWorkflowCallSecrets(infrastructureWorkflow), [
    'AZURE_PROVISIONING_AZURE_CLIENT_ID',
    'AZURE_PROVISIONING_AZURE_SUBSCRIPTION_ID',
    'AZURE_PROVISIONING_AZURE_TENANT_ID',
    'AZURE_WHAT_IF_AZURE_CLIENT_ID',
    'AZURE_WHAT_IF_AZURE_SUBSCRIPTION_ID',
    'AZURE_WHAT_IF_AZURE_TENANT_ID',
    'INFRASTRUCTURE_PLAN_INTEGRITY_KEY',
  ]);
  const whatIf = jobBlock(infrastructureWorkflow, 'what_if');
  assert.match(whatIf, /environment: azure-what-if/);
  assert.doesNotMatch(whatIf, /environment: azure-provisioning/);
  assert.match(
    whatIf,
    /inputs\.what_if_azure_client_id_secret == 'AZURE_WHAT_IF_AZURE_CLIENT_ID'/,
  );
  assert.match(
    whatIf,
    /inputs\.what_if_azure_tenant_id_secret == 'AZURE_WHAT_IF_AZURE_TENANT_ID'/,
  );
  assert.match(
    whatIf,
    /inputs\.what_if_azure_subscription_id_secret == 'AZURE_WHAT_IF_AZURE_SUBSCRIPTION_ID'/,
  );
  assert.match(
    whatIf,
    /inputs\.what_if_plan_integrity_key_secret == 'INFRASTRUCTURE_PLAN_INTEGRITY_KEY'/,
  );
  assert.match(whatIf, /inputs\.provisioning_plan_integrity_key_secret == ''/);
  assert.match(whatIf, /github\.event_name == 'workflow_run'/);
  assert.match(whatIf, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(whatIf, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(
    whatIf,
    /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/,
  );
  assert.match(
    whatIf,
    /permissions:\n      contents: read\n      actions: read\n      id-token: write/,
  );
  assert.match(whatIf, /scripts\/deployment\/infrastructure\.mjs check-cli/);
  assert.match(whatIf, /scripts\/deployment\/infrastructure\.mjs plan/);
  assert.match(whatIf, /--commit-sha "\$COMMIT_SHA"/);
  assert.match(whatIf, /secrets\[inputs\.what_if_azure_client_id_secret\]/);
  assert.match(whatIf, /secrets\[inputs\.what_if_azure_tenant_id_secret\]/);
  assert.match(
    whatIf,
    /secrets\[inputs\.what_if_azure_subscription_id_secret\]/,
  );
  assert.match(whatIf, /secrets\[inputs\.what_if_plan_integrity_key_secret\]/);
  assert.match(whatIf, /INFRASTRUCTURE_PLAN_INTEGRITY_KEY/);
  assert.match(whatIf, /Verify plan integrity key/);
  assert.doesNotMatch(whatIf, /secrets\[inputs\.provisioning_/);
  assert.doesNotMatch(
    whatIf,
    /az deployment sub create|infrastructure\.mjs provision/,
  );
  assert.match(whatIf, /name: infrastructure-plan/);
  assert.match(whatIf, /if: always\(\) && \(steps\.plan\.outcome != 'success'/);

  const provision = jobBlock(infrastructureWorkflow, 'provision');
  assert.match(provision, /environment: azure-provisioning/);
  assert.doesNotMatch(provision, /environment: azure-what-if/);
  assert.match(provision, /github\.event_name == 'workflow_dispatch'/);
  assert.match(provision, /github\.ref == 'refs\/heads\/main'/);
  assert.match(
    provision,
    /github\.workflow_ref == format\('\{0\}\/\.github\/workflows\/provision-infrastructure\.yml@refs\/heads\/main', github\.repository\)/,
  );
  assert.match(
    provision,
    /inputs\.provisioning_azure_client_id_secret == 'AZURE_PROVISIONING_AZURE_CLIENT_ID'/,
  );
  assert.match(
    provision,
    /inputs\.provisioning_azure_tenant_id_secret == 'AZURE_PROVISIONING_AZURE_TENANT_ID'/,
  );
  assert.match(
    provision,
    /inputs\.provisioning_azure_subscription_id_secret == 'AZURE_PROVISIONING_AZURE_SUBSCRIPTION_ID'/,
  );
  assert.match(
    provision,
    /inputs\.provisioning_plan_integrity_key_secret == 'INFRASTRUCTURE_PLAN_INTEGRITY_KEY'/,
  );
  assert.match(provision, /inputs\.what_if_plan_integrity_key_secret == ''/);
  assert.match(
    provision,
    /permissions:\n      contents: read\n      actions: read\n      id-token: write/,
  );
  assert.match(
    provision,
    /repository: peterjokumsen\/peterjokumsen-nx-workspace\n          ref: main/,
  );
  assert.match(
    provision,
    /actions\/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8/,
  );
  assert.match(provision, /run-id: \$\{\{ inputs\.plan_run_id \}\}/);
  assert.match(provision, /name: infrastructure-plan/);
  assert.match(provision, /actions\/runs\/\$\{PLAN_RUN_ID\}/);
  assert.match(provision, /run\.path === "\.github\/workflows\/deploy\.yml"/);
  assert.match(provision, /run\.head_sha === process\.argv\[2\]/);
  assert.match(provision, /scripts\/deployment\/infrastructure\.mjs validate/);
  assert.match(provision, /scripts\/deployment\/infrastructure\.mjs provision/);
  assert.match(provision, /route-deployment\.mjs preflight-provisioning/);
  assert.match(provision, /Verify plan integrity key/);
  assert.match(provision, /Revalidate provisioning environment protection/);
  assert.match(
    provision,
    /if: steps\.validate\.outputs\.action == 'provision'/,
  );
  assert.match(
    provision,
    /secrets\[inputs\.provisioning_azure_client_id_secret\]/,
  );
  assert.match(
    provision,
    /secrets\[inputs\.provisioning_azure_tenant_id_secret\]/,
  );
  assert.match(
    provision,
    /secrets\[inputs\.provisioning_azure_subscription_id_secret\]/,
  );
  assert.match(
    provision,
    /secrets\[inputs\.provisioning_plan_integrity_key_secret\]/,
  );
  assert.doesNotMatch(provision, /secrets\[inputs\.what_if_/);
  const validateIndex = provision.indexOf(
    'scripts/deployment/infrastructure.mjs validate',
  );
  const revalidateIndex = provision.indexOf(
    'Revalidate provisioning environment protection',
  );
  const credentialsIndex = provision.indexOf(
    'Verify environment-scoped credentials',
  );
  const loginIndex = provision.indexOf("name: 'AZ CLI login 🔑'");
  assert.ok(
    validateIndex !== -1 &&
      validateIndex < revalidateIndex &&
      revalidateIndex < credentialsIndex &&
      credentialsIndex < loginIndex,
  );
  assert.match(
    provision,
    /EXPLICIT_SUBSCRIPTION: \$\{\{ inputs\.subscription \}\}/,
  );
  assert.match(
    provision,
    /if \[ "\$AZURE_SUBSCRIPTION_ID" != "\$EXPLICIT_SUBSCRIPTION" \]/,
  );
  assert.match(
    provision,
    /--plan-file "\$RUNNER_TEMP\/approved-plan\/\$APP\.json"/,
  );
  assert.match(provision, /--app "\$APP"/);
  assert.match(provision, /--plan-run-id "\$PLAN_RUN_ID"/);
});

test('manual provisioning workflow is trusted-main dispatch only and never exposes what-if credentials', () => {
  assert.match(provisionWorkflow, /^name: Provision infrastructure$/m);
  assert.match(provisionWorkflow, /on:\n  workflow_dispatch:\n/);
  assert.doesNotMatch(provisionWorkflow, /pull_request:|workflow_run:/);
  for (const input of ['app', 'subscription', 'plan_run_id']) {
    assert.match(
      provisionWorkflow,
      new RegExp(
        `      ${input}:\\n        description:[^\\n]*\\n        required: true`,
      ),
    );
  }
  const preflight = jobBlock(provisionWorkflow, 'preflight');
  assert.match(
    preflight,
    /github\.repository == 'peterjokumsen\/peterjokumsen-nx-workspace'/,
  );
  assert.match(preflight, /github\.ref == 'refs\/heads\/main'/);
  assert.match(
    preflight,
    /permissions:\n      contents: read\n      actions: read\n    steps:/,
  );
  assert.doesNotMatch(preflight, /environment:/);
  assert.doesNotMatch(preflight, /id-token:\s*write/);
  assert.doesNotMatch(preflight, /secrets\[/);
  assert.match(
    preflight,
    /repository: peterjokumsen\/peterjokumsen-nx-workspace\n          ref: main/,
  );
  assert.match(preflight, /route-deployment\.mjs preflight-provisioning/);
  assert.match(preflight, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);

  const caller = jobBlock(provisionWorkflow, 'provision');
  assert.match(caller, /needs: preflight/);
  assert.match(caller, /needs\.preflight\.result == 'success'/);
  assert.match(
    caller,
    /github\.repository == 'peterjokumsen\/peterjokumsen-nx-workspace'/,
  );
  assert.match(caller, /github\.ref == 'refs\/heads\/main'/);
  assert.match(
    caller,
    /permissions:\n      contents: read\n      actions: read\n      id-token: write/,
  );
  assert.match(caller, /uses: \.\/\.github\/workflows\/_infrastructure\.yml/);
  assert.match(caller, /operation: provisioning/);
  assert.match(
    caller,
    /provisioning_azure_client_id_secret: AZURE_PROVISIONING_AZURE_CLIENT_ID/,
  );
  assert.match(
    caller,
    /provisioning_azure_tenant_id_secret: AZURE_PROVISIONING_AZURE_TENANT_ID/,
  );
  assert.match(
    caller,
    /provisioning_azure_subscription_id_secret: AZURE_PROVISIONING_AZURE_SUBSCRIPTION_ID/,
  );
  assert.match(
    caller,
    /provisioning_plan_integrity_key_secret: INFRASTRUCTURE_PLAN_INTEGRITY_KEY/,
  );
  assert.match(caller, /what_if_plan_integrity_key_secret: ''/);
  assert.doesNotMatch(caller, /AZURE_WHAT_IF_/);
  assert.doesNotMatch(provisionWorkflow, /secrets: inherit/);
  const callerSecrets = parseCallerSecrets(caller);
  assert.deepEqual(
    Object.keys(callerSecrets).sort(),
    [
      'AZURE_PROVISIONING_AZURE_CLIENT_ID',
      'AZURE_PROVISIONING_AZURE_TENANT_ID',
      'AZURE_PROVISIONING_AZURE_SUBSCRIPTION_ID',
      'INFRASTRUCTURE_PLAN_INTEGRITY_KEY',
    ].sort(),
  );
  for (const [name, reference] of Object.entries(callerSecrets)) {
    assert.equal(reference, `\${{ secrets.${name} }}`);
  }
});

test('prepare job validates actual environments and exposes per-project bindings', () => {
  const prepare = jobBlock(deploy, 'prepare_deployment');
  assert.match(prepare, /route-deployment\.mjs preflight/);
  assert.match(prepare, /route-deployment\.mjs route/);
  for (const key of [
    'validated',
    'eligible',
    'event',
    'sha',
    'head_sha',
    'artifact_sha',
    'run_id',
    'run_attempt',
    'pr_number',
    'authorized_routes',
    'project_blog',
    'project_bb_score',
    'project_bullet_journal',
    'project_family_quest',
    'summary',
  ]) {
    assert.match(
      prepare,
      new RegExp(
        `${key}: \\$\\{\\{ steps\\.route\\.outputs\\.${key} \\|\\| steps\\.route_cleanup\\.outputs\\.${key} \\}\\}`,
      ),
    );
  }
  assert.match(
    prepare,
    /repository: peterjokumsen\/peterjokumsen-nx-workspace/,
  );
  assert.match(prepare, /route-deployment\.mjs cleanup/);
  assert.match(prepare, /id: route_cleanup/);
  assert.match(prepare, /github\.event_name == 'pull_request_target'/);
  assert.match(
    prepare,
    /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
  );
  assert.match(
    prepare,
    /github\.event\.pull_request\.base\.repo\.full_name == github\.repository/,
  );
});

test('cross-run downloads have explicit read permissions and runtime-compatible pins', () => {
  for (const block of [
    jobBlock(deploy, 'prepare_deployment'),
    jobBlock(deployProject, 'staging_or_pr'),
    jobBlock(deployProject, 'production'),
  ]) {
    assert.match(
      block,
      /permissions:\n      contents: read\n      actions: read/,
    );
  }
  const revalidateAction = readFileSync(
    join(workspaceRoot, '.github/actions/revalidate-project-route/action.yml'),
    'utf8',
  );
  for (const content of [
    jobBlock(deploy, 'prepare_deployment'),
    revalidateAction,
    jobBlock(deployProject, 'staging_or_pr'),
    jobBlock(deployProject, 'production'),
  ]) {
    assert.match(
      content,
      /actions\/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8/,
    );
  }
  assert.match(jobBlock(deploy, 'prepare_deployment'), /pull-requests: read/);
  assert.match(
    jobBlock(ci, 'build_artifacts'),
    /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7/,
  );
  assert.match(
    jobBlock(ci, 'unit_checks'),
    /codecov\/codecov-action@[a-f0-9]{40} # v7/,
  );
});

test('CI report workflow pins ci-reporting v0.7.0 and publishes the site to GitHub Pages', () => {
  const reportWorkflow = readFileSync(
    join(workspaceRoot, '.github/workflows/ci-report.yml'),
    'utf8',
  );
  assert.match(reportWorkflow, /workflows: \[CI\]/);
  assert.match(
    reportWorkflow,
    /uses: peterjokumsen\/ci-reporting\/\.github\/workflows\/reusable-report\.yml@v0\.7\.0/,
  );
  assert.match(reportWorkflow, /ci_report_version: v0\.7\.0/);
  assert.match(reportWorkflow, /report_config_artifact_name: ci-report-config/);
  assert.match(reportWorkflow, /trusted_branch: main/);
  assert.match(reportWorkflow, /contents: read/);
  assert.match(reportWorkflow, /actions: read/);
  assert.match(reportWorkflow, /checks: read/);
  assert.match(reportWorkflow, /pages: write/);
  assert.match(reportWorkflow, /id-token: write/);
  assert.match(reportWorkflow, /actions\/upload-pages-artifact@/);
  assert.match(reportWorkflow, /actions\/deploy-pages@/);
  assert.match(
    reportWorkflow,
    /name: github-pages-\$\{\{ github\.run_attempt \}\}/,
  );

  const workflowConcurrency = reportWorkflow
    .split('concurrency:\n')[1]
    .split('permissions:\n')[0]
    .trim();
  assert.match(workflowConcurrency, /group: >-/);
  assert.match(
    workflowConcurrency,
    /github\.event\.workflow_run\.event == 'push'/,
  );
  assert.match(
    workflowConcurrency,
    /github\.event\.workflow_run\.head_branch == 'main'/,
  );
  assert.match(
    workflowConcurrency,
    /github\.event\.workflow_run\.conclusion == 'success'/,
  );
  assert.match(
    workflowConcurrency,
    /github\.event\.workflow_run\.repository\.full_name == github\.repository/,
  );
  assert.match(
    workflowConcurrency,
    /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/,
  );
  assert.match(workflowConcurrency, /'ci-report-pages-main'\) \|\|/);
  assert.match(
    workflowConcurrency,
    /format\('ci-report-\{0\}', github\.event\.workflow_run\.id \|\| github\.run_id\)/,
  );
  assert.match(workflowConcurrency, /cancel-in-progress: false/);
  assert.match(workflowConcurrency, /queue: max/);
  assert.doesNotMatch(workflowConcurrency, /cancel-in-progress: true/);
  assert.doesNotMatch(workflowConcurrency, /queue: single/);
  assert.equal(
    (reportWorkflow.match(/^concurrency:/gm) ?? []).length,
    1,
    'trusted publication concurrency must be declared once at workflow level',
  );

  const guard = jobBlock(reportWorkflow, 'guard');
  assert.match(guard, /if: \|/);
  assert.match(guard, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(guard, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(guard, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(guard, /scripts\/ci\/pages-publication\.sh guard/);
  assert.match(guard, /ci-all\.yml/);
  assert.match(guard, /allow_report=false/);
  assert.match(guard, /allow_report=true/);
  assert.doesNotMatch(guard, /\n    concurrency:/);

  const report = jobBlock(reportWorkflow, 'report');
  assert.match(report, /needs: guard/);
  assert.match(report, /needs\.guard\.outputs\.allow_report == 'true'/);
  assert.doesNotMatch(report, /\n    concurrency:/);
  assert.match(report, /site_artifact_name: ci-report-site-nightly/);
  assert.match(
    report,
    /existing_site_artifact_name:.*'ci-report-site-nightly' \|\| ''/,
  );
  assert.doesNotMatch(report, /'ci-report-site' \|\| ''/);
  assert.match(report, /discover_existing_site:/);
  assert.match(report, /retain_visual_evidence: 'true'/);
  assert.match(report, /max_retained_projects: '50'/);
  assert.match(report, /max_retained_age_days: '30'/);
  assert.match(
    report,
    /permissions:\n      contents: read\n      actions: read\n      checks: read/,
  );

  const publish = jobBlock(reportWorkflow, 'publish');
  const publishCondition = publish
    .split('    if: |\n')[1]
    .split('    runs-on:')[0]
    .trim()
    .replace(/\s+/g, ' ');
  assert.equal(
    publishCondition,
    "github.event.workflow_run.conclusion == 'success' && " +
      "github.event.workflow_run.event == 'push' && " +
      "github.event.workflow_run.head_branch == 'main' && " +
      'github.event.workflow_run.repository.full_name == github.repository && ' +
      'github.event.workflow_run.head_repository.full_name == github.repository',
  );
  assert.doesNotMatch(publish, /\n    concurrency:/);
  assert.match(publish, /contents: read/);
  assert.match(publish, /actions: read/);
  assert.match(publish, /pages: write/);
  assert.doesNotMatch(publish, /id-token: write/);
  assert.doesNotMatch(publish, /actions\/deploy-pages@/);
  assert.match(
    publish,
    /outputs:\n      skip_publication: \$\{\{ steps\.publication_guard\.outputs\.skip_publication \}\}\n      pages_artifact_id: \$\{\{ steps\.upload_pages\.outputs\.artifact_id \}\}\n      pages_artifact_name: \$\{\{ format\('github-pages-\{0\}', github\.run_attempt\) \}\}/,
  );
  assert.match(publish, /scripts\/ci\/pages-publication\.sh guard/);
  assert.match(
    publish,
    /"\$SOURCE_RUN_ATTEMPT" "ci-all\.yml" "\$GITHUB_OUTPUT"/,
  );
  assert.match(
    publish,
    /if: steps\.publication_guard\.outputs\.skip_publication != 'true'/,
  );
  assert.match(publish, /id: upload_pages/);
  assert.match(
    publish,
    /id: upload_pages\n[\s\S]*name: github-pages-\$\{\{ github\.run_attempt \}\}/,
  );

  const deploy = jobBlock(reportWorkflow, 'deploy');
  assert.match(deploy, /needs: publish/);
  assert.match(
    deploy,
    /needs\.publish\.result == 'success' && needs\.publish\.outputs\.skip_publication != 'true'/,
  );
  assert.doesNotMatch(deploy, /\n    concurrency:/);
  assert.match(
    deploy,
    /permissions:\n      contents: read\n      actions: read\n      pages: write\n      id-token: write/,
  );
  assert.match(
    deploy,
    /environment:\n      name: github-pages\n      url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/,
  );
  assert.match(deploy, /scripts\/ci\/pages-publication\.sh resolve-artifact/);
  assert.match(deploy, /"Publish CI report to GitHub Pages"/);
  assert.match(
    deploy,
    /EXPECTED_ARTIFACT_ID: \$\{\{ needs\.publish\.outputs\.pages_artifact_id \}\}/,
  );
  assert.match(
    deploy,
    /EXPECTED_ARTIFACT_NAME: \$\{\{ needs\.publish\.outputs\.pages_artifact_name \}\}/,
  );
  assert.match(deploy, /id: deployment_guard/);
  assert.match(deploy, /scripts\/ci\/pages-publication\.sh guard/);
  assert.match(
    deploy,
    /if: steps\.deployment_guard\.outputs\.skip_publication != 'true'/,
  );
  assert.ok(
    deploy.indexOf('id: deployment_guard') < deploy.indexOf('id: deployment\n'),
    'deployment guard must run immediately before deployment',
  );
  assert.match(
    deploy,
    /actions\/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346/,
  );
  assert.match(
    deploy,
    /artifact_name: \$\{\{ steps\.pages_artifact\.outputs\.pages_artifact_name \}\}/,
  );
  assert.doesNotMatch(
    deploy,
    /artifact_name: github-pages-\$\{\{ github\.run_attempt \}\}/,
  );
  assert.doesNotMatch(reportWorkflow, /GH_REPO|GH_REPOSITORY/);
});

test('PR and non-publication reports stay isolated from trusted Pages publication concurrency', () => {
  const reportWorkflow = readFileSync(
    join(workspaceRoot, '.github/workflows/ci-report.yml'),
    'utf8',
  );
  assert.equal((reportWorkflow.match(/concurrency:/g) ?? []).length, 1);
  const workflowConcurrency = reportWorkflow
    .split('concurrency:\n')[1]
    .split('permissions:\n')[0];
  assert.match(workflowConcurrency, /'ci-report-pages-main'\) \|\|/);
  assert.match(
    workflowConcurrency,
    /format\('ci-report-\{0\}', github\.event\.workflow_run\.id \|\| github\.run_id\)/,
  );
  for (const job of ['guard', 'report', 'publish', 'deploy']) {
    assert.doesNotMatch(jobBlock(reportWorkflow, job), /\n    concurrency:/);
  }
});

test('report config publishing is project-agnostic and aggregates visual evidence safely', () => {
  const publish = jobBlock(ci, 'publish_report_config');
  assert.match(publish, /--workspace-root "\$GITHUB_WORKSPACE"/);
  assert.match(publish, /scripts\/ci\/report-config\.mjs/);
  assert.match(publish, /patterns?: e2e-evidence-\*/);
  assert.match(publish, /scripts\/ci\/visual-evidence\.mjs stage/);
  assert.match(publish, /SHA: \$\{\{ github\.sha \}\}/);
  assert.match(publish, /RUN_ID: \$\{\{ github\.run_id \}\}/);
  assert.match(publish, /RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
  assert.match(publish, /--sha "\$SHA"/);
  assert.match(publish, /--run-id "\$RUN_ID"/);
  assert.match(publish, /--run-attempt "\$RUN_ATTEMPT"/);
  assert.match(publish, /name: e2e-visual-evidence/);
  assert.match(publish, /if-no-files-found: error/);
  assert.match(publish, /retention-days: 7/);
  assert.doesNotMatch(publish, /family-quest|bb-score|bullet-journal/);
});

test('CD concurrency isolates unrelated PR closures and disables cancellation', () => {
  assert.match(
    deploy,
    /group: cd-\$\{\{ github\.event_name \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.event\.workflow_run\.id \|\| github\.run_id \}\}/,
  );
  assert.doesNotMatch(deploy, /cancel-in-progress: true/);
  assert.match(deploy, /cancel-in-progress: false/);
});

test('CD workflow checkouts trusted literal repository only', () => {
  for (const source of [deploy, deployProject]) {
    const checkouts = source.split('uses: actions/checkout@').slice(1);
    assert.ok(checkouts.length > 0);
    for (const checkout of checkouts) {
      const block = checkout.slice(0, 500);
      assert.match(
        block,
        /repository: peterjokumsen\/peterjokumsen-nx-workspace/,
      );
      assert.match(block, /ref: main/);
      assert.match(block, /persist-credentials: false/);
      assert.doesNotMatch(block, /github\.event\.pull_request\.head\.sha/);
    }
  }
});
