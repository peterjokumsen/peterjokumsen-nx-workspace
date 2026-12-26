#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import { packageApplicationArtifact } from './artifact.mjs';
import {
  getApplication,
  getBuildConfiguration,
  loadDeploymentConfig,
} from './config.mjs';

function runCli(argv) {
  const options = parseFlags(argv);
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const config = loadDeploymentConfig(workspaceRoot);
  const app = getApplication(config, options.app);
  const event = options.event;
  const buildConfiguration = getBuildConfiguration(app, event);

  const build = spawnSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      `${app.project}:build:${buildConfiguration}`,
    ],
    {
      cwd: workspaceRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        PATH: '/usr/bin:/bin',
      },
    },
  );
  if (build.status !== 0) {
    throw new Error(`Build failed for ${app.project}:${buildConfiguration}.`);
  }

  const summary = packageApplicationArtifact({
    config,
    app,
    appRoot: join(workspaceRoot, 'dist', 'apps', app.project),
    outputDir: options.outputDir,
    event,
  });
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      `summary=${JSON.stringify(summary)}\ndigest=${summary.digest}\n`,
    );
  }
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

runCliMain(import.meta.url, runCli);
