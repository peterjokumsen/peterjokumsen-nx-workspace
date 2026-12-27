#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import { prepareFamilyQuestSwaArtifact } from '../family-quest-swa-artifact.mjs';
import {
  DEFAULT_MAX_CONFIG_BYTES,
  assertStaticWebAppConfig,
  fail,
  listArtifactFiles,
  packageValidatedArtifact,
} from './artifact-safety.mjs';
import {
  getApplication,
  getBuildConfiguration,
  loadDeploymentConfig,
} from './config.mjs';

export function computeArtifactDigest(root) {
  const hash = createHash('sha256');
  for (const file of listArtifactFiles(root)) {
    hash.update(file);
    hash.update('\0');
    hash.update(readFileSync(join(root, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function packageApplicationArtifact({
  config,
  app,
  appRoot,
  outputDir,
  event,
}) {
  if (!outputDir) {
    fail('An output directory is required.');
  }
  if (event !== 'pull_request' && event !== 'push') {
    fail(`Unsupported deployment event: ${String(event)}`);
  }
  const staticRoot = join(appRoot, 'browser');
  if (!existsSync(staticRoot)) {
    fail(`Browser build directory is missing: ${staticRoot}`);
  }
  const configPath = join(staticRoot, 'staticwebapp.config.json');
  if (existsSync(configPath)) {
    assertStaticWebAppConfig(staticRoot, DEFAULT_MAX_CONFIG_BYTES);
  }

  let summary;
  if (app.artifact.policy === 'family-quest') {
    summary = prepareFamilyQuestSwaArtifact({
      appRoot,
      outputDir,
      target: event === 'push' ? 'production' : 'preview',
    });
  } else {
    summary = packageValidatedArtifact({
      staticRoot,
      outputDir,
      includeApi: false,
    });
  }
  return {
    app: app.name,
    event,
    buildConfiguration: getBuildConfiguration(app, event),
    policy: app.artifact.policy,
    ...summary,
    digest: computeArtifactDigest(outputDir),
  };
}

function runCli(argv) {
  const options = parseFlags(argv);
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const config = loadDeploymentConfig(workspaceRoot);
  const app = getApplication(config, options.app);
  const summary = packageApplicationArtifact({
    config,
    app,
    appRoot:
      options.appRoot ?? join(workspaceRoot, 'dist', 'apps', app.project),
    outputDir: options.outputDir,
    event: options.event,
  });
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

runCliMain(import.meta.url, runCli);
