#!/usr/bin/env node
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseFlags, runCliMain } from './ci/cli-args.mjs';
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_CONFIG_BYTES,
  DEFAULT_MAX_FILES,
  assertSafeArtifactFiles,
  assertStaticWebAppConfig,
  fail,
  listArtifactFiles,
  packageValidatedArtifact,
} from './deployment/artifact-safety.mjs';

export const FAMILY_QUEST_MAX_BYTES = DEFAULT_MAX_BYTES;
export const FAMILY_QUEST_MAX_FILES = DEFAULT_MAX_FILES;
export const FAMILY_QUEST_MAX_CONFIG_BYTES = DEFAULT_MAX_CONFIG_BYTES;
export const FAMILY_QUEST_REQUIRED_API_RUNTIME = 'node:22';

function assertFamilyQuestConfig(staticRoot) {
  const config = assertStaticWebAppConfig(
    staticRoot,
    FAMILY_QUEST_MAX_CONFIG_BYTES,
  );
  if (config?.navigationFallback?.rewrite !== '/index.html') {
    fail(
      'staticwebapp.config.json must configure SPA fallback to /index.html.',
    );
  }
  if (
    !Array.isArray(config.navigationFallback?.exclude) ||
    !config.navigationFallback.exclude.includes('/api/*')
  ) {
    fail('staticwebapp.config.json must exclude /api/* from SPA fallback.');
  }
  if (config?.platform?.apiRuntime !== FAMILY_QUEST_REQUIRED_API_RUNTIME) {
    fail(
      `staticwebapp.config.json must pin platform.apiRuntime to ${FAMILY_QUEST_REQUIRED_API_RUNTIME}.`,
    );
  }
}

export function prepareFamilyQuestSwaArtifact({
  appRoot = 'dist/apps/family-quest',
  outputDir,
  target = 'preview',
  maxBytes = FAMILY_QUEST_MAX_BYTES,
  maxFiles = FAMILY_QUEST_MAX_FILES,
} = {}) {
  if (target !== 'preview' && target !== 'production') {
    fail(`Unsupported Family Quest SWA target: ${String(target)}`);
  }
  if (!outputDir) {
    fail('An output directory is required.');
  }

  const staticRoot = join(appRoot, 'browser');
  if (!existsSync(staticRoot) || !statSync(staticRoot).isDirectory()) {
    fail(`Family Quest browser build directory is missing: ${staticRoot}`);
  }
  assertFamilyQuestConfig(staticRoot);

  const apiRoot = join(appRoot, 'api');
  const apiAvailable = existsSync(apiRoot);
  if (apiAvailable && !statSync(apiRoot).isDirectory()) {
    fail(`Family Quest API artifact path must be a directory: ${apiRoot}`);
  }
  const includeApi = target === 'production' && apiAvailable;
  if (includeApi) {
    assertSafeArtifactFiles(listArtifactFiles(apiRoot));
  }

  const summary = packageValidatedArtifact({
    staticRoot,
    outputDir,
    apiRoot,
    includeApi,
    maxBytes,
    maxFiles,
  });

  return {
    target,
    ...summary,
    outputDir,
    provenance: {
      target,
      gitSha: process.env.GITHUB_SHA ?? null,
      runId: process.env.GITHUB_RUN_ID ?? null,
      apiIncluded: summary.apiIncluded,
      staticFiles: summary.staticFiles,
    },
  };
}

runCliMain(import.meta.url, (argv) => {
  const options = parseFlags(argv);
  const summary = prepareFamilyQuestSwaArtifact({
    appRoot: options.appRoot ?? 'dist/apps/family-quest',
    outputDir: options.output,
    target: options.target ?? 'preview',
  });
  process.stdout.write(`${JSON.stringify(summary)}\n`);
});
