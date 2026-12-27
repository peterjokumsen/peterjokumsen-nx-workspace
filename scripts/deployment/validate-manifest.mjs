#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { validateCiManifest } from '../ci/affected-manifest.mjs';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import { createDeploymentIntents, loadDeploymentConfig } from './config.mjs';

const EXPECTED_REPOSITORY = 'peterjokumsen/peterjokumsen-nx-workspace';
const EXPECTED_WORKFLOW = '.github/workflows/ci-all.yml';

function fail(reason) {
  return {
    eligible: false,
    validated: false,
    reason,
    matrix: [],
    matrixShared: [],
    matrixIsolated: [],
    matrixIsolatedDisplay: [],
  };
}

function runCli(argv) {
  const options = parseFlags(argv);
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const config = loadDeploymentConfig(workspaceRoot);
  const manifest = validateCiManifest(
    JSON.parse(readFileSync(options.manifest, 'utf8')),
  );
  const context = JSON.parse(readFileSync(options.contextFile, 'utf8'));
  const run = context.workflow_run ?? context;
  const repository =
    context.repository?.full_name ??
    run.repository?.full_name ??
    manifest.repository;

  const contextError = validateWorkflowContext(repository, run, manifest);
  if (contextError) {
    return output(options, fail(contextError));
  }

  const isPullRequest = run.event === 'pull_request';
  let pr = null;
  if (isPullRequest) {
    const prResult = resolvePullRequestState(run, manifest, options);
    if (prResult.reason) {
      return output(options, fail(prResult.reason));
    }
    pr = prResult.pr;
  }

  if (!isPullRequest) {
    const pushError = validatePushContext(run, manifest, options);
    if (pushError) {
      return output(options, fail(pushError));
    }
  }

  const authorization = options.authorization
    ? JSON.parse(options.authorization)
    : {};
  if (isPullRequest) {
    authorization.prState = 'OPEN';
  }

  let intents;
  try {
    intents = createDeploymentIntents({ config, manifest, authorization, pr });
  } catch (error) {
    return output(
      options,
      fail(error instanceof Error ? error.message : String(error)),
    );
  }

  const matrixShared = intents.filter(
    (intent) => intent.credentialProfile === 'shared',
  );
  const matrixIsolated = intents.filter(
    (intent) => intent.credentialProfile === 'isolated',
  );

  // This display-only matrix includes denied, registered isolated candidates.
  // A denied row contains no protected environment or deployment parameters.
  // Authorization continues to come exclusively from the validated intents.
  const matrixIsolatedDisplay = config.applications
    .filter(
      (app) =>
        app.credentials === 'isolated' &&
        manifest.deployableProjects.includes(app.name),
    )
    .map((app) => {
      const intent = matrixIsolated.find((entry) => entry.app === app.name);
      return {
        app: app.name,
        label: `Deploy ${app.name}`,
        deployEnabled: Boolean(intent),
        environmentName: intent?.environmentName ?? '',
        deployEnvironment: intent?.deployEnvironment ?? '',
        infraChanged: intent?.infraChanged ?? false,
      };
    });
  if (matrixIsolatedDisplay.length === 0) {
    matrixIsolatedDisplay.push({
      app: '',
      label: 'No affected isolated applications',
      deployEnabled: false,
      environmentName: '',
      deployEnvironment: '',
      infraChanged: false,
    });
  }

  return output(options, {
    validated: true,
    eligible: intents.length > 0,
    reason:
      intents.length > 0
        ? 'Eligible applications selected from the originating CI manifest.'
        : 'No eligible applications for this event.',
    event: manifest.source.event,
    sha: manifest.source.sha,
    headSha: manifest.source.headSha,
    baseSha: manifest.source.baseSha,
    runId: manifest.workflow.runId,
    runAttempt: manifest.workflow.runAttempt,
    prNumber: manifest.source.pr?.number ?? null,
    matrix: intents,
    matrixShared,
    matrixIsolated,
    matrixIsolatedDisplay,
  });
}

function validateWorkflowContext(repository, run, manifest) {
  if (
    repository !== EXPECTED_REPOSITORY ||
    manifest.repository !== EXPECTED_REPOSITORY
  ) {
    return 'Manifest repository does not match the trusted repository.';
  }
  if (run.conclusion !== 'success') {
    return 'Originating CI run did not succeed.';
  }
  if (run.event !== 'push' && run.event !== 'pull_request') {
    return 'Originating CI event is not eligible for deployment.';
  }
  if (manifest.source.event !== run.event) {
    return 'Manifest event does not match the originating CI event.';
  }
  if (manifest.workflow.path !== EXPECTED_WORKFLOW) {
    return 'Manifest workflow path is not trusted.';
  }
  if (manifest.workflow.runId !== run.id) {
    return 'Manifest run id does not match the originating CI run.';
  }
  if (manifest.workflow.runAttempt !== run.run_attempt) {
    return 'Manifest run attempt does not match the originating CI run.';
  }
  return null;
}

function resolvePullRequestState(run, manifest, options) {
  const prNumber = run.pull_requests?.[0]?.number ?? manifest.source.pr?.number;
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return { reason: 'Originating CI run has no pull request context.' };
  }
  const prState = options.prStateFile
    ? JSON.parse(readFileSync(options.prStateFile, 'utf8'))
    : null;
  if (!prState || String(prState.state).toUpperCase() !== 'OPEN') {
    return { reason: 'Pull request is not open; deployment refused.' };
  }
  const baseRef = prState?.base?.ref ?? prState?.base_ref ?? prState?.baseRef;
  if (baseRef !== 'main') {
    return { reason: 'Pull request does not target main.' };
  }
  const prHeadSha = prState?.head?.sha ?? prState?.head_sha ?? prState?.headSha;
  if (prHeadSha !== manifest.source.headSha) {
    return { reason: 'Pull request head SHA is stale relative to manifest.' };
  }
  if ((prState?.number ?? prState?.prNumber) !== manifest.source.pr.number) {
    return { reason: 'Pull request number does not match manifest.' };
  }
  return {
    reason: null,
    prState,
    pr: {
      state: 'OPEN',
      number: manifest.source.pr.number,
      baseRef: 'main',
      headSha: manifest.source.headSha,
    },
  };
}

function validatePushContext(run, manifest, options) {
  if (manifest.source.ref !== 'refs/heads/main') {
    return 'Push manifest must target main.';
  }
  if (manifest.source.branch !== 'main') {
    return 'Push manifest branch must be main.';
  }
  if (manifest.source.sha !== manifest.source.headSha) {
    return 'Push manifest commit must equal head SHA.';
  }
  if (
    options.currentMainSha &&
    options.currentMainSha !== manifest.source.sha
  ) {
    return 'Originating CI commit is superseded by a newer main commit.';
  }
  if (run.head_sha !== manifest.source.sha) {
    return 'Originating CI head SHA does not match manifest.';
  }
  if (run.head_branch !== 'main') {
    return 'Originating CI run is not on main.';
  }
  return null;
}

function output(options, result) {
  const json = JSON.stringify(result);
  if (options.output) {
    writeFileSync(options.output, `${json}\n`);
  }
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      [
        `eligible=${result.eligible}`,
        `validated=${result.validated}`,
        `reason=${String(result.reason).replace(/\r?\n/g, ' ')}`,
        `event=${result.event ?? ''}`,
        `sha=${result.sha ?? ''}`,
        `head_sha=${result.headSha ?? ''}`,
        `base_sha=${result.baseSha ?? ''}`,
        `run_id=${result.runId ?? ''}`,
        `run_attempt=${result.runAttempt ?? ''}`,
        `pr_number=${result.prNumber ?? ''}`,
        `matrix=${JSON.stringify(result.matrix ?? [])}`,
        `matrix_shared=${JSON.stringify(result.matrixShared ?? [])}`,
        `matrix_isolated=${JSON.stringify(result.matrixIsolated ?? [])}`,
        `matrix_isolated_display=${JSON.stringify(result.matrixIsolatedDisplay ?? [])}`,
      ].join('\n') + '\n',
    );
  }
  process.stdout.write(`${json}\n`);
  return result;
}

runCliMain(import.meta.url, runCli);
