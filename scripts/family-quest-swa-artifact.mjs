#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAMILY_QUEST_MAX_BYTES = 250 * 1024 * 1024;
export const FAMILY_QUEST_MAX_FILES = 15_000;
export const FAMILY_QUEST_MAX_CONFIG_BYTES = 20 * 1024;
export const FAMILY_QUEST_REQUIRED_API_RUNTIME = 'node:22';

const FORBIDDEN_FILENAMES = new Set([
  '.env',
  'local.settings.json',
  'appsettings.json',
  'credentials.json',
]);
const FORBIDDEN_SUFFIXES = ['.pem', '.key', '.p12', '.pfx'];

function fail(message) {
  throw new Error(message);
}

function normalizePath(filePath) {
  return filePath.split(sep).join('/');
}

function compareArtifactPaths(left, right) {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function listArtifactFiles(root) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        fail(`Refusing symlink in Family Quest artifact: ${fullPath}`);
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push(normalizePath(relative(root, fullPath)));
      } else {
        fail(`Unsupported artifact entry: ${fullPath}`);
      }
    }
  };
  walk(root);
  return files.sort(compareArtifactPaths);
}

function assertSafeArtifactFile(file, { forbidApiPath }) {
  const normalized = file.toLowerCase();
  const name = basename(normalized);
  if (
    forbidApiPath &&
    (normalized === 'api' || normalized.startsWith('api/'))
  ) {
    fail(`Refusing API artifact inside static browser output: ${file}`);
  }
  if (
    FORBIDDEN_FILENAMES.has(name) ||
    name.startsWith('.env.') ||
    name.startsWith('service-account') ||
    FORBIDDEN_SUFFIXES.some((suffix) => name.endsWith(suffix))
  ) {
    fail(`Refusing forbidden or credential-like artifact file: ${file}`);
  }
}

function assertSafeArtifactFiles(files, options) {
  for (const file of files) {
    assertSafeArtifactFile(file, options);
  }
}

function assertStaticWebAppConfig(staticRoot) {
  const configPath = join(staticRoot, 'staticwebapp.config.json');
  if (!existsSync(configPath) || !statSync(configPath).isFile()) {
    fail('Family Quest build is missing staticwebapp.config.json.');
  }
  if (statSync(configPath).size > FAMILY_QUEST_MAX_CONFIG_BYTES) {
    fail(
      `staticwebapp.config.json exceeds ${FAMILY_QUEST_MAX_CONFIG_BYTES} bytes.`,
    );
  }
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    fail('staticwebapp.config.json must be valid JSON.');
  }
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

function measureFiles(root, files) {
  return files.reduce(
    (total, file) => total + statSync(join(root, file)).size,
    0,
  );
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
  if (!existsSync(join(staticRoot, 'index.html'))) {
    fail('Family Quest browser build is missing index.html.');
  }
  assertStaticWebAppConfig(staticRoot);

  const staticFiles = listArtifactFiles(staticRoot);
  assertSafeArtifactFiles(staticFiles, { forbidApiPath: true });
  const staticBytes = measureFiles(staticRoot, staticFiles);

  const apiRoot = join(appRoot, 'api');
  const apiAvailable = existsSync(apiRoot);
  if (apiAvailable && !statSync(apiRoot).isDirectory()) {
    fail(`Family Quest API artifact path must be a directory: ${apiRoot}`);
  }
  const includeApi = target === 'production' && apiAvailable;
  const apiFiles = includeApi ? listArtifactFiles(apiRoot) : [];
  assertSafeArtifactFiles(apiFiles, { forbidApiPath: false });
  const apiBytes = includeApi ? measureFiles(apiRoot, apiFiles) : 0;

  const totalFiles = staticFiles.length + apiFiles.length;
  const totalBytes = staticBytes + apiBytes;
  if (totalFiles > maxFiles) {
    fail(`Artifact contains ${totalFiles} files; limit is ${maxFiles}.`);
  }
  if (totalBytes > maxBytes) {
    fail(`Artifact size ${totalBytes} bytes exceeds limit ${maxBytes} bytes.`);
  }

  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });
  cpSync(staticRoot, outputDir, { recursive: true });
  if (includeApi) {
    cpSync(apiRoot, join(outputDir, 'api'), { recursive: true });
  }

  return {
    target,
    outputDir,
    apiIncluded: includeApi,
    staticFiles: staticFiles.length,
    apiFiles: apiFiles.length,
    totalFiles,
    staticBytes,
    apiBytes,
    totalBytes,
    limits: { maxBytes, maxFiles },
  };
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid or incomplete argument: ${flag ?? '(missing)'}`);
    }
    const key = flag
      .slice(2)
      .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
    options[key] = value;
  }
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const summary = prepareFamilyQuestSwaArtifact({
      appRoot: options.appRoot ?? 'dist/apps/family-quest',
      outputDir: options.output,
      target: options.target ?? 'preview',
    });
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
