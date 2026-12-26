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
    reason,
    matrix: [],
    matrixShared: [],
    matrixIsolated: [],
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

  if (
    repository !== EXPECTED_REPOSITORY ||
    manifest.repository !== EXPECTED_REPOSITORY
  ) {
    return output(
      options,
      fail('Manifest repository does not match the trusted repository.'),
    );
  }
  if (run.conclusion !== 'success') {
    return output(options, fail('Originating CI run did not succeed.'));
  }
  if (run.event !== 'push' && run.event !== 'pull_request') {
    return output(
      options,
      fail('Originating CI event is not eligible for deployment.'),
    );
  }
  if (manifest.source.event !== run.event) {
    return output(
      options,
      fail('Manifest event does not match the originating CI event.'),
    );
  }
  if (manifest.workflow.path !== EXPECTED_WORKFLOW) {
    return output(options, fail('Manifest workflow path is not trusted.'));
  }
  if (manifest.workflow.runId !== run.id) {
    return output(
      options,
      fail('Manifest run id does not match the originating CI run.'),
    );
  }
  if (manifest.workflow.runAttempt !== run.run_attempt) {
    return output(
      options,
      fail('Manifest run attempt does not match the originating CI run.'),
    );
  }

  const isPullRequest = run.event === 'pull_request';
  let prState = null;
  if (isPullRequest) {
    const prNumber =
      run.pull_requests?.[0]?.number ?? manifest.source.pr.number;
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      return output(
        options,
        fail('Originating CI run has no pull request context.'),
      );
    }
    prState = options.prStateFile
      ? JSON.parse(readFileSync(options.prStateFile, 'utf8'))
      : null;
    if (!prState || prState.state !== 'OPEN') {
      return output(
        options,
        fail('Pull request is not open; deployment refused.'),
      );
    }
    if (
      prState.base?.ref !== 'main' &&
      prState.base_ref !== 'main' &&
      prState.baseRef !== 'main'
    ) {
      return output(options, fail('Pull request does not target main.'));
    }
    const prHeadSha = prState.head?.sha ?? prState.head_sha ?? prState.headSha;
    if (prHeadSha !== manifest.source.headSha) {
      return output(
        options,
        fail('Pull request head SHA is stale relative to manifest.'),
      );
    }
    if ((prState.number ?? prState.prNumber) !== manifest.source.pr.number) {
      return output(
        options,
        fail('Pull request number does not match manifest.'),
      );
    }
  }

  const currentMainSha = options.currentMainSha;
  if (!isPullRequest) {
    if (
      manifest.source.ref !== 'refs/heads/main' ||
      manifest.source.branch !== 'main'
    ) {
      return output(options, fail('Push manifest does not target main.'));
    }
    if (manifest.source.sha !== manifest.source.headSha) {
      return output(options, fail('Push manifest commit must equal head SHA.'));
    }
    if (currentMainSha && currentMainSha !== manifest.source.sha) {
      return output(
        options,
        fail('Originating CI commit is superseded by a newer main commit.'),
      );
    }
    if (run.head_sha !== manifest.source.sha) {
      return output(
        options,
        fail('Originating CI head SHA does not match manifest.'),
      );
    }
    if (run.head_branch !== 'main') {
      return output(options, fail('Originating CI run is not on main.'));
    }
  }

  const authorization = {
    ...(options.authorization ? JSON.parse(options.authorization) : {}),
  };
  if (isPullRequest) {
    authorization.prState = 'OPEN';
  }

  const pr = isPullRequest
    ? {
        state: 'OPEN',
        number: manifest.source.pr.number,
        baseRef: 'main',
        headSha: manifest.source.headSha,
      }
    : null;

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

  const result = {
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
  };

  return output(options, result);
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
      ].join('\n') + '\n',
    );
  }
  process.stdout.write(`${json}\n`);
  return result;
}

runCliMain(import.meta.url, runCli);
