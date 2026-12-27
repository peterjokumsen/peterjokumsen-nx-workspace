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

export const DEFAULT_MAX_BYTES = 250 * 1024 * 1024;
export const DEFAULT_MAX_FILES = 15_000;
export const DEFAULT_MAX_CONFIG_BYTES = 20 * 1024;

const FORBIDDEN_FILENAMES = new Set([
  '.env',
  'local.settings.json',
  'appsettings.json',
  'credentials.json',
]);
const FORBIDDEN_SUFFIXES = ['.pem', '.key', '.p12', '.pfx'];

export function fail(message) {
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

export function listArtifactFiles(root) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        fail(`Refusing symlink in artifact: ${fullPath}`);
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

export function assertSafeArtifactFile(file, { forbidApiPath } = {}) {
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

export function assertSafeArtifactFiles(files, options = {}) {
  for (const file of files) {
    assertSafeArtifactFile(file, options);
  }
}

export function assertStaticWebAppConfig(
  staticRoot,
  maxBytes = DEFAULT_MAX_CONFIG_BYTES,
) {
  const configPath = join(staticRoot, 'staticwebapp.config.json');
  if (!existsSync(configPath) || !statSync(configPath).isFile()) {
    fail('Build output is missing staticwebapp.config.json.');
  }
  if (statSync(configPath).size > maxBytes) {
    fail(`staticwebapp.config.json exceeds ${maxBytes} bytes.`);
  }
  try {
    return JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    fail('staticwebapp.config.json must be valid JSON.');
  }
}

export function measureFiles(root, files) {
  return files.reduce(
    (total, file) => total + statSync(join(root, file)).size,
    0,
  );
}

export function packageValidatedArtifact({
  staticRoot,
  outputDir,
  apiRoot,
  includeApi = false,
  maxBytes = DEFAULT_MAX_BYTES,
  maxFiles = DEFAULT_MAX_FILES,
}) {
  if (!existsSync(staticRoot) || !statSync(staticRoot).isDirectory()) {
    fail(`Browser build directory is missing: ${staticRoot}`);
  }
  if (!existsSync(join(staticRoot, 'index.html'))) {
    fail('Browser build is missing index.html.');
  }

  const staticFiles = listArtifactFiles(staticRoot);
  assertSafeArtifactFiles(staticFiles, { forbidApiPath: true });
  const staticBytes = measureFiles(staticRoot, staticFiles);

  let apiFiles = [];
  let apiBytes = 0;
  if (includeApi) {
    if (!existsSync(apiRoot) || !statSync(apiRoot).isDirectory()) {
      fail(`API artifact directory is missing: ${apiRoot}`);
    }
    apiFiles = listArtifactFiles(apiRoot);
    assertSafeArtifactFiles(apiFiles);
    apiBytes = measureFiles(apiRoot, apiFiles);
  }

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
